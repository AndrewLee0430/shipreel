import type { Brief, ProductUnderstanding, SceneText } from '@shipreel/schema';
import {
  chosenHookIndex,
  previewBlockers,
  readingLength,
  readingLimit,
  safeHookIndexes,
} from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import type { LlmClient, LlmRequest, LlmResult } from '../client.js';
import { AiError } from '../client.js';
import { createFakeClient, shortenToFit } from '../testing/fake-client.js';
import type { CopyInput } from './copy.js';
import { chosenHook, copy, skippedPosts } from './copy.js';
import type { StoryboardInput } from './storyboard.js';
import { sceneText, storyboard, storyboardFromText, userContent } from './storyboard.js';

// T16 Segment A: the scene text is written in the brief phase with frozen scene lengths and limits; the storyboard is
// built from it in code, so an edit never changes a scene; under strictFacts scene text gets the brief's facts
// retries; D35 picks each platform's first hook without a rule 1 or 2 flag.

const understanding: ProductUnderstanding = {
  summary: 'Reports gain an Export menu with one-click CSV export.',
  audienceGuess: 'existing_users',
  keyMoments: [
    { assetId: 'rec', atMs: 4000, box: [0.6, 0.05, 0.3, 0.12], reason: 'Export menu opens' },
    { assetId: 'rec', atMs: 8000, box: [0.3, 0.3, 0.4, 0.3], reason: 'Export dialog' },
    { assetId: 'rec', atMs: 14000, box: [0.7, 0.8, 0.25, 0.15], reason: 'Download toast' },
  ],
};

const brief: Brief = {
  audience: 'existing_users',
  claim: 'Export any report to CSV with filters kept',
  proofMoment: understanding.keyMoments[1],
  cta: { label: 'Try the CSV export', url: 'https://acme.example/reports' },
  hooks: {
    x: { options: ['Reports now export to CSV.', 'Export, done.', 'CSV is here.'] },
  },
  userProvidedFacts: ['Exports handle up to 100,000 rows per report.'],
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
};

const en = (text: string) => [{ locale: 'en', text }];

const answer = {
  hook: en('Exports just got easy'),
  showcases: [
    { momentIndex: 0, captions: en('Open Export on any report') },
    { momentIndex: 1, captions: en('Keep your filters, pick CSV') },
  ],
  claim: en('ignored for the primary locale'),
  cta: en('ignored'),
};

const changelogAnswer = {
  title: en("What's new"),
  subtitle: en('Exports, start to finish.'),
  context: [],
  chapters: [
    {
      title: en('Export'),
      description: en('Every report has an Export menu now.'),
      eyebrow: en('Export'),
      moments: [{ momentIndex: 0, caption: en('Open Export') }],
    },
    {
      title: en('Download'),
      description: en('Pick CSV and the file downloads.'),
      eyebrow: en('Download'),
      moments: [
        { momentIndex: 1, caption: en('Keep your filters') },
        { momentIndex: 2, caption: en('The file arrives') },
      ],
    },
  ],
  cta: en('ignored'),
};

const changelogInput: StoryboardInput = {
  ...input,
  templateId: 'changelog',
  assets: { rec: { kind: 'recording', durationMs: 30_000, width: 1920, height: 1080 } },
  productName: 'Acme',
};

/** `text` with one scene's main line replaced. */
function edited(text: SceneText, id: string, caption: string): SceneText {
  return {
    ...text,
    scenes: text.scenes.map((scene) =>
      scene.id === id ? { ...scene, captions: { ...scene.captions, en: caption } } : scene,
    ),
  };
}

const shape = (board: { scenes: readonly { id: string; durationFrames: number }[] }) =>
  board.scenes.map((scene) => [scene.id, scene.durationFrames]);

describe('sceneText and storyboardFromText (T16)', () => {
  it('freezes each scene length with its limit: the length at the A09 reading speed', async () => {
    const client = createFakeClient({ storyboard: answer });
    const { data, calls } = await sceneText(input, { client });
    expect(calls).toHaveLength(1);
    expect(data.templateId).toBe('feature-drop');
    expect(data.promptVersion).toBe('storyboard/v1');
    expect(data.scenes.map((scene) => scene.id)).toEqual([
      'hook',
      'showcase-1',
      'showcase-2',
      'claim',
      'cta',
    ]);
    for (const scene of data.scenes) {
      expect(scene.limits.captions?.en).toBe(readingLimit(scene.durationFrames, 'en'));
      expect(readingLength(scene.captions.en ?? '')).toBeLessThanOrEqual(
        scene.limits.captions?.en ?? 0,
      );
    }
    expect(data.scenes.find((scene) => scene.id === 'showcase-1')?.momentIndex).toBe(0);
    // 17 characters a second (en), 9 (zh-TW).
    expect(readingLimit(90, 'en')).toBe(51);
    expect(readingLimit(90, 'zh-TW')).toBe(27);
  });

  it('keeps every scene, its order and its length when a caption gets longer', async () => {
    const client = createFakeClient({ storyboard: answer });
    const text = (await sceneText(input, { client })).data;
    const before = storyboardFromText(text, input).storyboard;
    const longer = edited(
      text,
      'showcase-1',
      'Open the Export menu on any report you like, from the toolbar at the top',
    );
    const after = storyboardFromText(longer, input).storyboard;
    expect(shape(after)).toEqual(shape(before));
    expect(after.scenes.find((scene) => scene.id === 'showcase-1')?.captions.en).toMatch(
      /^Open the Export menu/,
    );
    // Clips, zooms and shots do not follow the text either.
    expect(after.scenes.map((scene) => scene.source)).toEqual(
      before.scenes.map((scene) => scene.source),
    );
    expect(after.scenes.map((scene) => scene.shot)).toEqual(
      before.scenes.map((scene) => scene.shot),
    );
  });

  it('does the same for the changelog, whose chapter cards carry a title and a description', async () => {
    const client = createFakeClient({ storyboard: changelogAnswer });
    const text = (await sceneText(changelogInput, { client })).data;
    expect(text.promptVersion).toBe('storyboard/v3');
    const intro = text.scenes[0];
    // The brand line is code text, not editable; the title and subtitle are.
    expect(intro?.eyebrow?.en).toBe('Acme · CHANGELOG');
    expect(Object.keys(intro?.limits ?? {}).sort()).toEqual(['captions', 'subtitle']);
    const before = storyboardFromText(text, changelogInput).storyboard;
    const longer = {
      ...text,
      scenes: text.scenes.map((scene) =>
        scene.id === 'chapter-1'
          ? {
              ...scene,
              subtitle: { en: 'Every single report in the product has an Export menu right now' },
            }
          : scene,
      ),
    };
    const after = storyboardFromText(longer, changelogInput).storyboard;
    expect(shape(after)).toEqual(shape(before));
    expect(after.scenes.find((scene) => scene.id === 'chapter-1')?.subtitle?.en).toMatch(
      /^Every single report/,
    );
  });

  it('storyboard() is sceneText then storyboardFromText', async () => {
    const whole = await storyboard(input, { client: createFakeClient({ storyboard: answer }) });
    const text = await sceneText(input, { client: createFakeClient({ storyboard: answer }) });
    expect(storyboardFromText(text.data, input)).toEqual(whole.data);
  });

  it('refuses a scene text written for another template or other locales', async () => {
    const text = (await sceneText(input, { client: createFakeClient({ storyboard: answer }) }))
      .data;
    expect(() => storyboardFromText(text, changelogInput)).toThrow(/feature-drop template/);
    expect(() => storyboardFromText(text, { ...input, locales: ['en', 'zh-TW'] })).toThrow(
      /locales/,
    );
  });

  it('shows the brief claim and CTA in the primary locale (a hand-edited brief wins)', async () => {
    const text = (await sceneText(input, { client: createFakeClient({ storyboard: answer }) }))
      .data;
    const board = storyboardFromText(text, {
      ...input,
      brief: { ...brief, claim: 'CSV export for every report', cta: { label: 'Export now' } },
    }).storyboard;
    expect(board.scenes.find((scene) => scene.kind === 'claim')?.captions.en).toBe(
      'CSV export for every report',
    );
    expect(board.scenes.find((scene) => scene.kind === 'cta')?.captions.en).toBe('Export now');
  });
});

// S7-W1.2: a generated line over its scene's limit goes through guardrail 3 before the preview shows it. A long
// chapter-1 description takes chapter 1 to its 3 s cap, so A07 (footage by 5 s) leaves the intro 2 s: its subtitle
// may show 34 characters, its words were written before the lengths were known.
const squeezed = {
  ...changelogAnswer,
  subtitle: en('Export saved reports to CSV, filters intact.'),
  chapters: changelogAnswer.chapters.map((chapter, c) =>
    c === 0
      ? {
          ...chapter,
          description: en('Every saved report now has an Export menu in the top-right corner.'),
        }
      : chapter,
  ),
};

describe('guardrail 3 on scene lines (S7-W1.2)', () => {
  it('shortens an over-limit generated line with the cheap model until it fits', async () => {
    const client = createFakeClient({ storyboard: squeezed, shorten: shortenToFit });
    const { data, calls } = await sceneText(changelogInput, { client });
    const intro = data.scenes.find((scene) => scene.id === 'intro');
    const chapter = data.scenes.find((scene) => scene.id === 'chapter-1');
    expect([intro?.durationFrames, intro?.limits.subtitle?.en]).toEqual([60, 34]);
    expect([chapter?.durationFrames, chapter?.limits.subtitle?.en]).toEqual([90, 51]);

    // The cheap model is asked for 85 % of the limit (it counts loosely); the re-check uses the limit itself.
    const shorten = client.requests.filter((request) => request.task === 'shorten');
    expect(shorten).toHaveLength(2);
    expect(shorten[0]).toMatchObject({
      role: 'cheap',
      promptVersion: 'v1',
      fingerprint: {
        text: 'Export saved reports to CSV, filters intact.',
        target: 28,
        unit: 'characters',
        locale: 'en',
        line: 'scene-line',
      },
    });
    expect(shorten[0]?.system).toContain(
      'fits 28 characters (currently 38; spaces are not counted)',
    );
    expect(shorten[1]?.fingerprint).toMatchObject({ target: 43 });

    expect(intro?.subtitle?.en).toBe('Export saved reports to CSV,');
    for (const scene of data.scenes) {
      for (const [field, limits] of Object.entries(scene.limits)) {
        const text = scene[field as 'subtitle']?.en ?? '';
        expect(readingLength(text)).toBeLessThanOrEqual(limits.en ?? 0);
      }
    }
    expect(data.flags.filter((flag) => flag.reason === 'length')).toEqual([]);
    expect(calls.map((call) => call.task)).toEqual(['storyboard', 'shorten', 'shorten']);
  });

  it('keeps a line still over its limit after 2 tries as written, with a length flag that does not pause', async () => {
    const client = createFakeClient({
      storyboard: squeezed,
      shorten: (request: LlmRequest<unknown>) => ({
        text: (request.fingerprint as { text: string }).text,
      }),
    });
    const { data, calls } = await sceneText(changelogInput, { client });
    expect(calls.filter((call) => call.task === 'shorten')).toHaveLength(4);
    expect(data.scenes.find((scene) => scene.id === 'intro')?.subtitle?.en).toBe(
      'Export saved reports to CSV, filters intact.',
    );
    expect(data.flags.filter((flag) => flag.reason === 'length')).toEqual([
      {
        output: 'storyboard',
        field: 'scenes.intro.subtitle.en',
        text: '38 > 34',
        reason: 'length',
      },
      {
        output: 'storyboard',
        field: 'scenes.chapter-1.subtitle.en',
        text: '55 > 51',
        reason: 'length',
      },
    ]);
    expect(previewBlockers(brief, data)).toEqual([]);
  });

  it('runs the other guardrails on the shortened line', async () => {
    const client = createFakeClient({
      storyboard: squeezed,
      shorten: { text: 'CSV exports, 2x faster.' },
    });
    const { data } = await sceneText(changelogInput, { client });
    const intro = data.flags.filter((flag) => flag.field === 'scenes.intro.subtitle.en');
    expect(intro.map((flag) => flag.text)).toContain('2x');
    // A rule 1 flag on a shortened line pauses the preview like any other (D36).
    expect(previewBlockers(brief, data)).toEqual(expect.arrayContaining(intro));
  });

  it("never rewrites the brief's own claim: an over-limit claim line is flagged", async () => {
    const claim =
      'Comprehensive internationalization configuration synchronization dramatically accelerates multinational documentation localization workflows everywhere';
    const client = createFakeClient({ storyboard: answer, shorten: shortenToFit });
    const { data } = await sceneText({ ...input, brief: { ...brief, claim } }, { client });
    expect(client.requests.map((request) => request.task)).toEqual(['storyboard']);
    const scene = data.scenes.find((entry) => entry.id === 'claim');
    expect(scene?.captions.en).toBe(claim);
    expect(data.flags).toContainEqual({
      output: 'storyboard',
      field: 'scenes.claim.captions.en',
      text: `${String(readingLength(claim))} > ${String(scene?.limits.captions?.en)}`,
      reason: 'length',
    });
  });
});

/** Answers in order, each checked by the request schema as the gateway does (≤ 2 retries). */
function sequenceClient(answers: readonly unknown[]): LlmClient & { attempts: number } {
  const client = {
    attempts: 0,
    complete<T>(request: LlmRequest<T>): Promise<LlmResult<T>> {
      let problem = '';
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        client.attempts += 1;
        const parsed = request.schema.safeParse(answers[Math.min(attempt, answers.length) - 1]);
        if (parsed.success) {
          return Promise.resolve({
            data: parsed.data,
            call: {
              task: request.task,
              role: request.role,
              model: 'fake/writer',
              promptVersion: request.promptVersion,
              inputTokens: 1,
              outputTokens: 1,
              costUsd: 0,
              latencyMs: 0,
              attempts: attempt,
              mocked: true,
            },
          });
        }
        problem = parsed.error.issues.map((issue) => issue.message).join('; ');
      }
      // As the gateway: the last answer passes through the request's fallback when it has one (D36).
      const kept = request.fallback?.safeParse(answers[Math.min(3, answers.length) - 1]);
      if (kept?.success === true) {
        return Promise.resolve({
          data: kept.data,
          call: {
            task: request.task,
            role: request.role,
            model: 'fake/writer',
            promptVersion: request.promptVersion,
            inputTokens: 1,
            outputTokens: 1,
            costUsd: 0,
            latencyMs: 0,
            attempts: 3,
            mocked: true,
          },
        });
      }
      return Promise.reject(new AiError('invalid_output', problem));
    },
  };
  return client;
}

describe('strictFacts on scene text (T16)', () => {
  const unbacked = { ...answer, hook: en('Exports, 3x faster') };

  it('asks again when a caption states an unbacked number or comparative', async () => {
    const client = sequenceClient([unbacked, answer]);
    const { data, calls } = await sceneText({ ...input, strictFacts: true }, { client });
    expect(calls[0]?.attempts).toBe(2);
    expect(data.scenes[0]?.captions.en).toBe('Exports just got easy');
    expect(data.flags).toEqual([]);
  });

  it('names the unbacked text in the retry message, in changelog text too', async () => {
    const client = sequenceClient([unbacked, unbacked, unbacked]);
    await expect(sceneText({ ...input, strictFacts: true }, { client })).rejects.toThrow(
      /hook \(en\) states "3x", "faster"/,
    );
    const changelog = sequenceClient([
      { ...changelogAnswer, subtitle: en('Exports, 3x faster') },
      changelogAnswer,
    ]);
    const text = await sceneText({ ...changelogInput, strictFacts: true }, { client: changelog });
    expect(text.calls[0]?.attempts).toBe(2);
  });

  it('D36: on the preview path a line still unbacked after the retries is kept, flagged, for the preview to pause on', async () => {
    const preview = sequenceClient([unbacked, unbacked, unbacked]);
    const kept = await sceneText(
      { ...input, strictFacts: true, flagAfterRetries: true },
      { client: preview },
    );
    expect(preview.attempts).toBe(3);
    expect(kept.calls[0]?.attempts).toBe(3);
    expect(kept.data.scenes[0]?.captions.en).toBe('Exports, 3x faster');
    expect(kept.data.flags.map((flag) => [flag.field, flag.text])).toEqual([
      ['scenes.hook.captions.en', '3x'],
      ['scenes.hook.captions.en', 'faster'],
    ]);
    const changelog = await sceneText(
      { ...changelogInput, strictFacts: true, flagAfterRetries: true },
      {
        client: sequenceClient([
          { ...changelogAnswer, subtitle: en('Exports, 3x faster') },
          { ...changelogAnswer, subtitle: en('Exports, 3x faster') },
          { ...changelogAnswer, subtitle: en('Exports, 3x faster') },
        ]),
      },
    );
    expect(changelog.data.flags.map((flag) => flag.field)).toContain('scenes.intro.subtitle.en');
  });

  it('a number the facts back passes, and without strictFacts the same answer passes with flags', async () => {
    const backed = { ...answer, hook: en('Export 100,000 rows at once') };
    const strict = await sceneText(
      { ...input, strictFacts: true },
      { client: sequenceClient([backed]) },
    );
    expect(strict.calls[0]?.attempts).toBe(1);
    const loose = await sceneText(input, { client: sequenceClient([unbacked]) });
    expect(loose.data.flags.map((flag) => flag.text)).toEqual(['3x', 'faster']);
  });
});

describe('hook choice (D35)', () => {
  const flagged = (indexes: readonly number[]): Brief => ({
    ...brief,
    hooks: {
      x: { options: ['2x faster exports.', 'Beats Excel.', 'CSV is here.'] },
      linkedin: { options: ['One', 'Two', 'Three'] },
    },
    flags: indexes.map((index) => ({
      field: `hooks.x.${String(index)}`,
      text: 'x',
      reason: index === 1 ? ('competitor_name' as const) : ('comparative' as const),
    })),
  });

  it('uses the first hook with no rule 1 or 2 flag, and offers only those', () => {
    expect(chosenHookIndex(flagged([0]), 'x')).toBe(1);
    expect(chosenHookIndex(flagged([0, 1]), 'x')).toBe(2);
    expect(safeHookIndexes(flagged([0, 1]), 'x')).toEqual([2]);
    expect(chosenHook(flagged([0, 1]), 'x')).toBe('CSV is here.');
    // A chosen hook that is flagged falls back to the first safe one; other flags do not count.
    const chosen = flagged([2]);
    const options = ['2x faster exports.', 'Beats Excel.', 'CSV is here.'];
    expect(chosenHookIndex({ ...chosen, hooks: { x: { options, chosen: 2 } } }, 'x')).toBe(0);
    const banned = {
      ...brief,
      flags: [{ field: 'hooks.x.0', text: 'easy', reason: 'banned_word' as const }],
    };
    expect(chosenHookIndex(banned, 'x')).toBe(0);
  });

  it('with all three flagged: no hook, no post for that platform, reason no_safe_hook', async () => {
    const all = flagged([0, 1, 2]);
    expect(chosenHookIndex(all, 'x')).toBeUndefined();
    expect(chosenHook(all, 'x')).toBeUndefined();
    expect(skippedPosts(all, ['x', 'linkedin', 'shorts'])).toEqual([
      { platform: 'x', reason: 'no_safe_hook' },
    ]);
    const client = createFakeClient({
      copy: {
        social: [{ platform: 'linkedin', text: 'One. Exports are here.' }],
        changelog: null,
        newsletter: null,
      },
    });
    const copyInput: CopyInput = {
      kitId: 'kit_1',
      brief: all,
      updateText: 'Reports can now be exported to CSV.',
      platforms: ['x', 'linkedin'],
      changelog: false,
      newsletter: false,
      locales: ['en'],
    };
    const { data } = await copy(copyInput, { client });
    expect(data.outputs.map((output) => output.kind === 'social' && output.platform)).toEqual([
      'linkedin',
    ]);
    expect(data.skipped).toEqual([{ platform: 'x', reason: 'no_safe_hook' }]);
    // The prompt never shows a flagged hook.
    const prompt = JSON.stringify(client.requests[0]?.user);
    expect(prompt).not.toContain('2x faster');
    expect(prompt).toContain('linkedin: One');
  });

  it('a moved hook opens the post and changes the replay key; an unmoved one keeps it', async () => {
    const reply = (text: string) => ({
      copy: { social: [{ platform: 'x', text }], changelog: null, newsletter: null },
    });
    const base: CopyInput = {
      kitId: 'kit_1',
      brief,
      updateText: 'Reports can now be exported to CSV.',
      platforms: ['x'],
      changelog: false,
      newsletter: false,
      locales: ['en'],
    };
    const plain = createFakeClient(reply('Reports now export to CSV. More.'));
    await copy(base, { client: plain });
    const moved = createFakeClient(reply('Export, done. More.'));
    const movedBrief = {
      ...brief,
      flags: [{ field: 'hooks.x.0', text: '2x', reason: 'comparative' as const }],
    };
    await copy({ ...base, brief: movedBrief }, { client: moved });
    const key = (client: { requests: { fingerprint: unknown }[] }) =>
      client.requests[0]?.fingerprint as Record<string, unknown>;
    expect(key(plain).hooks).toBeUndefined();
    expect(key(moved).hooks).toEqual({ x: 1 });
  });

  it('the storyboard prompt takes its tone from the safe hook only', () => {
    const lines = JSON.stringify(userContent({ ...input, brief: flagged([0, 1, 2]) }));
    expect(lines).not.toContain('2x faster');
    expect(lines).toContain('linkedin: One');
    expect(JSON.stringify(userContent({ ...input, brief: flagged([0]) }))).toContain(
      'x: Beats Excel.',
    );
  });
});
