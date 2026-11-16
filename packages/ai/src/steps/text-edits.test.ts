import type { Brief, ProductUnderstanding, SceneText } from '@shipreel/schema';
import { previewBlockers } from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import type { LlmClient, LlmRequest, LlmResult } from '../client.js';
import { createFakeClient } from '../testing/fake-client.js';
import type { StoryboardInput } from './storyboard.js';
import { sceneText } from './storyboard.js';
import type { TextEditInput } from './text-edits.js';
import { applyTextEdits, editDistance, levenshtein } from './text-edits.js';

// T16: text edits of the 20 s preview and the results page (PRD F-5; ARCHITECTURE §5 20 秒預覽; P3, P4).

const understanding: ProductUnderstanding = {
  summary: 'Reports gain an Export menu with one-click CSV export.',
  audienceGuess: 'existing_users',
  keyMoments: [
    { assetId: 'rec', atMs: 4000, box: [0.6, 0.05, 0.3, 0.12], reason: 'Export menu opens' },
    { assetId: 'rec', atMs: 8000, box: [0.3, 0.3, 0.4, 0.3], reason: 'Export dialog' },
  ],
};

const brief: Brief = {
  audience: 'existing_users',
  claim: 'Export any report to CSV',
  proofMoment: understanding.keyMoments[1],
  cta: { label: 'Try the CSV export', url: 'https://acme.example/reports' },
  hooks: {},
  userProvidedFacts: [],
  flags: [],
};

const input: StoryboardInput = {
  kitId: 'kit_1',
  brandKitId: 'brand_1',
  brief,
  understanding,
  updateText: 'Reports can now be exported to CSV.',
  templateId: 'feature-drop',
  templateVersion: '1.0.0',
  locales: ['en'],
  assets: { rec: { kind: 'recording', durationMs: 15_500, width: 1920, height: 1080 } },
  competitorUrls: ['https://rival.example'],
};

const both = (en: string, zh: string) => [
  { locale: 'en', text: en },
  { locale: 'zh-TW', text: zh },
];

const answer = {
  hook: both('Exports, 3x faster', '匯出變簡單了'),
  showcases: [
    { momentIndex: 0, captions: both('Open Export on any report', '在任一報表打開匯出') },
    { momentIndex: 1, captions: both('Keep your filters, pick CSV', '保留篩選，選擇 CSV') },
  ],
  claim: both('ignored', '報表一鍵匯出 CSV'),
  cta: both('ignored', '試用 CSV 匯出'),
};

async function textFor(locales: StoryboardInput['locales']): Promise<SceneText> {
  const client = createFakeClient({ storyboard: answer });
  return (await sceneText({ ...input, locales }, { client })).data;
}

function editInput(text: SceneText, edits: TextEditInput['edits']): TextEditInput {
  return {
    brief,
    sceneText: text,
    original: { brief, sceneText: text },
    edits,
    locales: text.locales,
    competitorUrls: ['https://rival.example'],
  };
}

/** Answers the translate call with fixed texts; any other call fails the test. */
function translator(
  texts: Record<string, string>,
): LlmClient & { requests: LlmRequest<unknown>[] } {
  const requests: LlmRequest<unknown>[] = [];
  return {
    requests,
    complete<T>(request: LlmRequest<T>): Promise<LlmResult<T>> {
      requests.push(request);
      const items = Object.entries(texts).map(([key, text]) => {
        const [field = '', locale = ''] = key.split('|');
        return { key: field, locale, text };
      });
      // As the gateway after its retries: the strict checks first, then the fallback.
      const strict = request.schema.safeParse({ items });
      const parsed = strict.success ? strict : request.fallback?.safeParse({ items });
      if (parsed?.success !== true) {
        throw new Error('the translation does not parse');
      }
      const data = parsed.data;
      return Promise.resolve({
        data,
        call: {
          task: request.task,
          role: request.role,
          model: 'fake/cheap',
          promptVersion: request.promptVersion,
          inputTokens: 10,
          outputTokens: 5,
          costUsd: 0.0001,
          latencyMs: 1,
          attempts: 1,
          mocked: true,
        },
      });
    },
  };
}

const caption = (text: SceneText | undefined, id: string, locale: 'en' | 'zh-TW' = 'en') =>
  text?.scenes.find((scene) => scene.id === id)?.captions[locale];

describe('applyTextEdits (T16)', () => {
  it('edits the claim, the CTA and a caption with no LLM call; scenes keep their lengths', async () => {
    const text = await textFor(['en']);
    const started = performance.now();
    const { data, calls } = await applyTextEdits(
      editInput(text, {
        claim: 'Every report exports to CSV',
        cta: 'Export a report',
        scenes: { 'showcase-1': { captions: { en: 'Open Export from the toolbar' } } },
      }),
    );
    // PRD F-5: limits and guardrail results update in under a second.
    expect(performance.now() - started).toBeLessThan(1000);
    expect(calls).toEqual([]);
    expect(data.changed).toBe(true);
    expect(data.brief.claim).toBe('Every report exports to CSV');
    expect(data.brief.cta.label).toBe('Export a report');
    // The claim and CTA scenes show them too.
    expect(caption(data.sceneText, 'claim')).toBe('Every report exports to CSV');
    expect(caption(data.sceneText, 'cta')).toBe('Export a report');
    expect(caption(data.sceneText, 'showcase-1')).toBe('Open Export from the toolbar');
    expect(data.sceneText?.scenes.map((scene) => scene.durationFrames)).toEqual(
      text.scenes.map((scene) => scene.durationFrames),
    );
    expect(data.editDistance).toBeGreaterThan(0);
    expect(data.rejected).toEqual([]);
  });

  it('keeps a field over its limit or emptied, and refuses fields that are not editable', async () => {
    const text = await textFor(['en']);
    const limit = text.scenes.find((scene) => scene.id === 'showcase-1')?.limits.captions?.en ?? 0;
    const { data } = await applyTextEdits(
      editInput(text, {
        claim: 'Every single report in the whole product can now export straight to CSV files',
        cta: '  ',
        scenes: {
          'showcase-1': { captions: { en: 'x'.repeat(limit + 1) } },
          nope: { captions: { en: 'Hi' } },
        },
      }),
    );
    expect(data.changed).toBe(false);
    expect(data.brief).toEqual(brief);
    expect(caption(data.sceneText, 'showcase-1')).toBe('Open Export on any report');
    expect(data.rejected).toEqual([
      { field: 'claim', locale: 'en', reason: 'over_limit', limit: 10 },
      { field: 'cta', locale: 'en', reason: 'empty' },
      { field: 'scenes.showcase-1.captions', locale: 'en', reason: 'over_limit', limit },
      { field: 'scenes.nope.captions', locale: 'en', reason: 'not_editable' },
    ]);
    expect(data.editDistance).toBe(0);
  });

  it('an edit of the flagged line clears its pause; a typed number is a fact, a comparison still flags', async () => {
    const text = await textFor(['en']);
    // The model's "3x faster" hook is flagged: it pauses the preview.
    expect(previewBlockers(brief, text).map((flag) => flag.text)).toEqual(['3x', 'faster']);
    const fixed = await applyTextEdits(
      editInput(text, { scenes: { hook: { captions: { en: 'Exports for 250 rows' } } } }),
    );
    expect(fixed.data.brief.userProvidedFacts).toEqual(['250']);
    expect(previewBlockers(fixed.data.brief, fixed.data.sceneText)).toEqual([]);
    const compared = await applyTextEdits(
      editInput(text, { scenes: { hook: { captions: { en: 'Exports, now faster' } } } }),
    );
    expect(previewBlockers(compared.data.brief, compared.data.sceneText)).toEqual([
      {
        output: 'storyboard',
        field: 'scenes.hook.captions.en',
        text: 'faster',
        reason: 'comparative',
      },
    ]);
    // A competitor name the user types is removed and flagged, and pauses too.
    const rival = await applyTextEdits(editInput(text, { claim: 'Like Rival, but for CSV' }));
    expect(rival.data.brief.flags.map((flag) => flag.reason)).toContain('competitor_name');
    expect(previewBlockers(rival.data.brief, rival.data.sceneText).length).toBeGreaterThan(0);
  });

  it('an unchanged text is not an edit', async () => {
    const text = await textFor(['en']);
    const { data } = await applyTextEdits(
      editInput(text, {
        claim: brief.claim,
        scenes: { hook: { captions: { en: 'Exports, 3x faster' } } },
      }),
    );
    expect(data.changed).toBe(false);
    expect(data.brief.flags).toEqual(brief.flags);
  });
});

describe('multi-locale edits (P3)', () => {
  it('carries a primary edit into the other locales with exactly one cheap call', async () => {
    const text = await textFor(['en', 'zh-TW']);
    const client = translator({
      'claim|zh-TW': '每份報表都能匯出 CSV',
      'scenes.showcase-1.captions|zh-TW': '從工具列打開匯出',
    });
    const { data, calls } = await applyTextEdits(
      editInput(text, {
        claim: 'Every report exports to CSV',
        scenes: { 'showcase-1': { captions: { en: 'Open Export from the toolbar' } } },
      }),
      { client },
    );
    expect(client.requests).toHaveLength(1);
    expect(calls.map((call) => [call.task, call.role])).toEqual([['translate', 'cheap']]);
    expect(client.requests[0]?.promptVersion).toBe('v1');
    expect(caption(data.sceneText, 'claim', 'zh-TW')).toBe('每份報表都能匯出 CSV');
    expect(caption(data.sceneText, 'showcase-1', 'zh-TW')).toBe('從工具列打開匯出');
    // Untouched fields stay as written.
    expect(caption(data.sceneText, 'hook', 'zh-TW')).toBe('匯出變簡單了');
    // The edit distance counts the primary locale only.
    const single = await applyTextEdits(
      editInput(await textFor(['en']), {
        claim: 'Every report exports to CSV',
        scenes: { 'showcase-1': { captions: { en: 'Open Export from the toolbar' } } },
      }),
    );
    expect(data.editDistance).toBe(single.data.editDistance);
  });

  it('an edit of another locale itself, or a single-locale kit, makes no call', async () => {
    const text = await textFor(['en', 'zh-TW']);
    const client = translator({});
    const { data, calls } = await applyTextEdits(
      editInput(text, { scenes: { hook: { captions: { 'zh-TW': '匯出更順手' } } } }),
      { client },
    );
    expect(calls).toEqual([]);
    expect(client.requests).toEqual([]);
    expect(caption(data.sceneText, 'hook', 'zh-TW')).toBe('匯出更順手');
  });

  it('a translation over its limit keeps the field as it was, in every locale', async () => {
    const text = await textFor(['en', 'zh-TW']);
    const client = translator({
      'scenes.showcase-1.captions|zh-TW': '這'.repeat(200),
    });
    const { data } = await applyTextEdits(
      editInput(text, {
        scenes: { 'showcase-1': { captions: { en: 'Open Export from the toolbar' } } },
      }),
      { client },
    );
    expect(data.changed).toBe(false);
    expect(caption(data.sceneText, 'showcase-1')).toBe('Open Export on any report');
    expect(data.rejected[0]).toMatchObject({
      field: 'scenes.showcase-1.captions',
      locale: 'zh-TW',
      reason: 'translation_over_limit',
    });
  });
});

describe('edit distance (P4)', () => {
  it('is the summed character Levenshtein over the original total length; 0 = no edit', async () => {
    expect(levenshtein('kitten', 'sitting')).toBe(3);
    expect(levenshtein('匯出', '匯入')).toBe(1);
    const text = await textFor(['en']);
    expect(editDistance({ brief, sceneText: text }, { brief, sceneText: text }, 'en')).toBe(0);
    const claim = 'Export every report to CSV';
    const total =
      brief.claim.length +
      brief.cta.label.length +
      text.scenes
        .filter((scene) => scene.kind === 'hook' || scene.kind === 'showcase')
        .reduce((sum, scene) => sum + (scene.captions.en ?? '').length, 0);
    expect(
      editDistance(
        { brief, sceneText: text },
        { brief: { ...brief, claim }, sceneText: text },
        'en',
      ),
    ).toBe(Math.round((levenshtein(brief.claim, claim) / total) * 10_000) / 10_000);
  });
});

describe('numbers the user added (T16.1, PRD principle 4)', () => {
  it('editing another word keeps the flag on a number the model wrote; a number the edit adds is a fact', async () => {
    const client = createFakeClient({
      storyboard: {
        ...answer,
        showcases: [
          { momentIndex: 0, captions: both('Export 500 rows', '匯出 500 列') },
          answer.showcases[1],
        ],
      },
    });
    const text = (await sceneText({ ...input, locales: ['en'] }, { client })).data;
    const flagged = (data: { brief: Brief; sceneText?: SceneText }) =>
      previewBlockers(data.brief, data.sceneText).map((flag): [string, string] => [
        flag.field,
        flag.text,
      ]);
    expect(flagged({ brief, sceneText: text })).toContainEqual([
      'scenes.showcase-1.captions.en',
      '500',
    ]);
    // An unrelated word changes: the model's 500 is still unbacked, and still pauses the preview.
    const other = await applyTextEdits(
      editInput(text, {
        scenes: { 'showcase-1': { captions: { en: 'Export 500 rows at once' } } },
      }),
    );
    expect(other.data.changed).toBe(true);
    expect(other.data.brief.userProvidedFacts).toEqual([]);
    expect(flagged(other.data)).toContainEqual(['scenes.showcase-1.captions.en', '500']);
    // The same number written another way is not new either.
    const twin = await applyTextEdits(
      editInput(text, { scenes: { 'showcase-1': { captions: { en: 'Export 500.0 rows' } } } }),
    );
    expect(flagged(twin.data)).toContainEqual(['scenes.showcase-1.captions.en', '500.0']);
    // A number the user types in its place is theirs: it counts as a fact and the flag goes.
    const typed = await applyTextEdits(
      editInput(text, { scenes: { 'showcase-1': { captions: { en: 'Export 750 rows' } } } }),
    );
    expect(typed.data.brief.userProvidedFacts).toEqual(['750']);
    expect(flagged(typed.data).filter(([field]) => field.includes('showcase-1'))).toEqual([]);
  });
});

describe('emptied lines (D36)', () => {
  it('a footage line may be emptied, in every locale with no call; a text card line, the claim and the CTA may not', async () => {
    const text = await textFor(['en', 'zh-TW']);
    const client = translator({});
    const { data, calls } = await applyTextEdits(
      editInput(text, {
        claim: ' ',
        cta: '',
        scenes: {
          'showcase-1': { captions: { en: '' } },
          hook: { captions: { en: '' } },
        },
      }),
      { client },
    );
    expect(calls).toEqual([]);
    expect(data.rejected).toEqual([
      { field: 'claim', locale: 'en', reason: 'empty' },
      { field: 'cta', locale: 'en', reason: 'empty' },
      { field: 'scenes.hook.captions', locale: 'en', reason: 'empty' },
    ]);
    const showcase = data.sceneText?.scenes.find((scene) => scene.id === 'showcase-1');
    expect(showcase?.captions).toEqual({});
    // Still editable: its limits stay, and the emptied line counts in full in the edit distance.
    expect(showcase?.limits.captions?.en).toBeGreaterThan(0);
    expect(data.editDistance).toBeGreaterThan(0);
    // Written again, it is carried into every locale it has a limit in.
    const again = await applyTextEdits(
      {
        ...editInput(text, { scenes: { 'showcase-1': { captions: { en: 'Open Export' } } } }),
        brief: data.brief,
        ...(data.sceneText === undefined ? {} : { sceneText: data.sceneText }),
      },
      { client: translator({ 'scenes.showcase-1.captions|zh-TW': '打開匯出' }) },
    );
    expect(caption(again.data.sceneText, 'showcase-1', 'zh-TW')).toBe('打開匯出');
  });

  it('an emptied flagged line takes its flags with it; a subtitle may be emptied', async () => {
    const text = await textFor(['en']);
    const flaggedHookText = {
      ...text,
      scenes: text.scenes.map((scene) =>
        scene.id === 'showcase-1' ? { ...scene, captions: { en: 'Exports, 3x faster' } } : scene,
      ),
      flags: [
        {
          output: 'storyboard',
          field: 'scenes.showcase-1.captions.en',
          text: '3x',
          reason: 'comparative' as const,
        },
      ],
    };
    const { data } = await applyTextEdits(
      editInput(flaggedHookText, { scenes: { 'showcase-1': { captions: { en: '' } } } }),
    );
    expect(previewBlockers(data.brief, data.sceneText)).toEqual([]);
    const withSubtitle = {
      ...text,
      scenes: text.scenes.map((scene) =>
        scene.id === 'hook'
          ? {
              ...scene,
              subtitle: { en: 'Now in every report' },
              limits: { ...scene.limits, subtitle: { en: 40 } },
            }
          : scene,
      ),
    };
    const emptied = await applyTextEdits(
      editInput(withSubtitle, { scenes: { hook: { subtitle: { en: '' } } } }),
    );
    expect(emptied.data.sceneText?.scenes[0]?.subtitle).toBeUndefined();
    expect(emptied.data.rejected).toEqual([]);
  });
});

describe('translations pass the guardrails of written text (T16.1)', () => {
  it('flags Simplified characters (rule 4), removes and flags a competitor (rule 2), keeps the claim limit (rule 3)', async () => {
    const text = await textFor(['en', 'zh-TW']);
    const client = translator({
      'scenes.showcase-1.captions|zh-TW': '从工具列打开汇出',
      'scenes.hook.captions|zh-TW': '比 Rival 更好用的匯出',
      'claim|zh-TW': '每一份報表現在都可以直接匯出成 CSV 檔案',
    });
    const { data } = await applyTextEdits(
      editInput(text, {
        claim: 'Every report exports to CSV',
        scenes: {
          'showcase-1': { captions: { en: 'Open Export from the toolbar' } },
          hook: { captions: { en: 'Exports made easy' } },
        },
      }),
      { client },
    );
    // The gateway asks again for Simplified characters and over-limit text before it keeps the reply.
    const strict = client.requests[0]?.schema.safeParse({
      items: [{ key: 'scenes.showcase-1.captions', locale: 'zh-TW', text: '从工具列打开汇出' }],
    });
    expect(JSON.stringify(strict?.error?.issues)).toMatch(/Simplified/);
    const flags = (data.sceneText?.flags ?? []).map((flag) => [flag.field, flag.reason]);
    expect(flags).toContainEqual(['scenes.showcase-1.captions.zh-TW', 'simplified_chinese']);
    expect(flags).toContainEqual(['scenes.hook.captions.zh-TW', 'competitor_name']);
    expect(caption(data.sceneText, 'hook', 'zh-TW')).not.toMatch(/Rival/);
    // 20 characters is within the claim scene's reading limit but over the claim's 15 (PRD F-4).
    expect(data.rejected).toContainEqual({
      field: 'claim',
      locale: 'zh-TW',
      reason: 'translation_over_limit',
      limit: 15,
    });
    expect(data.brief.claim).toBe(brief.claim);
  });
});
