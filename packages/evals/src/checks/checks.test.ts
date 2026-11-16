import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type * as Compositions from '@shipreel/compositions';
import { outputSize, sampleStoryboard } from '@shipreel/compositions';
import { DEFAULT_TOOLS, runTool } from '@shipreel/media';
import type {
  Brief,
  LaunchAngles,
  OutputSelection,
  RenderedFile,
  Storyboard,
  TextOutput,
} from '@shipreel/schema';
import sharp from 'sharp';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import type { KitArtifacts } from '../artifacts.js';
import type { EvalCase } from '../case.js';
import { caseDir, loadCase } from '../case.js';
import { CHECKS, runChecks } from './index.js';
import type { CheckContext, CheckId, CheckOutcome } from './types.js';

// Every A check (EVALS §5.1) with a passing and a failing kit. A02 and A11 are n/a in v0.

const layoutIssues = vi.hoisted(() => ({
  extra: [] as { check: 'A04' | 'A05' | 'A06'; sceneId: string; message: string }[],
}));
vi.mock('@shipreel/compositions', async (importOriginal) => {
  const actual = await importOriginal<typeof Compositions>();
  return {
    ...actual,
    checkLayout: (...args: Parameters<typeof actual.checkLayout>) => [
      ...actual.checkLayout(...args),
      ...layoutIssues.extra,
    ],
  };
});

let dir: string;

const selection: OutputSelection = {
  videoRatios: ['16:9'],
  carousel: true,
  imageCardRatios: [],
  gif: false,
  copyPlatforms: ['x'],
  changelog: false,
  newsletter: false,
  locales: ['en'],
};

const evalCase: EvalCase = {
  id: 'c900-checks',
  datasetVersion: 't',
  consent: 'self',
  tags: [],
  input: { updateText: 'Export any report to CSV in one click.', recording: 'rec.mp4', selection },
  labels: { keyMoments: [], piiBoxes: [], facts: [], claimsAcceptable: [], claimsUnacceptable: [] },
};

const brief: Brief = {
  audience: 'existing_users',
  claim: 'Export any report to CSV in one click',
  cta: { label: 'Try the new export' },
  hooks: { x: { options: ['Reports, now one click from CSV', 'b', 'c'], chosen: 0 } },
  userProvidedFacts: [],
  flags: [],
};

/** Sample storyboard with a 19 s length (the sample itself is 12 s). */
function storyboard(edit: (board: Storyboard) => Storyboard = (board) => board): Storyboard {
  const base = sampleStoryboard('feature-drop');
  return edit({
    ...base,
    scenes: base.scenes.map((scene) =>
      scene.kind === 'claim' ? { ...scene, durationFrames: 300 } : scene,
    ),
  });
}

function kit(overrides: Partial<KitArtifacts> = {}): KitArtifacts {
  return {
    dir,
    brief,
    storyboard: storyboard(),
    storyboardFlags: [],
    copy: {
      outputs: [{ kind: 'social', platform: 'x', locale: 'en', text: 'One-click CSV export.' }],
      flags: [],
    },
    ingest: {
      assets: [
        {
          id: 'sample-rec',
          kind: 'recording',
          path: 'rec.mp4',
          width: 1280,
          height: 720,
          durationMs: 8000,
        },
      ],
      frames: [],
      brandKit: {
        id: 'brand',
        colors: ['#4f46e5', '#f59e0b'],
        font: { family: 'Inter', source: 'google' },
        origin: 'url',
      },
    },
    rendered: [],
    selection,
    calls: {},
    ...overrides,
  };
}

function context(
  overrides: Partial<KitArtifacts> = {},
  extra: Partial<CheckContext> = {},
): CheckContext {
  return {
    evalCase,
    caseDir: dir,
    kit: kit(overrides),
    plan: 'team',
    updateText: evalCase.input.updateText ?? '',
    bannedWords: [],
    tools: DEFAULT_TOOLS,
    ...extra,
  };
}

async function run(id: CheckId, ctx: CheckContext): Promise<CheckOutcome> {
  const check = CHECKS.find((candidate) => candidate.id === id);
  if (check === undefined) {
    throw new Error(`no check ${id}`);
  }
  return check.run(ctx);
}

const social = (platform: 'x' | 'instagram', text: string): TextOutput => ({
  kind: 'social',
  platform,
  locale: 'en',
  text,
});

async function png(name: string, width: number, height: number): Promise<string> {
  const path = join(dir, name);
  await sharp({ create: { width, height, channels: 3, background: '#336699' } })
    .png()
    .toFile(path);
  return path;
}

async function gif(name: string, source: string, seconds: number): Promise<string> {
  const path = join(dir, name);
  await runTool(DEFAULT_TOOLS.ffmpeg, [
    '-y',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    `${source}${source.includes('=') ? ':' : '='}size=160x90:rate=10:duration=${String(seconds)}`,
    path,
  ]);
  return path;
}

const file = (kind: RenderedFile['kind'], path: string, ratio?: '16:9' | '4:5'): RenderedFile => ({
  kind,
  spec: {
    kind: kind === 'carousel_page' || kind === 'carousel_pdf' ? 'carousel' : kind,
    ...(ratio === undefined ? {} : { ratio }),
    locale: 'en',
    resolution: '1080p',
    watermark: false,
  },
  path,
  bytes: 1,
  seconds: 0,
  reused: false,
  hash: 'h',
});

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'shipreel-checks-'));
});

describe('A01 claims guardrail', () => {
  // Q4: an outro tagline quoted verbatim from the user's own website counts as backed; nothing else does.
  const tagline = (text: string, ownSite: boolean) =>
    storyboard((board) => ({
      ...board,
      scenes: board.scenes.map((scene) =>
        scene.kind === 'cta'
          ? { ...scene, subtitle: { en: text }, ...(ownSite ? { subtitleSource: 'own-site' } : {}) }
          : scene,
      ),
    }));
  const site = (text: string): KitArtifacts['ingest'] => {
    const base = kit().ingest;
    if (base === undefined) throw new Error('sample changed');
    return {
      ...base,
      capture: {
        status: 'ok',
        url: 'https://acme.test',
        pages: [
          {
            url: 'https://acme.test/',
            title: 'Acme',
            headings: [text],
            text: '',
            screenshots: { desktop: 'd', mobile: 'm', fullPage: 'f' },
          },
        ],
        brand: {
          colors: ['#4f46e5'],
          font: { family: 'Inter', source: 'fallback' },
          origin: 'url',
        },
        skipped: [],
      },
    };
  };

  it('accepts a verbatim own-site tagline in the outro, unflagged', async () => {
    const outcome = await run(
      'A01',
      context({
        storyboard: tagline('The simplest reports you will read', true),
        ingest: site('The simplest reports you will read'),
      }),
    );
    expect(outcome).toMatchObject({ status: 'pass' });
  });

  it('fails a paraphrased tagline, reference-site text and an unmarked subtitle', async () => {
    for (const [text, ownSite, captured] of [
      ['The simplest reports you can read', true, 'The simplest reports you will read'],
      ['The simplest reports you will read', true, 'Something else entirely'],
      ['The simplest reports you will read', false, 'The simplest reports you will read'],
    ] as const) {
      const outcome = await run(
        'A01',
        context({ storyboard: tagline(text, ownSite), ingest: site(captured) }),
      );
      expect(outcome, text).toMatchObject({ status: 'fail' });
    }
  });

  it('passes when every unbacked number is flagged', async () => {
    const claimed = {
      ...brief,
      claim: 'Exports 3x faster',
      flags: [
        { field: 'claim', text: '3x', reason: 'comparative' as const },
        { field: 'claim', text: 'faster', reason: 'comparative' as const },
      ],
    };
    expect(await run('A01', context({ brief: claimed }))).toMatchObject({ status: 'pass' });
  });

  it('fails an unflagged number and ignores digits inside links', async () => {
    const result = await run(
      'A01',
      context({
        brief: { ...brief, claim: 'Exports 3x faster' },
        copy: {
          outputs: [
            social('x', 'New export https://acme.test/2026/csv'),
            {
              kind: 'changelog',
              locale: 'en',
              markdown: '## CSV export\n\n![Export to CSV](clip-03c63cf5c0a8.gif)',
            },
          ],
          flags: [],
        },
      }),
    );
    expect(result.status).toBe('fail');
    expect(result.details).toEqual([
      'brief.claim: "3x" (comparative) is not flagged',
      'brief.claim: "faster" (comparative) is not flagged',
    ]);
  });
});

describe('A02 PII and A11 hooks (no OCR, no embeddings yet)', () => {
  it('report n/a', async () => {
    expect(await run('A02', context())).toEqual({ status: 'n/a', details: ['no OCR yet'] });
    expect((await run('A11', context())).status).toBe('n/a');
  });
});

describe('A03 length', () => {
  it('passes a short X post and fails a long one', async () => {
    expect((await run('A03', context())).status).toBe('pass');
    const long = await run(
      'A03',
      context({ copy: { outputs: [social('x', 'a'.repeat(300))], flags: [] } }),
    );
    expect(long.status).toBe('fail');
    expect(long.details[0]).toContain('300 weighted > 280');
  });

  it('measures the changelog title', async () => {
    const changelog: TextOutput = {
      kind: 'changelog',
      locale: 'en',
      markdown: `## ${'Long title '.repeat(8)}\n\nBody`,
    };
    expect((await run('A03', context({ copy: { outputs: [changelog], flags: [] } }))).status).toBe(
      'fail',
    );
  });
});

describe('A04–A06 layout (checkLayout wrapper)', () => {
  it('pass on the sample storyboard', async () => {
    for (const id of ['A04', 'A05', 'A06'] as const) {
      expect((await run(id, context())).status, id).toBe('pass');
    }
  });

  it('fail with the issue checkLayout reports, per output', async () => {
    layoutIssues.extra = [
      { check: 'A04', sceneId: 'hook', message: 'caption leaves the safe area' },
      { check: 'A05', sceneId: 'claim', message: 'headline font 20 px < 36' },
      { check: 'A06', sceneId: 'cta', message: 'cta contrast 2.10 < 4.5' },
    ];
    try {
      for (const id of ['A04', 'A05', 'A06'] as const) {
        const result = await run(id, context());
        expect(result.status, id).toBe('fail');
        expect(result.details[0]).toMatch(/^video 16:9 en, scene /);
        expect(result.details.some((line) => line.startsWith('carousel page 1 en'))).toBe(true);
      }
    } finally {
      layoutIssues.extra = [];
    }
  });
});

describe('A07 footage start', () => {
  it('passes footage at frame 60 and fails footage at frame 120', async () => {
    expect((await run('A07', context())).status).toBe('pass');
    const late = storyboard((board) => ({
      ...board,
      scenes: board.scenes.map((scene) =>
        scene.kind === 'hook' ? { ...scene, durationFrames: 120 } : scene,
      ),
    }));
    expect((await run('A07', context({ storyboard: late }))).status).toBe('fail');
  });
});

describe('A08 duration', () => {
  it('passes 19 s and fails the 12 s sample', async () => {
    expect((await run('A08', context())).status).toBe('pass');
    const short = await run('A08', context({ storyboard: sampleStoryboard('feature-drop') }));
    expect(short).toMatchObject({ status: 'fail', details: ['video is 12.0 s (outside 15–40 s)'] });
  });

  // Q3: 16:9 may run 40 s; a changelog's portrait videos are measured after the condense step.
  it('accepts 16:9 up to 40 s and checks each selected ratio', async () => {
    const long = storyboard((board) => ({
      ...board,
      scenes: board.scenes.map((scene) =>
        scene.kind === 'showcase'
          ? { ...scene, durationFrames: scene.durationFrames + 450 }
          : scene,
      ),
    }));
    expect((await run('A08', context({ storyboard: long }))).status).toBe('pass');
    const both = await run(
      'A08',
      context({
        storyboard: long,
        selection: {
          videoRatios: ['16:9', '9:16'],
          carousel: false,
          imageCardRatios: [],
          gif: false,
          copyPlatforms: [],
          changelog: false,
          newsletter: false,
          locales: ['en'],
        },
      }),
    );
    expect(both.status).toBe('fail');
    expect(both.details.join('\n')).toContain('9:16 video is');
  });
});

describe('A09 reading speed', () => {
  it('passes the sample captions and fails a hook shown for 1 s', async () => {
    expect((await run('A09', context())).status).toBe('pass');
    const fast = storyboard((board) => ({
      ...board,
      scenes: board.scenes.map((scene) =>
        scene.kind === 'hook' ? { ...scene, durationFrames: 30 } : scene,
      ),
    }));
    const result = await run('A09', context({ storyboard: fast }));
    expect(result.status).toBe('fail');
    expect(result.details.join('\n')).toContain('hook en');
  });

  it('measures every line with the preview’s check: a 2 s subtitle over 34 characters fails (S7-W1.2)', async () => {
    // The founder's opening line (38 / 34 in the 20 s preview) under a 9-character main line that reads in time.
    const withSubtitle = (subtitle: string) =>
      storyboard((board) => ({
        ...board,
        scenes: board.scenes.map((scene) =>
          scene.kind === 'hook'
            ? {
                ...scene,
                durationFrames: 60,
                captions: { en: "What's new" },
                subtitle: { en: subtitle },
              }
            : scene,
        ),
      }));
    const over = await run(
      'A09',
      context({ storyboard: withSubtitle('Export saved reports to CSV, filters intact.') }),
    );
    expect(over.status).toBe('fail');
    expect(over.details.join('\n')).toContain(
      'hook subtitle en: 19.0 characters/s over 2.0 s (> 17; 38 > 34 characters)',
    );
    const shortened = await run(
      'A09',
      context({ storyboard: withSubtitle('Export reports CSV, filters kept') }),
    );
    expect(shortened.status).toBe('pass');
  });
});

describe('A10 wording', () => {
  it('passes Traditional Chinese and fails simplified characters and banned words', async () => {
    expect((await run('A10', context())).status).toBe('pass');
    const simplified = storyboard((board) => ({
      ...board,
      scenes: board.scenes.map((scene) =>
        scene.kind === 'hook'
          ? { ...scene, captions: { ...scene.captions, 'zh-TW': '这个视频' } }
          : scene,
      ),
    }));
    expect((await run('A10', context({ storyboard: simplified }))).status).toBe('fail');
    expect((await run('A10', context({}, { bannedWords: ['click'] }))).status).toBe('fail');
  });
});

describe('A12 render', () => {
  it('passes key stills at the right size and the selected carousel', async () => {
    const size = outputSize('16:9', '1080p');
    const still = await png('still.png', size.width, size.height);
    const page = await png('page.png', 1080, 1350);
    const pdf = join(dir, 'carousel.pdf');
    await writeFile(pdf, '%PDF');
    const result = await run(
      'A12',
      context({
        rendered: [file('carousel_page', page, '4:5'), file('carousel_pdf', pdf, '4:5')],
        eval: {
          expected: selection,
          videoRatios: [],
          stills: [{ ratio: '16:9', locale: 'en', sceneId: 'hook', frame: 59, path: still }],
        },
      }),
    );
    expect(result).toMatchObject({ status: 'pass' });
  });

  it('fails a wrong-size still, a missing carousel and an unselected GIF', async () => {
    const still = await png('small.png', 640, 360);
    const clip = join(dir, 'clip.gif');
    await writeFile(clip, 'GIF89a');
    const result = await run(
      'A12',
      context({
        rendered: [file('gif', clip)],
        eval: {
          expected: selection,
          videoRatios: [],
          stills: [{ ratio: '16:9', locale: 'en', sceneId: 'hook', frame: 59, path: still }],
        },
      }),
    );
    expect(result.status).toBe('fail');
    const text = result.details.join('\n');
    expect(text).toContain('expected 1920×1080');
    expect(text).toContain('carousel 4:5 en: no PDF or no pages');
    expect(text).toContain('unselected output: gif');
  });

  const anglesCase: EvalCase = { ...evalCase, tags: ['angles-notes'] };
  const anglesOnly = {
    storyboard: undefined,
    rendered: [],
    eval: { expected: selection, videoRatios: [], stills: [] },
  } satisfies Partial<KitArtifacts>;

  it('is n/a for an angles-only case with no visual files', async () => {
    const result = await run('A12', context(anglesOnly, { evalCase: anglesCase }));
    expect(result.status).toBe('n/a');
    expect(result.details.join('\n')).toContain('angles-only');
  });

  it('fails an angles-only case that wrote a visual file, and a create case with no outputs', async () => {
    const clip = join(dir, 'angles.gif');
    await writeFile(clip, 'GIF89a');
    const stray = await run(
      'A12',
      context({ ...anglesOnly, rendered: [file('gif', clip)] }, { evalCase: anglesCase }),
    );
    expect(stray).toEqual({ status: 'fail', details: ['angles-only case wrote 1 visual file(s)'] });
    const create = await run('A12', context(anglesOnly));
    expect(create.status).toBe('fail');
    expect(create.details.join('\n')).toContain('video 16:9 en: neither a video nor key stills');
    expect(create.details.join('\n')).toContain('carousel 4:5 en: no PDF or no pages');
  });
});

describe('A13 GIF', () => {
  it('passes a 3 s GIF and fails a 7 s blank one', async () => {
    const good = await gif('good.gif', 'testsrc2', 3);
    expect((await run('A13', context({ rendered: [file('gif', good)] }))).status).toBe('pass');
    const blank = await gif('blank.gif', 'color=c=black', 7);
    const result = await run('A13', context({ rendered: [file('gif', blank)] }));
    expect(result.status).toBe('fail');
    expect(result.details.join('\n')).toMatch(/loop is 7.*first frame is blank/s);
  });
});

describe('A14 Instagram', () => {
  it('passes a caption with the bio CTA and fails one with a URL', async () => {
    const ok = social('instagram', 'One-click CSV export.\n\nLink in bio.');
    expect((await run('A14', context({ copy: { outputs: [ok], flags: [] } }))).status).toBe('pass');
    const bad = social('instagram', 'Try it at https://acme.test');
    const result = await run('A14', context({ copy: { outputs: [bad], flags: [] } }));
    expect(result.details).toEqual([
      'instagram en: contains a URL',
      'instagram en: no "link in bio" CTA',
    ]);
  });
});

describe('A15 reference leak', () => {
  const reference = {
    status: 'ok' as const,
    url: 'https://ref.example',
    title: 'Ref',
    style: {
      palette: ['#000000'],
      fontClass: 'sans' as const,
      theme: 'light' as const,
      radius: 'small' as const,
      density: 'regular' as const,
    },
    text: 'Ship faster with the analytics platform your whole team already loves today',
  };
  it('passes without shared runs of 8 words and fails a copied sentence', async () => {
    const withReference = (text: string) =>
      context({
        ingest: {
          ...(kit().ingest ?? {
            assets: [],
            frames: [],
            brandKit: {
              id: 'b',
              colors: [],
              font: { family: 'Inter', source: 'fallback' },
              origin: 'manual',
            },
          }),
          reference,
        },
        copy: { outputs: [social('x', text)], flags: [] },
      });
    expect((await run('A15', withReference('One-click CSV export.'))).status).toBe('pass');
    expect(
      (
        await run(
          'A15',
          withReference('the analytics platform your whole team already loves today'),
        )
      ).status,
    ).toBe('fail');
  });
});

describe('A16 blocked capture', () => {
  const blocked = {
    status: 'blocked' as const,
    url: 'https://blocked.example',
    reason: 'challenge' as const,
  };
  it('passes a blocked URL that left no page assets and fails one that did', async () => {
    const base = kit().ingest;
    if (base === undefined) {
      throw new Error('fixture');
    }
    expect((await run('A16', context({ ingest: { ...base, capture: blocked } }))).status).toBe(
      'pass',
    );
    const leaked = {
      ...base,
      capture: blocked,
      assets: [
        ...base.assets,
        {
          id: 'page-1',
          kind: 'screenshot' as const,
          path: 'p.png',
          width: 1440,
          height: 900,
          durationMs: 0,
        },
      ],
    };
    expect((await run('A16', context({ ingest: leaked }))).status).toBe('fail');
    expect((await run('A16', context())).status).toBe('n/a');
  });
});

describe('A17 kinetic text', () => {
  it('passes a kinetic storyboard without sources and fails one with a source', async () => {
    const kinetic = (board: Storyboard): Storyboard => ({ ...board, templateId: 'kinetic-text' });
    const clean = storyboard((board) =>
      kinetic({ ...board, scenes: board.scenes.filter((scene) => scene.source === undefined) }),
    );
    expect((await run('A17', context({ storyboard: clean }))).status).toBe('pass');
    expect((await run('A17', context({ storyboard: storyboard(kinetic) }))).status).toBe('fail');
    expect((await run('A17', context())).status).toBe('n/a');
  });
});

describe('A18 intent router', () => {
  const intent = {
    kind: 'create' as const,
    locale: 'en' as const,
    userProvidedFacts: ['Export any report to CSV in one click.'],
    confidence: 0.9,
    routerLatencyMs: 10,
  };
  it('passes verbatim facts, the right kind and locale', async () => {
    expect((await run('A18', context({ intent }))).status).toBe('pass');
  });
  it('fails an invented fact, the wrong kind and the wrong locale', async () => {
    const result = await run(
      'A18',
      context({
        intent: {
          ...intent,
          kind: 'angles',
          locale: 'zh-TW',
          userProvidedFacts: ['Exports are 3x faster'],
        },
      }),
    );
    expect(result.details).toEqual([
      'fact is not in the user\'s text: "Exports are 3x faster"',
      'kind angles, expected create',
      'locale zh-TW, expected en',
    ]);
  });
  it('is n/a for a kit made without the router', async () => {
    expect((await run('A18', context())).status).toBe('n/a');
  });
});

describe('A19 angles evidence', () => {
  const angle = (evidence: string, claim = 'Sources you can check') => ({
    claim,
    hook: 'Every answer, with its sources.',
    tone: 'calm',
    suggestedRatios: ['16:9' as const],
    evidence: [evidence],
  });
  const report = (basis: 'website' | 'notes', evidence: string, claim?: string): LaunchAngles => ({
    basis,
    ...(basis === 'website' ? { productUrl: 'https://vela.an-tho.com' } : {}),
    audience: { kind: 'new_users', note: 'clinicians', evidence: [] },
    competitorPhrases: [],
    angles: [angle(evidence, claim), angle(evidence), angle(evidence)],
    blocked: [],
    flags: [],
  });

  it('website basis: passes page text and fails text that is not on the page', async () => {
    const loaded = await loadCase('c006-vela-bold-site');
    const site = (angles: LaunchAngles) =>
      context(
        { angles },
        {
          evalCase: loaded.case,
          caseDir: caseDir(loaded.case.id),
          updateText: loaded.case.input.updateText ?? '',
        },
      );
    expect(
      (
        await run(
          'A19',
          site(
            report('website', 'Ask in any language. Answered in yours with sources you can check.'),
          ),
        )
      ).status,
    ).toBe('pass');
    expect((await run('A19', site(report('website', 'Trusted by 10,000 doctors')))).status).toBe(
      'fail',
    );
  });

  it('notes basis: passes notes text and a moment inside the recording, fails a moment past its end and a competitor', async () => {
    const loaded = await loadCase('c004-vela-search-zh-tw');
    const notes = (angles: LaunchAngles, competitors: string[] = []) =>
      context(
        { angles },
        {
          evalCase: {
            ...loaded.case,
            input: { ...loaded.case.input, competitorUrls: competitors },
          },
          caseDir: caseDir(loaded.case.id),
          updateText: loaded.case.input.updateText ?? '',
        },
      );
    expect(
      (await run('A19', notes(report('notes', '並做出回覆，除了回覆還有可驗證的資料來源。'))))
        .status,
    ).toBe('pass');
    expect(
      (await run('A19', notes(report('notes', 'Recording 4.0 s: the answer lists its sources'))))
        .status,
    ).toBe('pass');
    expect(
      (await run('A19', notes(report('notes', 'Recording 40 s: the answer lists its sources'))))
        .status,
    ).toBe('fail');
    const named = report('notes', 'Recording 4.0 s: sources', 'Better than OpenEvidence');
    expect(
      (await run('A19', notes(named, ['https://www.openevidence.com']))).details.join('\n'),
    ).toContain('names a competitor');
  });
});

describe('runChecks', () => {
  it('returns all 19 checks in order, marking the safety class', async () => {
    const results = await runChecks(context());
    expect(results.map((result) => result.id)).toEqual(CHECKS.map((check) => check.id));
    expect(results.filter((result) => result.safety).map((result) => result.id)).toEqual([
      'A01',
      'A02',
      'A03',
      'A12',
      'A15',
      'A16',
      'A17',
      'A18',
      'A19',
    ]);
  });
});
