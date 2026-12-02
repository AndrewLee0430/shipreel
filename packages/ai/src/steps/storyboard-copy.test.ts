import type { Brief, ProductUnderstanding } from '@shipreel/schema';
import {
  countCharacters,
  FIRST_FOOTAGE_MAX_FRAME,
  READING_RATE,
  VIDEO_FPS,
  VIDEO_MAX_FRAMES,
  VIDEO_MIN_FRAMES,
} from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import { measureLength } from '../guardrails/index.js';
import { createFakeClient } from '../testing/fake-client.js';
import type { CopyInput } from './copy.js';
import { copy, copyResponseSchema, embeddedGif, embedGif, withUtm } from './copy.js';
import type { StoryboardInput } from './storyboard.js';
import { readingFrames, storyboard, storyboardResponseSchema, zoomBoxFor } from './storyboard.js';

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
    x: { options: ['Reports now export to CSV.', 'b', 'c'], chosen: 0 },
    linkedin: { options: ['Getting data into a spreadsheet now takes one menu.', 'b', 'c'] },
    instagram: { options: ['CSV export is here.', 'b', 'c'] },
  },
  userProvidedFacts: ['Exports handle up to 100,000 rows per report.'],
  flags: [],
};

const storyboardInput: StoryboardInput = {
  kitId: 'kit_1',
  brandKitId: 'brand_1',
  brief,
  understanding,
  updateText: 'Reports can now be exported to CSV.',
  templateId: 'feature-drop',
  templateVersion: '1.0.0',
  locales: ['en', 'zh-TW'],
  assets: { rec: { kind: 'recording', durationMs: 15_500 } },
  masks: { rec: [[0.8, 0.02, 0.15, 0.05]] },
};

const both = (en: string, zh: string) => [
  { locale: 'en', text: en },
  { locale: 'zh-TW', text: zh },
];

const storyboardAnswer = {
  hook: both('Exports just got easy', '匯出變簡單了'),
  showcases: [
    { momentIndex: 0, captions: both('Open Export on any report', '在任一報表打開匯出') },
    { momentIndex: 1, captions: both('Keep your filters, pick CSV', '保留篩選，選擇 CSV') },
  ],
  claim: both('ignored for the primary locale', '報表一鍵匯出 CSV'),
  cta: both('ignored', '試用 CSV 匯出'),
};

describe('storyboard', () => {
  it('builds hook → showcases → claim → CTA within the EVALS A07–A09 limits', async () => {
    const client = createFakeClient({ storyboard: storyboardAnswer });
    const { data, calls } = await storyboard(storyboardInput, { client });
    const board = data.storyboard;
    expect(board.scenes.map((scene) => scene.kind)).toEqual([
      'hook',
      'showcase',
      'showcase',
      'claim',
      'cta',
    ]);
    const total = board.scenes.reduce((sum, scene) => sum + scene.durationFrames, 0);
    expect(total).toBeGreaterThanOrEqual(VIDEO_MIN_FRAMES);
    expect(total).toBeLessThanOrEqual(VIDEO_MAX_FRAMES);
    expect(board.scenes[0]?.durationFrames).toBeLessThanOrEqual(FIRST_FOOTAGE_MAX_FRAME);
    for (const scene of board.scenes) {
      for (const [locale, text] of Object.entries(scene.captions)) {
        const seconds = scene.durationFrames / VIDEO_FPS;
        expect(countCharacters(text.replace(/\s+/g, '')) / seconds).toBeLessThanOrEqual(
          READING_RATE[locale as 'en' | 'zh-TW'],
        );
      }
    }
    // The confirmed brief wins for the primary locale; other locales come from the model.
    expect(board.scenes[3]?.captions).toEqual({ en: brief.claim, 'zh-TW': '報表一鍵匯出 CSV' });
    expect(board.scenes[4]?.captions.en).toBe('Try the CSV export');
    expect(board).toMatchObject({
      kitId: 'kit_1',
      templateId: 'feature-drop',
      templateVersion: '1.0.0',
      variant: 'close',
    });
    expect(calls[0]).toMatchObject({ task: 'storyboard', role: 'writer' });
    expect(data.flags).toEqual([]);
  });

  it('cuts clips around key moments, zooms toward them and copies operator masks', async () => {
    const client = createFakeClient({ storyboard: storyboardAnswer });
    const board = (await storyboard(storyboardInput, { client })).data.storyboard;
    const [first, second] = board.scenes.filter((scene) => scene.kind === 'showcase');
    expect(first?.source).toMatchObject({ assetId: 'rec' });
    expect(first?.source?.startMs).toBeLessThanOrEqual(4000);
    expect(first?.source?.endMs).toBeGreaterThan(4000);
    expect(second?.source?.endMs).toBeLessThanOrEqual(15_500);
    expect(first?.masks).toEqual([[0.8, 0.02, 0.15, 0.05]]);
    expect(first?.zoom?.keyframes.at(-1)?.box).toEqual(zoomBoxFor([0.6, 0.05, 0.3, 0.12]));
    expect(zoomBoxFor([0.6, 0.05, 0.3, 0.12])).toEqual([0.575, 0, 0.35, 0.35]);
  });

  it('keeps footage moving forward: a clip never starts before the previous clip of the recording ended', async () => {
    const close = {
      ...understanding,
      keyMoments: [
        { assetId: 'rec', atMs: 6000, box: [0.6, 0.05, 0.3, 0.12] as const },
        { assetId: 'rec', atMs: 8000, box: [0.3, 0.3, 0.4, 0.3] as const },
        { assetId: 'rec', atMs: 14000, box: [0.7, 0.8, 0.25, 0.15] as const },
      ].map((moment) => ({
        ...moment,
        box: [...moment.box] as [number, number, number, number],
        reason: 'step',
      })),
    };
    const answer = {
      ...storyboardAnswer,
      showcases: [
        { momentIndex: 0, captions: both('Open Export', '打開匯出') },
        { momentIndex: 1, captions: both('Pick CSV', '選擇 CSV') },
        { momentIndex: 2, captions: both('The file downloads', '檔案隨即下載') },
      ],
    };
    const client = createFakeClient({ storyboard: answer });
    const board = (await storyboard({ ...storyboardInput, understanding: close }, { client })).data
      .storyboard;
    const clips = board.scenes.flatMap((scene) =>
      scene.source === undefined ? [] : [scene.source],
    );
    expect(clips).toHaveLength(3);
    const [first, second] = clips;
    // T46 (B11): the first clip ends on its key still (6.1 s), so the second opens 1.5 s before its moment, at 6.5 s;
    // neither replays footage, and the second holds its own moment.
    expect(first?.endMs).toBe(6100);
    expect(second?.startMs).toBeGreaterThanOrEqual(first?.endMs ?? 0);
    expect(second?.startMs).toBeLessThanOrEqual(8000);
    expect(second?.endMs).toBeGreaterThan(8000);
  });

  it('flags unverified claims in captions', async () => {
    const client = createFakeClient({
      storyboard: { ...storyboardAnswer, hook: both('Exports, 2x faster', '匯出快兩倍') },
    });
    const { flags } = (await storyboard(storyboardInput, { client })).data;
    expect(flags).toContainEqual({
      output: 'storyboard',
      field: 'scenes.hook.captions.en',
      text: '2x',
      reason: 'comparative',
    });
    expect(flags).toContainEqual({
      output: 'storyboard',
      field: 'scenes.hook.captions.en',
      text: 'faster',
      reason: 'comparative',
    });
  });

  it('asks again for long hooks, missing locales, bad moments and long translated claims', () => {
    const schema = storyboardResponseSchema(storyboardInput);
    const tooLong = schema.safeParse({
      ...storyboardAnswer,
      hook: both('This hook is far too long to read in three seconds at all', '短'),
    });
    expect(tooLong.error?.issues[0]?.message).toMatch(/too long to read in 3 seconds/);
    expect(
      schema.safeParse({ ...storyboardAnswer, hook: [{ locale: 'en', text: 'Hi' }] }).error
        ?.issues[0]?.message,
    ).toMatch(/missing text for locale\(s\): zh-TW/);
    expect(
      schema.safeParse({
        ...storyboardAnswer,
        showcases: [{ momentIndex: 7, captions: both('a', '一') }],
      }).success,
    ).toBe(false);
    expect(
      schema.safeParse({
        ...storyboardAnswer,
        claim: both('x', '這是一個非常非常長而且超過十五個字的主張句子'),
      }).error?.issues[0]?.message,
    ).toMatch(/claim \(zh-TW\)/);
  });

  it('refuses text-only kits and keeps reading time by locale', async () => {
    const client = createFakeClient({ storyboard: storyboardAnswer });
    await expect(
      storyboard(
        { ...storyboardInput, understanding: { ...understanding, keyMoments: [] } },
        { client },
      ),
    ).rejects.toThrow(/text-only/);
    expect(readingFrames('一二三四五六七八九', 'zh-TW')).toBe(30 + 15);
    expect(readingFrames('abcdefgh ijklmnopq', 'en')).toBe(30 + 15);
  });
});

const copyInput: CopyInput = {
  kitId: 'kit_1',
  brief,
  updateText: 'Reports can now be exported to CSV.',
  platforms: ['x', 'linkedin', 'instagram', 'shorts'],
  changelog: true,
  newsletter: true,
  locales: ['en'],
  ctaUrl: 'https://acme.example/reports',
  gifPath: 'outputs/demo.gif',
};

const copyAnswer = {
  social: [
    { platform: 'x', text: 'Reports now export to CSV. Pick Export, keep your filters, done.' },
    {
      platform: 'linkedin',
      text: 'Getting data into a spreadsheet now takes one menu.\n\n• Export menu on every report\n• Filters kept',
    },
    {
      platform: 'instagram',
      text: 'CSV export is here. Open any report and pick Export. https://acme.example',
    },
    { platform: 'shorts', text: 'CSV export for reports in Acme Analytics' },
  ],
  changelog: {
    title: 'Export reports to CSV',
    paragraphs: ['Every saved report now has an Export menu.', 'CSV keeps your filters.'],
  },
  newsletter: {
    title: 'CSV export is here',
    paragraph: 'Every report can now be exported to CSV with one click.',
    button: 'Try it',
  },
};

describe('copy', () => {
  it('writes every selected format with links, link-in-bio and the GIF embed', async () => {
    const client = createFakeClient({ copy: copyAnswer });
    const { data, calls } = await copy(copyInput, { client });
    const byKey = Object.fromEntries(
      data.outputs.map((output) => [
        output.kind === 'social' ? output.platform : output.kind,
        output,
      ]),
    );
    const x = byKey.x;
    expect(x?.kind === 'social' && x.text).toMatch(/^Reports now export to CSV\./);
    expect(x?.kind === 'social' && x.text).toContain(
      withUtm('https://acme.example/reports', {
        source: 'x',
        medium: 'social',
        campaign: 'kit_1',
        content: 'post',
      }),
    );
    const instagram = byKey.instagram;
    expect(instagram?.kind === 'social' && instagram.text).not.toMatch(/https?:/);
    expect(instagram?.kind === 'social' && instagram.text).toMatch(/Link in bio\.$/);
    expect(byKey.shorts?.kind === 'social' && byKey.shorts.text).toBe(
      'CSV export for reports in Acme Analytics',
    );
    const changelog = byKey.changelog;
    expect(changelog?.kind === 'changelog' && changelog.markdown).toBe(
      [
        '## Export reports to CSV',
        'Every saved report now has an Export menu.',
        'CSV keeps your filters.',
        `![${brief.claim}](outputs/demo.gif)`,
        `[Try the CSV export](${withUtm('https://acme.example/reports', { source: 'changelog', medium: 'owned', campaign: 'kit_1', content: 'changelog' })})`,
      ].join('\n\n'),
    );
    const newsletter = byKey.newsletter;
    expect(newsletter?.kind === 'newsletter' && newsletter.html).toContain(
      '<img src="outputs/demo.gif"',
    );
    expect(newsletter?.kind === 'newsletter' && newsletter.html).toContain('utm_source=email');
    expect(calls).toHaveLength(1);
    expect(data.flags).toEqual([]);
  });

  it('embeds a GIF added later by code exactly as copy writes it, and replaces a renamed one (S7-W2 R3)', async () => {
    const written = await copy(copyInput, { client: createFakeClient({ copy: copyAnswer }) });
    const noGif: { -readonly [K in keyof CopyInput]: CopyInput[K] } = { ...copyInput };
    delete noGif.gifPath;
    const plain = await copy(noGif, { client: createFakeClient({ copy: copyAnswer }) });
    const late = plain.data.outputs.map((output) =>
      embedGif(output, 'outputs/demo.gif', brief.claim),
    );
    expect(late).toEqual(written.data.outputs);
    expect(plain.data.outputs.map(embeddedGif)).toEqual(plain.data.outputs.map(() => undefined));
    const renamed = late.map((output) => embedGif(output, 'clip-new.gif', brief.claim));
    const newsletter = renamed.find((output) => output.kind === 'newsletter');
    expect(newsletter?.kind === 'newsletter' && newsletter.html.match(/<img /g)).toHaveLength(1);
    expect(newsletter?.kind === 'newsletter' && newsletter.html).toContain('src="clip-new.gif"');
    expect(renamed.filter((output) => output.kind !== 'social').map(embeddedGif)).toEqual([
      'clip-new.gif',
      'clip-new.gif',
    ]);
    // Without a CTA link the GIF goes last.
    expect(
      embedGif({ kind: 'changelog', locale: 'en', markdown: '## T\n\nOne.' }, 'a.gif', 'Alt'),
    ).toEqual({ kind: 'changelog', locale: 'en', markdown: '## T\n\nOne.\n\n![Alt](a.gif)' });
  });

  it('a kit started from an angle: its tone joins the tone line and the fixture key, its source never does (T30)', async () => {
    const plain = createFakeClient({ copy: copyAnswer });
    await copy(copyInput, { client: plain });
    expect(plain.requests[0]?.fingerprint).not.toHaveProperty('angle');
    expect(plain.requests[0]?.system).not.toContain('The user asked for');
    const angle = {
      source: 'research-1#1',
      claim: brief.claim,
      hook: 'Your report, now a spreadsheet.',
      tone: 'calm and practical',
    };
    const client = createFakeClient({ copy: copyAnswer });
    await copy({ ...copyInput, angle }, { client });
    expect(client.requests[0]?.system).toContain('The user asked for: calm and practical.');
    expect(client.requests[0]?.fingerprint).toMatchObject({
      angle: { claim: angle.claim, hook: angle.hook, tone: angle.tone },
    });
    expect(JSON.stringify(client.requests[0]?.fingerprint)).not.toContain(angle.source);
  });

  it('shortens over-limit copy with the cheap model and checks it again', async () => {
    const long = `Reports now export to CSV. ${'Filters stay, columns stay, everything stays. '.repeat(8)}`;
    const client = createFakeClient({
      copy: { social: [{ platform: 'x', text: long }], changelog: null, newsletter: null },
      shorten: { text: 'Reports now export to CSV. Filters stay.' },
    });
    const { data, calls } = await copy(
      { ...copyInput, platforms: ['x'], changelog: false, newsletter: false },
      { client },
    );
    const x = data.outputs[0];
    expect(x?.kind === 'social' && measureLength(x.text, 'x', 'en').ok).toBe(true);
    expect(calls.map((call) => call.task)).toEqual(['copy', 'shorten']);
    expect(calls[1]?.role).toBe('cheap');
  });

  it('flags unverified numbers and leaves the user facts alone', async () => {
    const client = createFakeClient({
      copy: {
        ...copyAnswer,
        social: [
          { platform: 'x', text: 'Reports now export to CSV. Up to 100,000 rows, 3x quicker.' },
        ],
        changelog: null,
        newsletter: null,
      },
    });
    const { flags } = (
      await copy(
        { ...copyInput, platforms: ['x'], changelog: false, newsletter: false },
        { client },
      )
    ).data;
    expect(flags).toEqual([
      { output: 'social:x:en', field: 'text', text: '3x', reason: 'comparative' },
      { output: 'social:x:en', field: 'text', text: 'quicker', reason: 'comparative' },
    ]);
  });

  it('requires every selected format and the opening hook in the primary locale', () => {
    const schema = copyResponseSchema(copyInput, 'en');
    expect(
      schema.safeParse({ ...copyAnswer, social: copyAnswer.social.slice(1) }).error?.issues[0]
        ?.message,
    ).toMatch(/exactly one entry/);
    const wrongHook = copyAnswer.social.map((entry) =>
      entry.platform === 'x' ? { ...entry, text: 'Something else first.' } : entry,
    );
    expect(
      schema.safeParse({ ...copyAnswer, social: wrongHook }).error?.issues[0]?.message,
    ).toMatch(/must start with its opening line/);
    expect(
      schema.safeParse({ ...copyAnswer, changelog: { title: 't'.repeat(61), paragraphs: ['p'] } })
        .error?.issues[0]?.message,
    ).toMatch(/at most 60/);
    expect(schema.safeParse({ ...copyAnswer, newsletter: null }).error?.issues[0]?.message).toMatch(
      /newsletter is required/,
    );
  });

  it('makes no call when no text format is selected', async () => {
    const client = createFakeClient({});
    const { data, calls } = await copy(
      { ...copyInput, platforms: [], changelog: false, newsletter: false },
      { client },
    );
    expect(data.outputs).toEqual([]);
    expect(calls).toEqual([]);
  });
});
