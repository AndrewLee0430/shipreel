import type { Brief, ProductUnderstanding, Scene } from '@shipreel/schema';
import {
  CHANGELOG_FIRST_FOOTAGE_MAX_FRAME,
  CHANGELOG_MIN_FRAMES,
  StoryboardSchema,
  VIDEO_MAX_FRAMES_WIDE,
} from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import { createFakeClient, shortenToFit } from '../testing/fake-client.js';
import { createOpenRouterClient } from '../openrouter.js';
import { brandName, buildChangelogScenes, repeatsText, textLength } from './changelog.js';
import type { StoryboardInput } from './storyboard.js';
import { storyboard } from './storyboard.js';

// Q3 Part B: the changelog storyboard (prompt storyboard/v2) on the founder's Plausible "Compare funnels" kit
// (key moments from its analyze step, 2026-10-22).

const plausible: ProductUnderstanding = {
  summary: 'Funnels now support period comparison.',
  audienceGuess: 'existing_users',
  keyMoments: [
    {
      assetId: 'rec',
      atMs: 26_000,
      box: [0.73, 0.14, 0.21, 0.72],
      reason: 'Compare in the date picker',
    },
    {
      assetId: 'rec',
      atMs: 28_000,
      box: [0.04, 0.1, 0.92, 0.24],
      reason: 'Top stats compare periods',
    },
    {
      assetId: 'rec',
      atMs: 36_000,
      box: [0.04, 0.08, 0.92, 0.41],
      reason: 'Funnel steps compare periods',
    },
    {
      assetId: 'rec',
      atMs: 40_000,
      box: [0.72, 0.34, 0.22, 0.19],
      reason: 'Hover for exact counts',
    },
  ],
};

const brief: Brief = {
  audience: 'existing_users',
  claim: 'Compare funnel steps against the previous period to spot leaks.',
  proofMoment: plausible.keyMoments[2],
  cta: { label: 'Compare your funnels', url: 'https://plausible.io' },
  hooks: {},
  userProvidedFacts: ['Funnels now support period comparison.'],
  flags: [],
};

const en = (text: string) => [{ locale: 'en', text }];

const answer = {
  title: en("What's new"),
  subtitle: en('Funnels and period comparison, now working together.'),
  chapters: [
    {
      title: en('Period comparison'),
      description: en('Put this period next to the previous one.'),
      eyebrow: en('Comparison'),
      moments: [
        { momentIndex: 0, caption: en('Turn on Compare from the date picker') },
        { momentIndex: 1, caption: en('Every top stat shows both periods') },
      ],
    },
    {
      title: en('Funnels'),
      description: en('See which step improved and which one leaks.'),
      eyebrow: en('Funnels'),
      moments: [
        { momentIndex: 2, caption: en('Each step shows both periods') },
        { momentIndex: 3, caption: en('Hover a step for exact counts') },
      ],
    },
  ],
  cta: en('ignored for the primary locale'),
};

const input: StoryboardInput = {
  kitId: 'q3-c008',
  brandKitId: 'brand-1',
  brief,
  understanding: plausible,
  updateText: 'Funnels now support period comparison.',
  templateId: 'changelog',
  templateVersion: '1.0.0',
  locales: ['en'],
  assets: { rec: { kind: 'recording', durationMs: 44_633, width: 1766, height: 1232 } },
  productName: 'Plausible',
  tagline: 'Simple, privacy-friendly analytics',
  ownSiteText:
    'Plausible Analytics | Simple, privacy-friendly analytics\nThe simplest analytics you will use',
  release: { year: 2026, month: 10 },
};

async function build(overrides: Partial<StoryboardInput> = {}, reply: unknown = answer) {
  // An intro squeezed by A07 shortens its subtitle with the cheap model (guardrail 3, S7-W1.2).
  const client = createFakeClient({ storyboard: reply, shorten: shortenToFit });
  const result = await storyboard({ ...input, ...overrides }, { client });
  return { ...result.data, request: client.requests[0] };
}

const V2 = { storyboardPrompt: 'v2' } as const;

const frames = (scenes: readonly Scene[]): number =>
  scenes.reduce((sum, scene) => sum + scene.durationFrames, 0);

describe('changelog storyboard v2 (Q3)', () => {
  it('builds intro, chapter cards with their full-bleed showcases, and the outro, 25–40 s', async () => {
    const { storyboard: board, request } = await build(V2);
    expect(request?.promptVersion).toBe('v2');
    expect(StoryboardSchema.safeParse(board).success).toBe(true);
    expect(board.scenes.map((scene) => `${scene.kind}:${String(scene.chapter ?? '')}`)).toEqual([
      'hook:',
      'chapter:1',
      'showcase:1',
      'showcase:1',
      'chapter:2',
      'showcase:2',
      'showcase:2',
      'cta:',
    ]);
    const intro = board.scenes[0];
    expect(intro?.eyebrow?.en).toBe('Plausible · CHANGELOG');
    expect(intro?.captions.en).toBe("What's new");
    expect(board.release).toEqual({ year: 2026, month: 10 });
    const cta = board.scenes.at(-1);
    expect(cta?.captions.en).toBe('Compare your funnels');
    expect(cta?.subtitle?.en).toBe('Simple, privacy-friendly analytics');
    const showcase = board.scenes.find((scene) => scene.kind === 'showcase');
    expect(showcase?.eyebrow?.en).toBe('Comparison');
    expect(showcase?.shot?.framing).toBe('bleed');
    const total = frames(board.scenes);
    expect(total).toBeGreaterThanOrEqual(CHANGELOG_MIN_FRAMES);
    expect(total).toBeLessThanOrEqual(VIDEO_MAX_FRAMES_WIDE);
    // Footage starts by 5 s: the intro and the first chapter card.
    expect(
      (intro?.durationFrames ?? 0) + (board.scenes[1]?.durationFrames ?? 0),
    ).toBeLessThanOrEqual(CHANGELOG_FIRST_FOOTAGE_MAX_FRAME);
    // Cards fade in; clips play forward in time.
    expect(board.scenes[1]?.shot?.transition).toBe('crossfade');
    const starts = board.scenes.flatMap((scene) =>
      scene.source === undefined ? [] : [scene.source.startMs],
    );
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
  });

  it('asks again when chapters break time order', async () => {
    const swapped = { ...answer, chapters: [answer.chapters[1], answer.chapters[0]] };
    await expect(build(V2, swapped)).rejects.toThrow(/time order/);
  });

  it('drops a site tagline that the guardrails flag, and flags unbacked numbers in chapter text', async () => {
    const { storyboard: board, flags } = await build(
      { ...V2, tagline: 'Now 2x faster than before' },
      {
        ...answer,
        chapters: [
          { ...answer.chapters[0], description: en('Compare 3 periods at once.') },
          answer.chapters[1],
        ],
      },
    );
    expect(board.scenes.at(-1)?.subtitle).toBeUndefined();
    expect(flags.some((flag) => flag.field.includes('chapter-1.subtitle'))).toBe(true);
  });

  it('names the brand from the CTA host when no product name was captured', () => {
    const { productName, ...rest } = input;
    expect(productName).toBe('Plausible');
    expect(brandName(rest)).toBe('Plausible');
    expect(
      brandName({
        ...rest,
        brief: { ...brief, cta: { label: 'Go', url: 'https://www.vela.an-tho.com' } },
      }),
    ).toBe('Vela');
  });
});

// Q4 Part A: storyboard/v3, the benchmark's story (context → mechanism → payoff, proof moment last) and short labels.

const v3Answer = {
  title: en("What's new"),
  subtitle: en('Funnels and period comparison, now working together.'),
  context: [] as { momentIndex: number; eyebrow: unknown; caption: unknown }[],
  chapters: [
    {
      title: en('Period comparison'),
      description: en('Put every metric side by side with the previous period.'),
      eyebrow: en('Comparison'),
      moments: [
        { momentIndex: 0, caption: en('Compare from the date picker') },
        { momentIndex: 1, caption: en('Current vs previous, on every metric') },
      ],
    },
    {
      title: en('Compare inside your funnels'),
      description: en('Every funnel step now carries its own period-over-period delta.'),
      eyebrow: en('Funnels'),
      moments: [
        { momentIndex: 2, caption: en('Deltas on every funnel step') },
        { momentIndex: 3, caption: en('Exact counts on hover') },
      ],
    },
  ],
  cta: en('ignored for the primary locale'),
};

type V3Chapter = (typeof v3Answer.chapters)[number];
const [periods, funnels] = v3Answer.chapters as [V3Chapter, V3Chapter];
const [deltas, hover] = funnels.moments as [
  V3Chapter['moments'][number],
  V3Chapter['moments'][number],
];

const withChapter = (c: number, chapter: Partial<V3Chapter>) => ({
  ...v3Answer,
  chapters: v3Answer.chapters.map((entry, index) =>
    index === c ? { ...entry, ...chapter } : entry,
  ),
});

describe('changelog storyboard v3 (Q4)', () => {
  it('is the default: same scenes as v2, payoff last, 25–40 s', async () => {
    const { storyboard: board, request } = await build({}, v3Answer);
    expect(request?.promptVersion).toBe('v3');
    expect(request?.system).toContain('key moment 2');
    expect(StoryboardSchema.safeParse(board).success).toBe(true);
    expect(board.scenes.map((scene) => `${scene.kind}:${String(scene.chapter ?? '')}`)).toEqual([
      'hook:',
      'chapter:1',
      'showcase:1',
      'showcase:1',
      'chapter:2',
      'showcase:2',
      'showcase:2',
      'cta:',
    ]);
    const total = frames(board.scenes);
    expect(total).toBeGreaterThanOrEqual(CHANGELOG_MIN_FRAMES);
    expect(total).toBeLessThanOrEqual(VIDEO_MAX_FRAMES_WIDE);
  });

  it('rejects a lower third over 6 words, and accepts it at 6', async () => {
    const long = withChapter(1, {
      moments: [
        { momentIndex: 2, caption: en('Every single funnel step now shows its delta') },
        hover,
      ],
    });
    await expect(build({}, long)).rejects.toThrow(/too long: at most 6 words/);
    const six = withChapter(1, {
      moments: [{ momentIndex: 2, caption: en('Every funnel step shows its delta') }, hover],
    });
    await expect(build({}, six)).resolves.toBeDefined();
  });

  it('counts zh-TW labels in characters (at most 12)', async () => {
    const zh = (text: string) => [{ locale: 'zh-TW', text }];
    const translate = (caption: string) => ({
      title: zh('本次更新'),
      subtitle: zh('漏斗與期間比較合而為一'),
      context: [],
      chapters: [
        {
          title: zh('期間比較'),
          description: zh('每個指標都和上一期並排'),
          eyebrow: zh('比較'),
          moments: [
            { momentIndex: 0, caption: zh('日期選單開啟比較') },
            { momentIndex: 1, caption: zh('每個指標兩期並列') },
          ],
        },
        {
          title: zh('漏斗內比較'),
          description: zh('每個漏斗步驟都有自己的期間差異'),
          eyebrow: zh('漏斗'),
          moments: [
            { momentIndex: 2, caption: zh(caption) },
            { momentIndex: 3, caption: zh('滑過看精確人數') },
          ],
        },
      ],
      cta: zh('比較你的漏斗'),
    });
    const locale: Partial<StoryboardInput> = { locales: ['zh-TW'] };
    await expect(build(locale, translate('每一個漏斗步驟現在都顯示期間差異'))).rejects.toThrow(
      /too long: at most 12 characters/,
    );
    await expect(build(locale, translate('每個漏斗步驟的差異'))).resolves.toBeDefined();
  });

  it('counts zh-TW Latin words as one unit and skips punctuation; repeats need 3 words', () => {
    expect(textLength('含 CSV 與 PDF 的選單', 'zh-TW')).toBe(7);
    expect(textLength('輸入問題，Vela 自動檢索 FDA、DailyMed', 'zh-TW')).toBe(11);
    expect(textLength('Deltas on every funnel step', 'en')).toBe(5);
    expect(repeatsText('Funnels', 'Switch between your saved funnels', 'en')).toBe(false);
    expect(repeatsText('Compare inside funnels', 'Compare inside funnels now', 'en')).toBe(true);
    expect(repeatsText('漏斗內比較', '漏斗內比較', 'zh-TW')).toBe(true);
  });

  it('rejects a label that repeats its chapter card', async () => {
    const repeated = withChapter(1, {
      moments: [{ momentIndex: 2, caption: en('Compare inside your funnels') }, hover],
    });
    await expect(build({}, repeated)).rejects.toThrow(/repeats "Compare inside your funnels"/);
  });

  it('rejects a later text that contains the intro subtitle', async () => {
    const echoed = withChapter(0, {
      description: en('Funnels and period comparison, now working together.'),
    });
    await expect(build({}, echoed)).rejects.toThrow(/every text must say something new/);
  });

  it('rejects the proof moment outside the last chapter; a moment after the proof may be left out', async () => {
    const early = { ...v3Answer, chapters: [funnels, periods] };
    await expect(build({}, early)).rejects.toThrow(/put the proof moment \(key moment 2\)/);
    // Footage plays forward: a payoff chapter ends on the proof moment by leaving out the later hover moment.
    const { storyboard: board } = await build({}, withChapter(1, { moments: [deltas] }));
    const last = board.scenes.filter((scene) => scene.kind === 'showcase').at(-1);
    expect(last?.captions.en).toBe('Deltas on every funnel step');
  });

  it('puts an optional context shot after the intro, never the proof moment', async () => {
    const overview: ProductUnderstanding = {
      ...plausible,
      keyMoments: [
        { assetId: 'rec', atMs: 5_000, box: [0.04, 0.1, 0.92, 0.6], reason: 'Dashboard overview' },
        ...plausible.keyMoments,
      ],
    };
    const shift = (entry: V3Chapter['moments'][number]) => ({
      ...entry,
      momentIndex: entry.momentIndex + 1,
    });
    const shifted = {
      ...v3Answer,
      context: [
        { momentIndex: 0, eyebrow: en('Dashboard'), caption: en('Your whole site at a glance') },
      ],
      chapters: v3Answer.chapters.map((chapter) => ({
        ...chapter,
        moments: chapter.moments.map(shift),
      })),
    };
    const { storyboard: board } = await build({ understanding: overview }, shifted);
    expect(board.scenes.slice(0, 3).map((scene) => scene.kind)).toEqual([
      'hook',
      'showcase',
      'chapter',
    ]);
    expect(board.scenes[1]?.chapter).toBeUndefined();
    expect(board.scenes[1]?.eyebrow?.en).toBe('Dashboard');
    const proofAsContext = {
      ...shifted,
      context: [
        { momentIndex: 3, eyebrow: en('Dashboard'), caption: en('Your whole site at a glance') },
      ],
    };
    await expect(build({ understanding: overview }, proofAsContext)).rejects.toThrow(
      /not the context shot/,
    );
  });

  it('asks the model again with the problem and accepts the fixed answer (gateway retry)', async () => {
    const replies: unknown[] = [
      withChapter(1, {
        moments: [{ momentIndex: 2, caption: en('Compare inside your funnels') }, hover],
      }),
      v3Answer,
    ];
    const sent: string[] = [];
    const fetchImpl: typeof fetch = (_url, init) => {
      const body = typeof init?.body === 'string' ? init.body : '';
      sent.push(body);
      // The intro subtitle is over its 2 s limit: one cheap-model shorten call after the writer (S7-W1.2).
      const reply = body.includes('shortened_text')
        ? { text: 'Funnels, compared by period.' }
        : replies.shift();
      return Promise.resolve(
        new Response(
          JSON.stringify({
            model: 'w/model',
            choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(reply) } }],
            usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.001 },
          }),
        ),
      );
    };
    const client = createOpenRouterClient({
      apiKey: 'k',
      models: { vision: 'v/m', writer: 'w/model', cheap: 'c/m', judge: undefined },
      fetchImpl,
      sleep: () => Promise.resolve(),
    });
    const result = await storyboard(input, { client });
    expect(result.calls[0]?.attempts).toBe(2);
    expect(sent[1]).toContain('every text must say something new');
  });

  it('keeps the payoff when the video runs over 40 s: the context shot, then earlier moments go', () => {
    const long = (text: string) => ({
      en: `${text} ${'with many more words to read '.repeat(4)}`,
    });
    const keyMoments = [0, 1, 2, 3, 4, 5, 6].map((i) => ({
      assetId: 'rec',
      atMs: 2_000 + i * 6_000,
      box: [0.1, 0.1, 0.5, 0.5] as [number, number, number, number],
      reason: `moment ${String(i)}`,
    }));
    const v3Input: StoryboardInput = {
      ...input,
      understanding: { ...plausible, keyMoments },
      brief: { ...brief, proofMoment: keyMoments[5] },
    };
    const chapter = (title: string, indexes: number[]) => ({
      title: { en: title },
      description: { en: 'One line about what the viewer gets now.' },
      eyebrow: { en: title },
      moments: indexes.map((momentIndex) => ({
        momentIndex,
        caption: long(`moment ${String(momentIndex)}`),
      })),
    });
    const scenes = buildChangelogScenes(
      {
        title: { en: "What's new" },
        subtitle: { en: 'A release' },
        context: { momentIndex: 0, eyebrow: { en: 'Dashboard' }, caption: long('overview') },
        chapters: [chapter('One', [1, 2]), chapter('Two', [3, 4]), chapter('Three', [5, 6])],
        cta: { en: 'Try it' },
      },
      v3Input,
    );
    expect(frames(scenes)).toBeLessThanOrEqual(VIDEO_MAX_FRAMES_WIDE);
    const shown = scenes.flatMap((scene) =>
      scene.source === undefined ? [] : [scene.source.startMs],
    );
    // The proof moment (32 s, clip from 1.5 s before) and the last chapter stay; the context shot (2 s) went first.
    expect(shown.some((ms) => Math.abs(ms - 32_000) <= 1_500)).toBe(true);
    expect(shown.some((ms) => ms < 3_000)).toBe(false);
    expect(scenes.filter((scene) => scene.kind === 'chapter').at(-1)?.captions.en).toBe('Three');
  });
});

// Q4 Part C: a tagline quoted verbatim from the user's own website (founder 2026-10-23).

describe('own-site tagline in the outro (Q4)', () => {
  const outro = (board: { scenes: readonly Scene[] }) => board.scenes.at(-1);

  it('keeps a verbatim own-site tagline, marks it and treats its comparative as backed', async () => {
    const { storyboard: board, flags } = await build(
      { tagline: 'The simplest analytics you will use' },
      v3Answer,
    );
    expect(outro(board)?.subtitle?.en).toBe('The simplest analytics you will use');
    expect(outro(board)?.subtitleSource).toBe('own-site');
    expect(flags.filter((flag) => flag.field.includes('cta'))).toEqual([]);
  });

  it('drops a paraphrase that the own site does not hold', async () => {
    const { storyboard: board } = await build(
      { tagline: 'The simplest analytics you can use' },
      v3Answer,
    );
    expect(outro(board)?.subtitle).toBeUndefined();
    expect(outro(board)?.subtitleSource).toBeUndefined();
  });

  it('drops reference-site text, and an own-site tagline naming a competitor', async () => {
    const reference = await build(
      {
        tagline: 'Built for teams who ship weekly',
        referenceText: 'Built for teams who ship weekly',
      },
      v3Answer,
    );
    expect(outro(reference.storyboard)?.subtitle).toBeUndefined();
    const competitor = await build(
      {
        tagline: 'Leave Google Analytics behind',
        ownSiteText: 'Leave Google Analytics behind',
        competitorUrls: ['https://analytics.google.com'],
      },
      v3Answer,
    );
    expect(outro(competitor.storyboard)?.subtitle).toBeUndefined();
  });
});
