import { cp, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { LlmClient, LlmRequest, LlmResult } from '@shipreel/ai';
import type { HandoffRequest } from '@shipreel/ai';
import {
  AiError,
  createHandoffClient,
  createReplayClient,
  DEFAULT_FIXTURES_DIR,
  findSimplifiedChinese,
  fixturePath,
} from '@shipreel/ai';
import type { RenderKitDeps } from '@shipreel/compositions';
import { DEFAULT_RENDER_DEPS, planCarousel, TEMPLATE_VERSIONS } from '@shipreel/compositions';
import { musicTracks } from '@shipreel/audio';
import { DEFAULT_TOOLS, GIF_MAX_BYTES } from '@shipreel/media';
import type { BrandAnalysis } from '@shipreel/media';
import type { BrandKit, BriefStep, RenderRun, UrlCapture } from '@shipreel/schema';
import { briefOf, previewBlockers, RenderRunSchema } from '@shipreel/schema';
import { beforeAll, describe, expect, it } from 'vitest';

import { parseKitArgs } from './args.js';
import { pendingRequests, resumeStepAfter } from './handoff.js';
import type { KitDeps, KitReport } from './kit.js';
import { brandColorLines, KitStop, rerenderOptions, resolveIntent, runKit } from './kit.js';
import { editKitText, readBriefStep } from './text-edits.js';

// `pnpm cli kit` on the demo fixture with MOCK_LLM replay (responses recorded by the real demo run with
// --record), real ffmpeg ingest and GIF, and fake Remotion renderers. Nothing touches the network.

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const DEMO = [
  '--update',
  'fixtures/media/acme-export-demo.md',
  '--recording',
  'fixtures/media/acme-export-demo.webm',
  '--masks',
  'fixtures/media/acme-export-demo.masks.json',
  '--fact',
  'Exports handle up to 100,000 rows per report.',
  '--cta',
  'https://acme-demo.test/reports',
  '--locales',
  'en',
  '--kit-id',
  'acme-export-demo-en',
];
const FULL = ['--video', '16:9', '--carousel', '--gif', '--copy', 'x,linkedin', '--changelog'];
/** 1×1 PNG, enough for pdf-lib. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

interface Harness {
  readonly deps: KitDeps;
  readonly tasks: string[];
  readonly renders: string[];
  readonly questions: string[];
}

function harness(answer = true): Harness {
  const tasks: string[] = [];
  const renders: string[] = [];
  const questions: string[] = [];
  const replay = createReplayClient({ fixturesDir: DEFAULT_FIXTURES_DIR });
  const client: LlmClient = {
    complete: (request) => {
      tasks.push(request.task);
      return replay.complete(request);
    },
  };
  const render: RenderKitDeps = {
    ...DEFAULT_RENDER_DEPS,
    bundle: () => {
      renders.push('bundle');
      return Promise.resolve('bundle://fake');
    },
    serve: () =>
      Promise.resolve({
        origin: 'http://127.0.0.1:1',
        urlFor: (path: string) => `http://127.0.0.1:1/${encodeURIComponent(path)}`,
        close: () => Promise.resolve(),
      }),
    renderVideo: async ({ output }) => {
      renders.push('video');
      await writeFile(output, 'video');
      return { path: output, seconds: 1 };
    },
    renderCarousel: async ({ props, outDir, baseName }) => {
      renders.push('carousel');
      const pages: string[] = [];
      for (let i = 0; i < planCarousel(props.storyboard).length; i += 1) {
        const page = join(
          outDir,
          `${baseName ?? 'carousel'}-${String(i + 1).padStart(2, '0')}.png`,
        );
        await writeFile(page, PNG);
        pages.push(page);
      }
      return { pages, seconds: 1 };
    },
    renderImageCard: async ({ output }) => {
      renders.push('card');
      await writeFile(output, PNG);
      return { path: output, seconds: 1 };
    },
    renderWatermark: async ({ output }) => {
      renders.push('watermark');
      await writeFile(output, PNG);
      return { path: output, seconds: 1 };
    },
    extractStill: async (_video, _atMs, output) => {
      renders.push('cover');
      await writeFile(output, PNG);
      return output;
    },
    renderPreviewStills: async ({ props, outDir }) => {
      renders.push('preview');
      const stills = ['hook', 'showcase-1', 'claim', 'cta'].map((sceneId, index) => ({
        sceneId,
        frame: index * 60,
        path: join(outDir, `preview-${String(index + 1)}-${sceneId}.png`),
      }));
      expect(props.spec.kind).toBe('video');
      for (const still of stills) {
        await writeFile(still.path, PNG);
      }
      return { stills, seconds: 1 };
    },
    mixAudio: async (mix) => {
      renders.push(mix.music === undefined ? 'mix:clicks' : 'mix:music');
      await writeFile(mix.output, 'video with audio');
      return { path: mix.output };
    },
  };
  return {
    tasks,
    renders,
    questions,
    deps: {
      client,
      mockLlm: true,
      render,
      tools: DEFAULT_TOOLS,
      confirm: (question) => {
        questions.push(question);
        return Promise.resolve(answer);
      },
      log: () => undefined,
      now: () => new Date('2026-10-13T00:00:00.000Z'),
    },
  };
}

async function deliverables(dir: string): Promise<string[]> {
  return (await readdir(dir))
    .filter((name) => !['steps', 'work', 'cost.json', 'masks.json'].includes(name))
    .sort();
}

let out: string;
let first: KitReport;
let firstRun: Harness;

beforeAll(async () => {
  out = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
  firstRun = harness();
  first = await runKit(
    parseKitArgs([...DEMO, ...FULL, '--yes', '--out', out], ROOT),
    firstRun.deps,
  );
});

describe('pnpm cli kit (MOCK_LLM)', () => {
  it('runs every step once and writes only the selected files', async () => {
    expect(firstRun.tasks).toEqual(['analyze', 'brief', 'storyboard', 'shorten', 'copy']);
    // The storyboard picked a CC0 track, so the silent video gets the music and click mix (PRD F-9 v1.7).
    expect(firstRun.renders.filter((name) => name !== 'bundle').sort()).toEqual([
      'carousel',
      'cover',
      'mix:music',
      'video',
    ]);
    const names = await deliverables(out);
    expect(names).toEqual([...first.files].sort());
    const count = (pattern: RegExp): number => names.filter((name) => pattern.test(name)).length;
    expect(count(/^video-16x9-en-\w+\.mp4$/)).toBe(1);
    expect(count(/^cover-16x9-en-\w+\.png$/)).toBe(1);
    expect(count(/^carousel-en-\w+-\d\d\.png$/)).toBeGreaterThanOrEqual(5);
    expect(count(/^carousel-en-\w+\.pdf$/)).toBe(1);
    expect(count(/^clip-\w+\.gif$/)).toBe(1);
    expect(count(/^clip-\w+\.mp4$/)).toBe(1);
    expect(names.filter((name) => /\.(txt|md|html)$/.test(name))).toEqual([
      'changelog-en.md',
      'copy-linkedin-en.txt',
      'copy-x-en.txt',
    ]);
    expect(count(/9x16|4x5|card-|newsletter/)).toBe(0);
    const gif = names.find((name) => name.endsWith('.gif')) ?? '';
    expect((await stat(join(out, gif))).size).toBeLessThan(GIF_MAX_BYTES);
  });

  it('saves one step JSON per step with prompt, model and template versions', async () => {
    const steps = (await readdir(join(out, 'steps'))).sort();
    expect(steps).toEqual([
      'analyze.json',
      'brief.json',
      'copy.json',
      'ingest.upload.json',
      'media.derive.json',
      'render.json',
      'storyboard.json',
    ]);
    const read = async (name: string) =>
      JSON.parse(await readFile(join(out, 'steps', `${name}.json`), 'utf8')) as {
        step: string;
        kitId: string;
        promptVersions: string[];
        templateVersion?: string;
        usage: { llmCalls: { mocked: boolean }[]; renderSeconds?: number; render?: RenderRun };
      };
    for (const step of [
      'ingest.upload',
      'analyze',
      'brief',
      'storyboard',
      'render',
      'media.derive',
      'copy',
    ]) {
      const envelope = await read(step);
      expect(envelope.step).toBe(step);
      expect(envelope.kitId).toBe('acme-export-demo-en');
    }
    expect((await read('analyze')).promptVersions).toEqual(['analyze/v1']);
    // T16: the brief phase writes the brief and the scene text; the storyboard step is code only.
    expect((await read('brief')).promptVersions).toEqual([
      'brief/v1',
      'storyboard/v3',
      'shorten/v1',
    ]);
    expect((await read('storyboard')).promptVersions).toEqual([]);
    expect((await read('storyboard')).templateVersion).toBe(TEMPLATE_VERSIONS.changelog);
    expect((await read('render')).usage.renderSeconds).toBeGreaterThan(0);
    const run = (await read('render')).usage.render;
    expect(RenderRunSchema.safeParse(run).success).toBe(true);
    expect(run?.concurrency).toBeGreaterThanOrEqual(1);
    expect(run?.retries).toEqual([]);
    expect((await read('copy')).usage.llmCalls.every((call) => call.mocked)).toBe(true);
  });

  it('writes cost.json with tokens, USD, render seconds and storage', async () => {
    const cost = JSON.parse(await readFile(join(out, 'cost.json'), 'utf8')) as typeof first.cost;
    expect(cost).toMatchObject({
      kitId: 'acme-export-demo-en',
      mockLlm: true,
      plan: 'team',
      template: `changelog@${TEMPLATE_VERSIONS.changelog}`,
    });
    expect(Object.keys(cost.steps)).toEqual([
      'ingest.upload',
      'analyze',
      'brief',
      'storyboard',
      'render',
      'copy',
    ]);
    expect(cost.llm).toMatchObject({ calls: 5, usd: 0 });
    expect(cost.render.files).toBe(first.files.length - 3);
    expect(cost.render.seconds).toBeGreaterThan(0);
    expect(cost.storage.outputBytes).toBeGreaterThan(0);
    expect(cost.usd).toEqual({ llm: 0, render: 0, total: 0 });
  });

  it('a 9:16-only --from render keeps the reused changelog storyboard in cost.json and render.json (BACKLOG B5)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    await cp(join(out, 'steps'), join(dir, 'steps'), { recursive: true });
    const h = harness();
    const sfx: string[] = [];
    const report = await runKit(
      parseKitArgs(
        [...DEMO, '--video', '9:16', '--copy', 'none', '--yes', '--out', dir, '--from', 'render'],
        ROOT,
      ),
      {
        ...h.deps,
        render: {
          ...h.deps.render,
          mixAudio: async (mix) => {
            sfx.push(...(mix.sfx ?? []).map((effect) => effect.path));
            await writeFile(mix.output, 'video with audio');
            return { path: mix.output };
          },
        },
      },
    );
    expect(h.tasks).toEqual([]);
    // A 9:16-only selection alone would pick feature-drop (`defaultTemplate`); the storyboard is a changelog.
    expect(report.storyboard?.templateId).toBe('changelog');
    expect(report.template).toBe('changelog');
    const cost = JSON.parse(await readFile(join(dir, 'cost.json'), 'utf8')) as typeof first.cost;
    expect(cost.template).toBe(`changelog@${TEMPLATE_VERSIONS.changelog}`);
    const render = JSON.parse(await readFile(join(dir, 'steps', 'render.json'), 'utf8')) as {
      templateVersion?: string;
    };
    expect(render.templateVersion).toBe(TEMPLATE_VERSIONS.changelog);
    // The chapter cuts keep their whoosh (Q3), which the feature-drop name had dropped.
    expect(sfx.some((path) => path.includes('whoosh'))).toBe(true);
  });

  it('links the copy with UTM and embeds the selected GIF in the changelog', async () => {
    const gif = first.files.find((name) => name.endsWith('.gif')) ?? '';
    expect(await readFile(join(out, 'changelog-en.md'), 'utf8')).toContain(`](${gif})`);
    const x = await readFile(join(out, 'copy-x-en.txt'), 'utf8');
    expect(x).toContain('utm_source=x&utm_medium=social&utm_campaign=acme-export-demo-en');
  });

  it('--from copy reuses every saved step and rendered file', async () => {
    // The first run wrote the copy alongside the render (T16); this one writes it after (render reused).
    const texts = async () =>
      Promise.all(
        ['changelog-en.md', 'copy-x-en.txt', 'copy-linkedin-en.txt'].map((name) =>
          readFile(join(out, name), 'utf8'),
        ),
      );
    const copyData = async () =>
      (JSON.parse(await readFile(join(out, 'steps', 'copy.json'), 'utf8')) as { data: unknown })
        .data;
    const [parallelTexts, parallelData] = [await texts(), await copyData()];
    const again = harness();
    const report = await runKit(
      parseKitArgs([...DEMO, ...FULL, '--yes', '--out', out, '--from', 'copy'], ROOT),
      again.deps,
    );
    expect(again.tasks).toEqual(['copy']);
    expect(again.renders).toEqual([]);
    expect([...report.files].sort()).toEqual([...first.files].sort());
    expect(report.cost.steps.analyze).toEqual({ seconds: 0, reused: true });
    expect(report.cost.llm.calls).toBe(5);
    // Copy output identical, the GIF embed included.
    expect(await copyData()).toEqual(parallelData);
    expect(await texts()).toEqual(parallelTexts);
  });

  it('writes the copy alongside the render: its call is made while a video renders (T16)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    const h = harness();
    let copied: () => void = () => undefined;
    const copyCalled = new Promise<void>((done) => {
      copied = done;
    });
    const client: LlmClient = {
      complete: (request) => {
        if (request.task === 'copy') {
          copied();
        }
        return h.deps.client.complete(request);
      },
    };
    const report = await runKit(parseKitArgs([...DEMO, ...FULL, '--yes', '--out', dir], ROOT), {
      ...h.deps,
      client,
      render: {
        ...h.deps.render,
        // A sequential runner would never call copy before this resolves.
        renderVideo: async (options) => {
          await Promise.race([
            copyCalled,
            new Promise((_, fail) =>
              setTimeout(() => {
                fail(new Error('copy did not run alongside the render'));
              }, 20_000),
            ),
          ]);
          return h.deps.render.renderVideo(options);
        },
      },
    });
    expect(h.tasks).toEqual(['analyze', 'brief', 'storyboard', 'shorten', 'copy']);
    const gif = report.files.find((name) => name.endsWith('.gif')) ?? '?';
    expect(await readFile(join(dir, 'changelog-en.md'), 'utf8')).toContain(`](${gif})`);
    // The renderer drew the stills before the video.
    const drawn = h.renders.filter((name) => name !== 'bundle');
    expect(drawn.indexOf('carousel')).toBeLessThan(drawn.indexOf('video'));
  });
});

/** Rewrites steps/brief.json's claim (top level and current version) and clears every saved flag. */
async function handEditClaim(dir: string, claim: string): Promise<void> {
  const briefPath = join(dir, 'steps', 'brief.json');
  const envelope = JSON.parse(await readFile(briefPath, 'utf8')) as {
    data: { claim: string; flags: unknown[]; sceneText?: { flags: unknown[] } };
  };
  envelope.data.claim = claim;
  envelope.data.flags = [];
  if (envelope.data.sceneText !== undefined) {
    envelope.data.sceneText.flags = [];
  }
  await writeFile(briefPath, JSON.stringify(envelope));
}

describe('confirm before render (PRD §2 principle 3)', () => {
  it('stops before the storyboard when the brief is declined', async () => {
    const declined = harness(false);
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    await cp(join(out, 'steps'), join(dir, 'steps'), { recursive: true });
    const run = runKit(
      parseKitArgs([...DEMO, ...FULL, '--out', dir, '--from', 'storyboard'], ROOT),
      declined.deps,
    );
    await expect(run).rejects.toMatchObject({ name: 'KitStop', exitCode: 0 });
    expect(declined.questions).toEqual(['Confirm the brief and build the storyboard?']);
    expect(declined.tasks).toEqual([]);
    expect(await deliverables(dir)).toEqual([]);
  });

  it('never pre-confirms red-flagged claims with --yes, even when the file holds no flag (B9)', async () => {
    const flagged = harness();
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    await cp(join(out, 'steps'), join(dir, 'steps'), { recursive: true });
    // A hand edit: the claim states an unbacked comparison and the file says nothing about it.
    await handEditClaim(dir, 'Exports run 2x faster');
    const run = runKit(
      parseKitArgs([...DEMO, ...FULL, '--yes', '--out', dir, '--from', 'storyboard'], ROOT),
      flagged.deps,
    );
    await expect(run).rejects.toBeInstanceOf(KitStop);
    await expect(run).rejects.toMatchObject({ exitCode: 3 });
    await expect(run).rejects.toThrow(/comparative/);
    expect(flagged.tasks).toEqual([]);
    expect(flagged.renders).toEqual([]);
  });
});

describe('UI review hooks (S7-lite)', () => {
  it('re-checks an edited brief, bounces red flags back, then shows the storyboard with 4 stills', async () => {
    const ui = harness();
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    await cp(join(out, 'steps'), join(dir, 'steps'), { recursive: true });
    const seen: { claims: string[]; flags: string[][]; stills: number; steps: string[] } = {
      claims: [],
      flags: [],
      stills: 0,
      steps: [],
    };
    const report = await runKit(
      parseKitArgs([...DEMO, '--video', '16:9', '--out', dir, '--from', 'storyboard'], ROOT),
      {
        ...ui.deps,
        onStep: (step, state) => {
          seen.steps.push(`${step}:${state}`);
        },
        reviewBrief: (brief) => {
          seen.claims.push(brief.claim);
          seen.flags.push(brief.flags.map((flag) => flag.reason));
          // The first edit adds an unverified number and is bounced; the second restores the recorded claim
          // (so the storyboard replay fixture, keyed on the brief, still matches).
          const claim = seen.claims.length === 1 ? 'Export reports 3x faster' : seen.claims[0];
          return Promise.resolve({ ...brief, ...(claim === undefined ? {} : { claim }) });
        },
        reviewStoryboard: (storyboard, stills) => {
          seen.stills = stills.length;
          expect(storyboard.scenes[0]?.kind).toBe('hook');
          return Promise.resolve(true);
        },
      },
    );
    expect(seen.claims).toHaveLength(2);
    expect(seen.claims[1]).toBe('Export reports 3x faster');
    expect(seen.flags[0]).toEqual([]);
    // "3x faster" trips the comparative guardrail (PRD F-4); the second review sees the red flags.
    expect(seen.flags[1]?.length).toBeGreaterThan(0);
    expect(seen.flags[1]?.every((reason) => reason === 'comparative')).toBe(true);
    expect(seen.stills).toBe(4);
    expect(report.stills).toHaveLength(4);
    expect(seen.steps).toEqual([
      'storyboard:start',
      'storyboard:done',
      'preview:start',
      'preview:done',
      'render:start',
      'render:done',
    ]);
    expect(ui.questions).toEqual([]);
    const saved = JSON.parse(await readFile(join(dir, 'steps', 'brief.json'), 'utf8')) as {
      data: { claim: string; flags: unknown[] };
    };
    expect(saved.data).toMatchObject({ claim: seen.claims[0], flags: [] });
  });

  it('stops when the brief review returns nothing', async () => {
    const ui = harness();
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    await cp(join(out, 'steps'), join(dir, 'steps'), { recursive: true });
    const run = runKit(
      parseKitArgs([...DEMO, ...FULL, '--out', dir, '--from', 'storyboard'], ROOT),
      { ...ui.deps, reviewBrief: () => Promise.resolve(undefined) },
    );
    await expect(run).rejects.toMatchObject({ name: 'KitStop', exitCode: 0 });
    expect(ui.renders).toEqual([]);
  });

  it('captures a reference URL for style and the leak guardrail, and refuses it without a user agent', async () => {
    const ref = harness();
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    const argv = [...DEMO, ...FULL, '--reference', 'https://ref.example', '--yes', '--out', dir];
    await expect(runKit(parseKitArgs(argv, ROOT), ref.deps)).rejects.toMatchObject({
      exitCode: 2,
    });
    const urls: string[] = [];
    await runKit(parseKitArgs(argv, ROOT), {
      ...ref.deps,
      captureReference: (url) => {
        urls.push(url);
        return Promise.resolve({
          status: 'ok',
          url,
          title: 'Ref',
          style: {
            palette: ['#123456'],
            fontClass: 'serif',
            theme: 'dark',
            radius: 'large',
            density: 'airy',
          },
          text: 'A reference page with words that must never leak into the copy of a kit.',
        });
      },
    });
    expect(urls).toEqual(['https://ref.example']);
    const ingest = JSON.parse(await readFile(join(dir, 'steps', 'ingest.upload.json'), 'utf8')) as {
      data: { reference: { status: string; style: { fontClass: string } } };
    };
    expect(ingest.data.reference).toMatchObject({ status: 'ok', style: { fontClass: 'serif' } });
  });
});

describe('autopilot with intent (PRD v1.8 principle 3)', () => {
  it('runs intent → ingest → analyze → brief → storyboard → render → copy with no stop, no stills, no question', async () => {
    const auto = harness(false);
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    const lines: string[] = [];
    const steps: string[] = [];
    const report = await runKit(
      parseKitArgs([...DEMO, ...FULL, '--intent', '--autopilot', '--out', dir], ROOT),
      {
        ...auto.deps,
        log: (line) => lines.push(line),
        onStep: (step, state) => steps.push(`${step}:${state}`),
      },
    );
    expect(auto.tasks).toEqual(['intent', 'analyze', 'brief', 'storyboard', 'shorten', 'copy']);
    expect(auto.questions).toEqual([]);
    expect(steps).not.toContain('preview:start');
    expect(auto.renders).not.toContain('preview');
    expect(report.stills).toEqual([]);
    expect(report.intent?.kind).toBe('create');
    expect(report.intent?.routerLatencyMs).toBeGreaterThanOrEqual(0);
    expect(report.intent?.userProvidedFacts).toEqual([
      'Exports handle up to 100,000 rows per report.',
    ]);
    expect(report.selection).toEqual(parseKitArgs([...DEMO, ...FULL], ROOT).selection);
    expect(report.brief.claim).toBeTruthy();
    expect(report.storyboard?.scenes[0]?.kind).toBe('hook');
    expect(report.understanding.keyMoments.length).toBeGreaterThanOrEqual(3);
    expect(report.brandKit.id).toBe('brand-acme-export-demo-en');
    expect(report.template).toBe('changelog');
    expect(report.mode).toBe('close');
    expect([...report.files].sort()).toEqual([...first.files].sort());
    expect(lines.some((line) => line.startsWith('  Router: create, en, 1 fact(s)'))).toBe(true);
    expect((await readdir(join(dir, 'steps'))).sort()).toContain('intent.json');
    expect(report.cost.llm.calls).toBe(6);
    expect(Object.keys(report.cost.steps)[0]).toBe('intent');
  });

  it('--intent keeps the flags authoritative for formats and only records whether --locales was given', () => {
    const options = parseKitArgs([...DEMO, '--intent'], ROOT);
    expect(options.intent).toEqual({ locales: true });
    const bare = parseKitArgs(['--update', 'fixtures/media/acme-export-demo.md', '--intent'], ROOT);
    expect(bare.intent).toEqual({ locales: false });
    const explicit = parseKitArgs(
      [...DEMO, '--intent', '--video', '9:16', '--music', 'calm'],
      ROOT,
    );
    expect(explicit.selection).toMatchObject({ videoRatios: ['9:16'], carousel: false });
    expect(explicit.musicMood).toBe('calm');
    // Only a resumed render changes the saved track; a new storyboard just picks from the pool.
    expect(explicit.musicChange).toBeUndefined();
    expect(parseKitArgs([...DEMO, '--music', 'calm', '--from', 'render'], ROOT).musicChange).toBe(
      'calm',
    );
    expect(() => parseKitArgs([...DEMO, '--music', 'loud'], ROOT)).toThrow(/--music/);
  });

  it('--music on a saved storyboard steps one track calmer or livelier, never the same; none is silent (UX3.1)', async () => {
    let dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    await cp(join(out, 'steps'), join(dir, 'steps'), { recursive: true });
    const rank = new Map(musicTracks().map((track) => [track.id, track.energyRank]));
    const run = async (mood: string) => {
      const h = harness();
      const lines: string[] = [];
      const report = await runKit(
        parseKitArgs(
          [
            ...DEMO,
            '--video',
            '16:9',
            '--music',
            mood,
            '--autopilot',
            '--out',
            dir,
            '--from',
            'render',
          ],
          ROOT,
        ),
        { ...h.deps, log: (line) => lines.push(line) },
      );
      return { h, lines, trackId: report.storyboard?.audio?.musicTrackId };
    };
    let current = first.storyboard?.audio?.musicTrackId;
    expect(current).toBeDefined();
    // Climb to the liveliest track that fits first, so the walk down below visits more than one track whatever the
    // first pick was (with a small library the demo may already start on the calmest).
    for (let i = 0; i < 12; i += 1) {
      const step = await run('upbeat');
      if (step.lines.some((line) => line.includes('already the liveliest track that fits'))) {
        expect(step.trackId).toBe(current);
        break;
      }
      expect(rank.get(step.trackId ?? '')).toBeGreaterThan(rank.get(current ?? '') ?? 0);
      current = step.trackId;
    }
    // The walk down runs in a fresh folder with only the climbed steps, so no video of the climb is reused.
    const climbed = dir;
    dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    await cp(join(climbed, 'steps'), join(dir, 'steps'), { recursive: true });
    const visited = [current];
    for (let i = 0; i < 12; i += 1) {
      const step = await run('calm');
      expect(step.h.tasks).toEqual([]);
      expect(step.lines).toContain(
        '  Reusing saved steps: ingest.upload, analyze, brief, storyboard',
      );
      if (step.lines.some((line) => line.includes('already the calmest track that fits'))) {
        // The calm end: the track stays and the video file is reused, not re-rendered.
        expect(step.trackId).toBe(current);
        expect(step.h.renders).not.toContain('video');
        break;
      }
      expect(step.trackId).not.toBe(current);
      expect(rank.get(step.trackId ?? '')).toBeLessThan(rank.get(current ?? '') ?? 0);
      expect(
        step.lines.some((line) => line.startsWith('  Music: "') && line.includes(' → "')),
      ).toBe(true);
      expect(step.h.renders).toContain('mix:music');
      current = step.trackId;
      visited.push(current);
    }
    expect(visited.length).toBeGreaterThan(1);
    expect(new Set(visited).size).toBe(visited.length);
    const livelier = await run('upbeat');
    expect(rank.get(livelier.trackId ?? '')).toBeGreaterThan(rank.get(current ?? '') ?? 0);

    const silent = await run('none');
    expect(silent.trackId).toBeUndefined();
    expect(silent.h.renders).toContain('mix:clicks');
    expect(silent.h.renders).not.toContain('mix:music');
    expect((await run('none')).lines).toContain('  Music: none; unchanged.');
    // From silence, a music edit picks from that pool again.
    const back = await run('calm');
    expect(musicTracks('calm').map((track) => track.id)).toContain(back.trackId);
    // A music edit re-saves the storyboard, which makes no call since T16; the storyboard call stays on the brief
    // step that wrote the scene text (BACKLOG B3).
    const read = async (step: string) =>
      JSON.parse(await readFile(join(dir, 'steps', `${step}.json`), 'utf8')) as {
        promptVersions: string[];
        usage: { llmCalls: unknown[] };
      };
    expect((await read('storyboard')).usage.llmCalls).toHaveLength(0);
    const brief = await read('brief');
    expect(brief.usage.llmCalls).toHaveLength(3);
    expect(brief.promptVersions.some((version) => version.startsWith('storyboard/'))).toBe(true);
  });

  it('--transitions varied and fewer re-render the videos only; default brings back the original file (Q2)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    await cp(out, dir, { recursive: true });
    const firstVideo = first.files.find((name) => name.startsWith('video-16x9-'));
    const firstCover = first.files.find((name) => name.startsWith('cover-16x9-'));
    const run = async (level?: string) => {
      const h = harness();
      const lines: string[] = [];
      const report = await runKit(
        parseKitArgs(
          [
            ...DEMO,
            '--video',
            '16:9',
            ...(level === undefined ? [] : ['--transitions', level]),
            '--autopilot',
            '--out',
            dir,
            '--from',
            'render',
          ],
          ROOT,
        ),
        { ...h.deps, log: (line) => lines.push(line) },
      );
      return { h, lines, report };
    };
    const varied = await run('varied');
    expect(varied.h.tasks).toEqual([]);
    expect(varied.lines).toContain(
      '  Reusing saved steps: ingest.upload, analyze, brief, storyboard',
    );
    expect(
      varied.lines.some((line) =>
        /^ {2}Transitions: varied, cuts on the [\d.]+ BPM beat/.test(line),
      ),
    ).toBe(true);
    expect(varied.report.transitions).toBe('varied');
    expect(varied.report.storyboard?.transitions).toBe('varied');
    const saved = async () =>
      (
        JSON.parse(await readFile(join(dir, 'steps', 'storyboard.json'), 'utf8')) as {
          data: { storyboard: { transitions?: string; motion?: string } };
        }
      ).data.storyboard;
    expect((await saved()).transitions).toBe('varied');
    const variedVideo = varied.report.files.find((name) => name.startsWith('video-16x9-'));
    expect(variedVideo).not.toBe(firstVideo);
    // The cover is reused, not cut again; the video is longer only by beat rounding.
    expect(varied.h.renders).toEqual(['bundle', 'video', 'mix:music']);
    expect(varied.report.files).toContain(firstCover);
    const standardFrames =
      first.storyboard?.scenes.reduce((sum, s) => sum + s.durationFrames, 0) ?? 0;
    expect(varied.report.videoFrames).toBeGreaterThanOrEqual(standardFrames);
    // The scene times are the varied video's own (S7-W5 C5): they end where the re-timed video ends.
    const variedTimes = varied.report.sceneTimes?.['16:9'] ?? [];
    const lastVaried = variedTimes.at(-1);
    expect(variedTimes.map((time) => time.sceneId)).toEqual(
      first.storyboard?.scenes.map((scene) => scene.id),
    );
    expect((lastVaried?.from ?? 0) + (lastVaried?.durationInFrames ?? 0)).toBe(
      varied.report.videoFrames,
    );
    for (const time of variedTimes) {
      expect(time.shownFrame).toBeGreaterThanOrEqual(time.from);
      expect(time.shownFrame).toBeLessThan(time.from + time.durationInFrames);
    }

    const again = await run('varied');
    expect(again.report.files).toContain(variedVideo);
    expect(again.h.renders).not.toContain('video');

    // Fewer: a third video file, the same length as the default, the cover reused.
    const fewer = await run('fewer');
    expect(fewer.report.transitions).toBe('fewer');
    expect(fewer.lines).toContain(
      '  Transitions: fewer (cuts and short crossfades, gentle camera moves).',
    );
    const fewerVideo = fewer.report.files.find((name) => name.startsWith('video-16x9-'));
    expect([firstVideo, variedVideo]).not.toContain(fewerVideo);
    expect(fewer.h.renders).toEqual(['bundle', 'video', 'mix:music']);
    expect(fewer.report.files).toContain(firstCover);
    expect(fewer.report.videoFrames).toBe(standardFrames);

    const back = await run('default');
    expect(back.report.transitions).toBe('default');
    expect(back.report.storyboard).not.toHaveProperty('transitions');
    expect(back.report.files).toContain(firstVideo);
    expect(back.h.renders).not.toContain('video');
    expect(() => parseKitArgs([...DEMO, '--transitions', 'wild'], ROOT)).toThrow(/--transitions/);
    expect(() => parseKitArgs([...DEMO, '--motion', 'bold'], ROOT)).toThrow();

    // A kit saved before Q2 with bold motion loads as varied and renders the same file as above.
    const old = await saved();
    old.motion = 'bold';
    delete old.transitions;
    const envelope = JSON.parse(await readFile(join(dir, 'steps', 'storyboard.json'), 'utf8')) as {
      data: { storyboard: unknown };
    };
    envelope.data.storyboard = old;
    await writeFile(join(dir, 'steps', 'storyboard.json'), JSON.stringify(envelope));
    const migrated = await run();
    expect(migrated.report.transitions).toBe('varied');
    expect(migrated.report.files).toContain(variedVideo);
    expect(migrated.h.renders).not.toContain('video');

    // The transition and music edits re-save the storyboard; its call must stay on it (BACKLOG B3).
    const storyboardCalls = async (kitDir: string) =>
      (
        JSON.parse(await readFile(join(kitDir, 'steps', 'storyboard.json'), 'utf8')) as {
          usage: { llmCalls: unknown[] };
        }
      ).usage.llmCalls;
    expect(await storyboardCalls(dir)).toEqual(await storyboardCalls(out));
  });

  it('a varied kit keeps every call in its step files and cost.json, as the spend ledger has them (BACKLOG B3)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    const h = harness();
    // Stand-in for the eval spend ledger (EVALS §9.1): every call the gateway reports, as it happens.
    const ledger: unknown[] = [];
    const replay = createReplayClient({
      fixturesDir: DEFAULT_FIXTURES_DIR,
      onCall: (call) => ledger.push(call),
    });
    const report = await runKit(
      parseKitArgs([...DEMO, ...FULL, '--transitions', 'varied', '--yes', '--out', dir], ROOT),
      { ...h.deps, client: replay },
    );
    expect(report.storyboard?.transitions).toBe('varied');
    const stepCalls: unknown[] = [];
    for (const name of await readdir(join(dir, 'steps'))) {
      const envelope = JSON.parse(await readFile(join(dir, 'steps', name), 'utf8')) as {
        usage?: { llmCalls?: unknown[] };
      };
      stepCalls.push(...(envelope.usage?.llmCalls ?? []));
    }
    const key = (calls: unknown[]) => calls.map((call) => JSON.stringify(call)).sort();
    expect(ledger.length).toBe(5);
    expect(key(stepCalls)).toEqual(key(JSON.parse(JSON.stringify(ledger)) as unknown[]));
    expect(report.cost.llm.calls).toBe(ledger.length);
    const cost = JSON.parse(await readFile(join(dir, 'cost.json'), 'utf8')) as typeof report.cost;
    expect(cost.llm.calls).toBe(ledger.length);
  });

  it('rerenderOptions: the videos phase can take a ratio subset, the copy phase only the posts asked for', () => {
    const options = parseKitArgs([...DEMO, ...FULL, '--autopilot', '--intent'], ROOT);
    const previous = {
      selection: options.selection,
      template: options.template ?? ('feature-drop' as const),
      mode: options.mode,
      brief: first.brief,
      intent: first.intent,
    };
    const videos = rerenderOptions(
      options,
      previous,
      { videoRatios: ['9:16'], music: 'calm' },
      'videos',
    );
    expect(videos).toMatchObject({ from: 'render', musicChange: 'calm', autopilot: true });
    expect(
      rerenderOptions(
        options,
        { ...previous, transitions: 'varied' },
        { videoRatios: ['9:16'] },
        'videos',
      ),
    ).toMatchObject({ transitions: 'varied' });
    expect(rerenderOptions(options, previous, { transitions: 'fewer' }, 'videos')).toMatchObject({
      transitions: 'fewer',
      from: 'render',
    });
    // A ratio alone never touches the music (the saved track stays for every ratio).
    expect(
      rerenderOptions(options, previous, { videoRatios: ['9:16'] }, 'videos'),
    ).not.toHaveProperty('musicChange');
    expect(
      rerenderOptions(
        { ...options, musicChange: 'calm' },
        previous,
        { copyPlatforms: ['x'] },
        'copy',
      ),
    ).not.toHaveProperty('musicChange');
    // A carousel add renders from the saved storyboard: nothing but the carousel, no writer call.
    const carousel = rerenderOptions(options, previous, { carousel: true }, 'carousel');
    expect(carousel).toMatchObject({ from: 'render' });
    expect(carousel.selection).toMatchObject({
      carousel: true,
      videoRatios: [],
      copyPlatforms: [],
      gif: false,
    });
    expect(videos.selection).toMatchObject({
      videoRatios: ['9:16'],
      carousel: false,
      copyPlatforms: [],
      gif: false,
    });
    expect(videos).not.toHaveProperty('intent');
    const copy = rerenderOptions(options, previous, { copyPlatforms: ['x'] }, 'copy');
    expect(copy).toMatchObject({ from: 'copy' });
    expect(copy.selection).toMatchObject({
      videoRatios: [],
      carousel: false,
      copyPlatforms: ['x'],
    });
    const stills = rerenderOptions(options, previous, {}, 'stills');
    expect(stills.selection.videoRatios).toEqual([]);
    expect(stills.selection.carousel).toBe(true);
  });

  it('rerenderOptions (S7-W2): added stills and text formats, masks, a kept track, the GIF for copy', () => {
    const options = parseKitArgs([...DEMO, ...FULL, '--autopilot', '--intent'], ROOT);
    const previous = {
      selection: options.selection,
      template: options.template ?? ('feature-drop' as const),
      mode: options.mode,
      brief: first.brief,
      intent: first.intent,
      files: ['video-16x9-en-a.mp4', 'clip-abc.gif', 'clip-abc.mp4', 'copy-x-en.txt'],
    };
    const added = rerenderOptions(
      options,
      previous,
      { gif: true, imageCardRatios: ['4:5'] },
      'carousel',
    );
    expect(added).toMatchObject({ from: 'render' });
    expect(added.selection).toMatchObject({
      carousel: false,
      gif: true,
      imageCardRatios: ['4:5'],
      videoRatios: [],
      copyPlatforms: [],
      changelog: false,
    });
    // An added changelog entry: one copy call for it alone, embedding the kit's GIF.
    const changelog = rerenderOptions(options, previous, { changelog: true }, 'copy');
    expect(changelog).toMatchObject({ from: 'copy', gifFile: 'clip-abc.gif' });
    expect(changelog.selection).toMatchObject({
      copyPlatforms: [],
      changelog: true,
      newsletter: false,
      gif: false,
    });
    const box: [number, number, number, number] = [0.1, 0.2, 0.3, 0.1];
    const masks = rerenderOptions(options, previous, { masks: { rec: [box] } }, 'masks');
    expect(masks).toMatchObject({ from: 'storyboard', keepAudio: true, masks: { rec: [box] } });
    expect(masks.selection).toMatchObject({ videoRatios: [], copyPlatforms: [], changelog: false });
    expect(rerenderOptions(options, previous, { text: {} }, 'text')).toMatchObject({
      from: 'storyboard',
      keepAudio: true,
    });
    // The masks reach only the rebuild; the videos after it render the saved storyboard.
    expect(
      rerenderOptions(options, previous, { masks: { rec: [box] } }, 'videos'),
    ).not.toHaveProperty('masks');
    expect(rerenderOptions(options, previous, { music: 'calm' }, 'videos')).not.toHaveProperty(
      'keepAudio',
    );
  });
});

describe('product URL (ingest.url)', () => {
  // P0-5.2: the line used to say "from the frames" for every kit that did not pass --brand-color.
  it('names where the brand colors came from: page CSS, page screenshot, default, frames or --brand-color', () => {
    const brandKit = (origin: BrandKit['origin']): BrandKit => ({
      id: 'brand-k',
      colors: ['#6a51ec'],
      font: { family: 'Inter', source: 'google' },
      origin,
    });
    const capture: UrlCapture = {
      status: 'ok',
      url: 'https://usefathom.test/',
      pages: [
        {
          url: 'https://usefathom.test/',
          title: 'Fathom',
          text: 'Fathom',
          screenshots: { desktop: 'd.png', mobile: 'm.png', fullPage: 'f.png' },
        },
      ],
      brand: { colors: ['#6a51ec'], font: { family: 'Inter', source: 'google' }, origin: 'url' },
      skipped: [],
    };
    const brandAnalysis: BrandAnalysis = {
      colors: ['#ff5f57'],
      theme: 'light',
      confidence: 'low',
      reasons: ['one accent covers < 1 % of the frames'],
    };
    const colors = ['#6a51ec'];
    expect(
      brandColorLines({ brandKit: brandKit('url'), brandAnalysis, capture }, colors, false),
    ).toEqual(['  Brand colors #6a51ec (from the product page CSS); product UI is light.']);
    expect(brandColorLines({ brandKit: brandKit('screenshot'), capture }, colors, false)).toEqual([
      '  Brand colors #6a51ec (from the product page screenshot, none clear in its CSS).',
    ]);
    expect(brandColorLines({ brandKit: brandKit('default'), capture }, ['#111827'], false)).toEqual(
      [
        '  Brand colors #111827 (neutral default, no clear color on the product page).',
        '  No brand color found on the product page (PRD F-1). Pass --brand-color <hex> to set it.',
      ],
    );
    // No captured page (no --url, or blocked): the frames, with their confidence and the low-confidence hint.
    expect(
      brandColorLines(
        {
          brandKit: brandKit('screenshot'),
          brandAnalysis,
          capture: {
            status: 'blocked',
            url: 'https://usefathom.test/',
            reason: 'challenge',
            title: 'Just a moment...',
          },
        },
        ['#ff5f57'],
        false,
      ),
    ).toEqual([
      '  Brand colors #ff5f57 (from the uploaded frames, low confidence); product UI is light.',
      '  Brand color confidence is low (one accent covers < 1 % of the frames). Pass --brand-color <hex> to set it.',
    ]);
    // --brand-color wins whatever the capture found, and silences the hints.
    expect(
      brandColorLines({ brandKit: brandKit('url'), brandAnalysis, capture }, colors, true),
    ).toEqual(['  Brand colors #6a51ec (from --brand-color); product UI is light.']);
  });

  it('continues without captured pages when the capture is blocked (PRD F-2)', async () => {
    const blocked = harness();
    const lines: string[] = [];
    const captured: string[] = [];
    const deps: KitDeps = {
      ...blocked.deps,
      log: (line) => lines.push(line),
      capture: (url) => {
        captured.push(url);
        return Promise.resolve({
          status: 'blocked',
          url,
          reason: 'challenge',
          title: 'Just a moment...',
        });
      },
    };
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    const argv = [
      ...DEMO,
      '--url',
      'https://acme-demo.test',
      '--copy',
      'x,linkedin',
      '--changelog',
      '--yes',
      '--out',
      dir,
    ];
    const report = await runKit(parseKitArgs(argv, ROOT), deps);
    expect(captured).toEqual(['https://acme-demo.test']);
    expect(lines).toContain(
      '  Product URL blocked (challenge); continuing without captured pages (PRD F-2).',
    );
    expect(blocked.tasks).toEqual(['analyze', 'brief', 'copy']);
    expect(report.files).toHaveLength(3);
    const ingest = JSON.parse(await readFile(join(dir, 'steps', 'ingest.upload.json'), 'utf8')) as {
      data: { assets: { id: string }[]; capture: { status: string } };
    };
    expect(ingest.data.capture.status).toBe('blocked');
    expect(ingest.data.assets.map((asset) => asset.id)).toEqual(['rec-1']);
  });

  it('refuses --url without a capture user agent', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    const argv = [...DEMO, '--url', 'https://acme-demo.test', '--copy', 'x', '--yes', '--out', dir];
    await expect(runKit(parseKitArgs(argv, ROOT), harness().deps)).rejects.toMatchObject({
      name: 'KitStop',
      exitCode: 2,
    });
  });
});

describe('text-only selection', () => {
  it('writes Traditional Chinese copy for a zh-TW kit', async () => {
    const zh = harness();
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    const argv = [
      ...DEMO,
      '--locales',
      'zh-TW',
      '--kit-id',
      'acme-export-demo-zh-tw',
      '--copy',
      'x,linkedin',
      '--changelog',
      '--yes',
      '--out',
      dir,
    ];
    const report = await runKit(parseKitArgs(argv, ROOT), zh.deps);
    expect(zh.tasks).toEqual(['analyze', 'brief', 'copy']);
    expect([...report.files].sort()).toEqual([
      'changelog-zh-TW.md',
      'copy-linkedin-zh-TW.txt',
      'copy-x-zh-TW.txt',
    ]);
    for (const name of report.files) {
      const text = await readFile(join(dir, name), 'utf8');
      expect(text).toMatch(/\p{Script=Han}/u);
      expect(findSimplifiedChinese(text)).toEqual([]);
    }
  });

  it('skips the storyboard and every renderer', async () => {
    const text = harness();
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    const report = await runKit(
      parseKitArgs([...DEMO, '--copy', 'x,linkedin', '--changelog', '--yes', '--out', dir], ROOT),
      text.deps,
    );
    expect(text.tasks).toEqual(['analyze', 'brief', 'copy']);
    expect(text.renders).toEqual([]);
    expect([...report.files].sort()).toEqual([
      'changelog-en.md',
      'copy-linkedin-en.txt',
      'copy-x-en.txt',
    ]);
    expect(await deliverables(dir)).toEqual([
      'changelog-en.md',
      'copy-linkedin-en.txt',
      'copy-x-en.txt',
    ]);
    expect(await readFile(join(dir, 'changelog-en.md'), 'utf8')).not.toContain('.gif');
    expect((await readdir(join(dir, 'steps'))).sort()).toEqual([
      'analyze.json',
      'brief.json',
      'copy.json',
      'ingest.upload.json',
    ]);
  });
});

describe('20 s preview and text edits (T16)', () => {
  /** The full demo on autopilot. Scene-text edits leave the brief, and so the copy step's replay key, as it was. */
  const video = (dir: string): string[] => [...DEMO, ...FULL, '--autopilot', '--out', dir];

  it('a preview edit adds no LLM call: the storyboard is built in code from the edited text', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    const h = harness();
    const options = parseKitArgs(video(dir), ROOT);
    let seen: number | undefined;
    const report = await runKit(options, {
      ...h.deps,
      preview: async (text) => {
        seen = h.tasks.length;
        expect(text.version).toBe(1);
        expect(text.sceneText?.templateId).toBe('changelog');
        const outcome = await editKitText(
          options,
          { scenes: { 'chapter-1': { captions: { en: 'Export menu' } } } },
          h.deps,
          'preview',
        );
        expect(outcome).toMatchObject({ changed: true, rejected: [], blockers: [] });
        return { calls: outcome.calls };
      },
    });
    // The brief phase made its 3 calls (brief, scene text, the intro subtitle's shorten, S7-W1.2) before the preview;
    // the preview edit and the storyboard step made none.
    expect(seen).toBe(4);
    expect(h.tasks).toEqual(['analyze', 'brief', 'storyboard', 'shorten', 'copy']);
    expect(report.cost.llm.byStep.brief?.calls).toBe(3);
    expect(report.cost.llm.byStep.storyboard?.calls).toBe(0);
    expect(report.cost.steps.previewing?.reused).toBe(false);
    const board = report.storyboard;
    expect(board?.scenes.find((scene) => scene.id === 'chapter-1')?.captions.en).toBe(
      'Export menu',
    );
    // Same scenes and lengths as the kit without the edit.
    expect(board?.scenes.map((scene) => [scene.id, scene.durationFrames])).toEqual(
      first.storyboard?.scenes.map((scene) => [scene.id, scene.durationFrames]),
    );
    // P1 / P4: the edit is version 2, with its edit distance, beside the generated version 1.
    expect(report.briefVersion).toBe(2);
    expect(report.editDistance).toBeGreaterThan(0);
    const { step } = await readBriefStep(dir);
    expect(step.versions.map((version) => [version.version, version.source])).toEqual([
      [1, 'generated'],
      [2, 'preview'],
    ]);
    expect(step.versions[1]?.editDistance).toBe(report.editDistance);
    expect(step.versions[0]?.editDistance).toBe(0);
  });

  it('a results-page Apply re-renders the carousel and the video from the edited text with 0 LLM calls', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    const options = parseKitArgs(video(dir), ROOT);
    const made = await runKit(options, harness().deps);
    const h = harness();
    const edits = { scenes: { 'chapter-2': { captions: { en: 'Pick CSV' } } } };
    const outcome = await editKitText(options, edits, h.deps, 'results');
    expect(outcome.changed).toBe(true);
    const stills = await runKit(rerenderOptions(options, made, { text: edits }, 'text'), h.deps);
    expect(h.tasks).toEqual([]);
    expect(h.renders.filter((name) => name !== 'bundle')).toEqual(['carousel']);
    expect(stills.storyboard?.scenes.find((scene) => scene.id === 'chapter-2')?.captions.en).toBe(
      'Pick CSV',
    );
    expect(stills.cost.steps.storyboard?.reused).toBe(false);
    // Only the reused steps carry calls (loaded from their files, T15); every step this run ran made none.
    const fresh = Object.entries(stills.cost.llm.byStep).filter(
      ([name]) => stills.cost.steps[name]?.reused !== true,
    );
    expect(fresh.map(([name]) => name).sort()).toEqual(['render', 'storyboard']);
    expect(fresh.every(([, totals]) => totals.calls === 0)).toBe(true);
    expect(stills.cost.steps.copy).toBeUndefined();
    expect(stills.cost.llm.byStep.storyboard?.calls).toBe(0);
    const videos = await runKit(
      rerenderOptions(options, { ...stills, selection: made.selection }, { text: edits }, 'videos'),
      h.deps,
    );
    expect(h.tasks).toEqual([]);
    expect(h.renders).toContain('video');
    expect(
      videos.files.some((name) => made.files.includes(name) && name.startsWith('video-')),
    ).toBe(false);
    expect((await readBriefStep(dir)).step.versions.at(-1)?.source).toBe('results');
  });
});

describe('D36: scene text still unbacked after the strict-facts retries', () => {
  /**
   * Replay, with the storyboard's first chapter title unbacked in every answer ("Exports 3x faster"), checked as the
   * gateway checks the last answer after its retries: the schema, else the request's fallback.
   */
  function unbackedClient(h: Harness): LlmClient {
    return {
      complete: async <T>(request: LlmRequest<T>): Promise<LlmResult<T>> => {
        if (request.task !== 'storyboard') {
          return h.deps.client.complete(request);
        }
        h.tasks.push(request.task);
        const path = fixturePath(
          DEFAULT_FIXTURES_DIR,
          request.task,
          request.promptVersion,
          request.role,
          request.fingerprint,
        );
        const fixture = JSON.parse(await readFile(path, 'utf8')) as {
          response: { chapters: Record<string, unknown>[] };
        };
        const response = {
          ...fixture.response,
          chapters: fixture.response.chapters.map((chapter, index) =>
            index === 0
              ? { ...chapter, title: [{ locale: 'en', text: 'Exports 3x faster' }] }
              : chapter,
          ),
        };
        const strict = request.schema.safeParse(response);
        const parsed = strict.success ? strict : request.fallback?.safeParse(response);
        if (parsed?.success !== true) {
          throw new AiError(
            'invalid_output',
            'storyboard: model output still invalid after 2 retries',
          );
        }
        return {
          data: parsed.data,
          call: {
            task: request.task,
            role: request.role,
            model: 'mock/unbacked',
            promptVersion: request.promptVersion,
            inputTokens: 0,
            outputTokens: 0,
            costUsd: 0,
            latencyMs: 0,
            attempts: 3,
            mocked: true,
          },
        };
      },
    };
  }

  it('autopilot and the CLI (no preview) fail the step, as before', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    const h = harness();
    await expect(
      runKit(parseKitArgs([...DEMO, ...FULL, '--autopilot', '--out', dir], ROOT), {
        ...h.deps,
        client: unbackedClient(h),
      }),
    ).rejects.toMatchObject({ name: 'AiError', code: 'invalid_output' });
    expect(h.renders).toEqual([]);
  });

  it('the preview path keeps the line, flagged, for the preview to pause on', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    const h = harness();
    let seen: BriefStep | undefined;
    await runKit(parseKitArgs([...DEMO, ...FULL, '--autopilot', '--out', dir], ROOT), {
      ...h.deps,
      client: unbackedClient(h),
      preview: (text) => {
        seen = text;
        return Promise.resolve({ calls: [] });
      },
    });
    const chapter = seen?.sceneText?.scenes.find((scene) => scene.id === 'chapter-1');
    expect(chapter?.captions.en).toBe('Exports 3x faster');
    expect(
      previewBlockers(briefOf(seen ?? (await readBriefStep(dir)).step), seen?.sceneText).map(
        (flag) => [flag.field, flag.text],
      ),
    ).toEqual([
      ['scenes.chapter-1.captions.en', '3x'],
      ['scenes.chapter-1.captions.en', 'faster'],
    ]);
  });
});

describe('B9: resumed steps are validated and re-checked', () => {
  it('a hand-edited unbacked number in brief.json fails --from storyboard under --autopilot', async () => {
    const h = harness();
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    await cp(join(out, 'steps'), join(dir, 'steps'), { recursive: true });
    await handEditClaim(dir, 'Export 250,000 rows in one click');
    const run = runKit(
      parseKitArgs([...DEMO, ...FULL, '--autopilot', '--out', dir, '--from', 'storyboard'], ROOT),
      h.deps,
    );
    await expect(run).rejects.toMatchObject({ name: 'KitStop', exitCode: 1 });
    await expect(run).rejects.toThrow(/250,000/);
    expect(h.tasks).toEqual([]);
    expect(h.renders).toEqual([]);
  });

  it('the same edit exits 3 under --yes, and a --from render resume re-checks the storyboard lines too', async () => {
    const h = harness();
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    await cp(join(out, 'steps'), join(dir, 'steps'), { recursive: true });
    await handEditClaim(dir, 'Export 250,000 rows in one click');
    await expect(
      runKit(
        parseKitArgs([...DEMO, ...FULL, '--yes', '--out', dir, '--from', 'storyboard'], ROOT),
        h.deps,
      ),
    ).rejects.toMatchObject({ name: 'KitStop', exitCode: 3 });

    const again = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    await cp(join(out, 'steps'), join(again, 'steps'), { recursive: true });
    const boardPath = join(again, 'steps', 'storyboard.json');
    const board = JSON.parse(await readFile(boardPath, 'utf8')) as {
      data: {
        storyboard: { scenes: { id: string; captions: Record<string, string> }[] };
        flags: unknown[];
      };
    };
    const scene = board.data.storyboard.scenes.find((candidate) => candidate.id === 'chapter-1');
    if (scene === undefined) {
      throw new Error('the demo storyboard has no chapter-1');
    }
    scene.captions.en = 'Exports 3x faster';
    board.data.flags = [];
    await writeFile(boardPath, JSON.stringify(board));
    const run = runKit(
      parseKitArgs([...DEMO, ...FULL, '--autopilot', '--out', again, '--from', 'render'], ROOT),
      h.deps,
    );
    await expect(run).rejects.toMatchObject({ name: 'KitStop', exitCode: 1 });
    await expect(run).rejects.toThrow(/storyboard\.json/);
    expect(h.renders).toEqual([]);
  });

  it('a malformed analyze.json exits 2 naming the file and the field; broken JSON too', async () => {
    const h = harness();
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    await cp(join(out, 'steps'), join(dir, 'steps'), { recursive: true });
    const analyzePath = join(dir, 'steps', 'analyze.json');
    const envelope = JSON.parse(await readFile(analyzePath, 'utf8')) as {
      data: { keyMoments: unknown };
    };
    envelope.data.keyMoments = 'three of them';
    await writeFile(analyzePath, JSON.stringify(envelope));
    const run = runKit(
      parseKitArgs([...DEMO, ...FULL, '--yes', '--out', dir, '--from', 'brief'], ROOT),
      h.deps,
    );
    await expect(run).rejects.toMatchObject({ name: 'KitStop', exitCode: 2 });
    await expect(run).rejects.toThrow(/steps\/analyze\.json.*keyMoments/);

    await writeFile(analyzePath, '{ "step": "analyze", ');
    await expect(
      runKit(
        parseKitArgs([...DEMO, ...FULL, '--yes', '--out', dir, '--from', 'brief'], ROOT),
        h.deps,
      ),
    ).rejects.toThrow(/steps\/analyze\.json is not valid JSON/);
    expect(h.tasks).toEqual([]);
  });

  it('an untouched resume keeps the saved flags as they were', async () => {
    const h = harness();
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    await cp(join(out, 'steps'), join(dir, 'steps'), { recursive: true });
    const report = await runKit(
      parseKitArgs([...DEMO, ...FULL, '--yes', '--out', dir, '--from', 'render'], ROOT),
      h.deps,
    );
    expect(report.brief.flags).toEqual(first.brief.flags);
    expect([...report.files].sort()).toEqual([...first.files].sort());
  });
});

describe('--brain agent: handoff mode (D48, ARCHITECTURE §9.3)', () => {
  it('replays the demo through answers built from the MOCK fixtures and makes the same files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    const handoff = join(dir, 'handoff');
    const h = harness();
    const args = [...DEMO, ...FULL, '--yes', '--out', dir, '--brain', 'agent'];
    let from: ReturnType<typeof parseKitArgs>['from'];
    const rounds: string[][] = [];
    let report: KitReport | undefined;
    for (let round = 0; round < 10 && report === undefined; round += 1) {
      const started = Date.now();
      const options = parseKitArgs(
        [...args, ...(from === undefined ? [] : ['--from', from])],
        ROOT,
      );
      expect(options.brain).toBe('agent');
      try {
        report = await runKit(options, {
          ...h.deps,
          client: createHandoffClient({ dir: handoff }),
          mockLlm: false,
          brain: 'agent',
        });
      } catch (error) {
        expect(error).toMatchObject({ name: 'AiError', code: 'answer_needed' });
        const pending = await pendingRequests(handoff);
        rounds.push(pending.map((path) => path.slice(handoff.length + 1)));
        // The agent's part: answer each request (here with the recorded model reply for the same fingerprint).
        for (const path of pending) {
          const request = JSON.parse(await readFile(path, 'utf8')) as HandoffRequest;
          const fixture = JSON.parse(
            await readFile(
              join(
                DEFAULT_FIXTURES_DIR,
                request.task,
                request.promptVersion,
                `${request.role}-${request.fingerprint}.json`,
              ),
              'utf8',
            ),
          ) as { response: unknown };
          await writeFile(
            join(handoff, request.answerFile),
            JSON.stringify({ fingerprint: request.fingerprint, answer: fixture.response }),
          );
        }
        from = await resumeStepAfter(join(dir, 'steps'), started, options.from);
      }
    }
    // T42: the posts need only the brief, so copy is asked with the scene text (4 rounds, T41 had 5).
    expect(rounds).toEqual([
      ['analyze-1.request.json'],
      ['brief-1.request.json'],
      ['copy-1.request.json', 'storyboard-1.request.json'],
      ['shorten-1.request.json'],
    ]);
    expect([...(report?.files ?? [])].sort()).toEqual([...first.files].sort());
    expect((await deliverables(dir)).filter((name) => name !== 'handoff')).toEqual(
      await deliverables(out),
    );
    const cost = JSON.parse(await readFile(join(dir, 'cost.json'), 'utf8')) as typeof first.cost;
    expect(cost.brain).toBe('agent');
    expect(cost.usd.total).toBe(0);
    expect(cost.llm.bySource).toEqual({ agent: 5 });
  });
});

describe('B12: a changelog kit sends back a brief whose proof is the first key moment', () => {
  /** Runs the demo up to the brief and checks its answer schema with the recorded brief, proof moved to moment 0. */
  async function briefVerdict(args: string[]) {
    const h = harness();
    let verdict: { first: boolean; recorded: boolean; message?: string } | undefined;
    const client: LlmClient = {
      complete: async <T>(request: LlmRequest<T>): Promise<LlmResult<T>> => {
        if (request.task !== 'brief') {
          return h.deps.client.complete(request);
        }
        const path = fixturePath(
          DEFAULT_FIXTURES_DIR,
          request.task,
          request.promptVersion,
          request.role,
          request.fingerprint,
        );
        const fixture = JSON.parse(await readFile(path, 'utf8')) as {
          response: Record<string, unknown>;
        };
        const first = request.schema.safeParse({ ...fixture.response, proofMomentIndex: 0 });
        verdict = {
          first: first.success,
          recorded: request.schema.safeParse(fixture.response).success,
          ...(first.error === undefined ? {} : { message: first.error.issues[0]?.message }),
        };
        throw new AiError('invalid_output', 'stop after the brief');
      },
    };
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-b12-'));
    try {
      await runKit(parseKitArgs([...DEMO, ...args, '--yes', '--out', dir], ROOT), {
        ...h.deps,
        client,
      }).catch(() => undefined);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    return verdict;
  }

  it('16:9 (changelog): proof 0 is invalid with the rule; the recorded brief passes', async () => {
    const verdict = await briefVerdict(['--video', '16:9', '--copy', 'x,linkedin']);
    expect(verdict).toMatchObject({ first: false, recorded: true });
    expect(verdict?.message).toMatch(/changelog template.*ends on the proof moment/);
  });

  it('9:16 only (feature-drop): the same brief passes', async () => {
    expect(await briefVerdict(['--video', '9:16', '--copy', 'x,linkedin'])).toEqual({
      first: true,
      recorded: true,
    });
  });
});

describe("T27: the notes' numbers are facts", () => {
  /** The demo arguments without --fact: the notes alone. */
  const notesOnly = DEMO.filter((arg, index) => arg !== '--fact' && DEMO[index - 1] !== '--fact');

  it("resolveIntent: the notes' numbered and comparative sentences join --fact and the router's facts, once each", () => {
    const notes = 'Export up to 100,000 rows.\nSearch is faster now.\nNo numbers here.';
    const withFact = parseKitArgs([...notesOnly, '--fact', 'Export up to 100,000 rows.'], ROOT);
    expect(resolveIntent(withFact, undefined, notes).facts).toEqual([
      'Export up to 100,000 rows.',
      'Search is faster now.',
    ]);
    expect(resolveIntent(parseKitArgs(notesOnly, ROOT), undefined, notes).facts).toEqual([
      'Export up to 100,000 rows.',
      'Search is faster now.',
    ]);
    const routed = resolveIntent(
      parseKitArgs([...notesOnly, '--intent'], ROOT),
      {
        kind: 'create',
        locale: 'en',
        userProvidedFacts: ['Search is faster now.'],
        confidence: 1,
        routerLatencyMs: 1,
      },
      notes,
    );
    expect(routed.facts).toEqual(['Search is faster now.', 'Export up to 100,000 rows.']);
    expect(resolveIntent(parseKitArgs(notesOnly, ROOT), undefined, 'No numbers.').facts).toEqual(
      [],
    );
  });

  it('resolveIntent, B13: zh-TW notes with numbers against Han characters are facts', () => {
    const notes = '新版匯出提升50%。\n速度快3倍。\n介面更新。';
    expect(resolveIntent(parseKitArgs(notesOnly, ROOT), undefined, notes).facts).toEqual([
      '新版匯出提升50%。',
      '速度快3倍。',
    ]);
  });

  it('the demo kit without --fact: "up to 100,000 rows" in the notes is a fact, the same brief question as with --fact', async () => {
    const h = harness();
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-'));
    const report = await runKit(
      parseKitArgs(
        [...notesOnly, '--copy', 'x,linkedin', '--changelog', '--yes', '--out', dir],
        ROOT,
      ),
      h.deps,
    );
    // Replayed from the fixtures the kit with --fact recorded: the brief's key (its facts) did not change.
    expect(h.tasks).toEqual(['analyze', 'brief', 'copy']);
    expect(report.brief.userProvidedFacts).toEqual([
      'Exports handle up to 100,000 rows per report.',
    ]);
    expect(report.flags.filter((flag) => flag.reason === 'unverified_number')).toEqual([]);
  });
});
