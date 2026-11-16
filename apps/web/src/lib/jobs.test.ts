import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { createReplayClient, DEFAULT_FIXTURES_DIR, fixturePath, intent } from '@shipreel/ai';
import type { LlmClient, LlmRequest } from '@shipreel/ai';
import type { RenderKitDeps } from '@shipreel/compositions';
import { DEFAULT_RENDER_DEPS, planCarousel } from '@shipreel/compositions';
import { musicTracks } from '@shipreel/audio';
import { briefs, kits, outputVersions } from '@shipreel/db';
import { DEFAULT_TOOLS } from '@shipreel/media';
import type { Brief, Intent, LlmCall, OutputSelection } from '@shipreel/schema';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { TurnInputs } from './form';
import {
  chipsFromForm,
  competitorsIn,
  kitIdFor,
  kitOptionsFromTurn,
  researchOptionsFromTurn,
  turnInputs,
} from './form';
import type { KitCost, ResearchOptions } from '@shipreel/cli';

import type { JobDeps, JobSnapshot, JobStore } from './jobs';
import {
  applyEdits,
  getJob,
  jobFilePath,
  editPreview,
  flushed,
  freshUsd,
  INTERRUPTED,
  jobLogoPath,
  kitFramePath,
  kitFrames,
  kitNotesSource,
  mergeFiles,
  phasesFor,
  renderNow,
  startJob,
  versionDownloads,
} from './jobs';
import type { ResearchStore } from './research';
import { getResearch, startResearch } from './research';
import type { TurnDeps } from './turns';
import { kitEditsFromIntent, routeTurn } from './turns';
import { closeStores, restarted, testStore } from './test-store';
import type { UploadRecord } from './uploads';
import { saveUpload } from './uploads';

// The thread's server side against the real `runKit` with replayed LLM calls (MOCK_LLM fixtures recorded by the
// CLI), real ffmpeg ingest and GIF, and fake Remotion renderers. No network. UX3: a create turn runs straight to
// `done`; follow-up edits re-run only what they need and reuse the kit folder.

const ROOT = resolve(import.meta.dirname, '../../../..');
const FIXTURE = join(ROOT, 'fixtures', 'media', 'acme-export-demo.webm');
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

afterEach(async () => {
  await closeStores();
});

/** The fixture's update text, verbatim: the replay fixtures are keyed on it. */
let updateText: string;

beforeAll(async () => {
  updateText = (
    await readFile(join(ROOT, 'fixtures', 'media', 'acme-export-demo.md'), 'utf8')
  ).trim();
});

function fakeRender(renders: string[]): RenderKitDeps {
  const touch = async (path: string): Promise<void> => {
    await writeFile(path, PNG);
  };
  return {
    ...DEFAULT_RENDER_DEPS,
    bundle: () => Promise.resolve('bundle://fake'),
    serve: () =>
      Promise.resolve({
        origin: 'http://127.0.0.1:1',
        urlFor: (path: string) => `http://127.0.0.1:1/${encodeURIComponent(path)}`,
        close: () => Promise.resolve(),
      }),
    renderVideo: async ({ output }) => {
      await new Promise((done) => setTimeout(done, 200));
      renders.push(`video:${/video-(\w+)-/.exec(output)?.[1] ?? '?'}`);
      await touch(output);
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
        await touch(page);
        pages.push(page);
      }
      return { pages, seconds: 1 };
    },
    renderImageCard: async ({ output }) => {
      await touch(output);
      return { path: output, seconds: 1 };
    },
    renderWatermark: async ({ output }) => {
      await touch(output);
      return { path: output, seconds: 1 };
    },
    renderPreviewStills: async ({ outDir }) => {
      renders.push('preview');
      const stills = ['hook', 'showcase-1', 'claim', 'cta'].map((sceneId, index) => ({
        sceneId,
        frame: index * 60,
        path: join(outDir, `preview-${String(index + 1)}-${sceneId}.png`),
      }));
      for (const still of stills) {
        await touch(still.path);
      }
      return { stills, seconds: 1 };
    },
    extractStill: async (_video, _atMs, output) => {
      renders.push('cover');
      await touch(output);
      return output;
    },
    mixAudio: async (mix) => {
      renders.push(mix.music === undefined ? 'mix:silent' : 'mix:music');
      await touch(mix.output);
      return { path: mix.output };
    },
  };
}

/**
 * Replay client. The "Write the X post" follow-up asks for one platform, which no fixture has: for that request
 * the recorded answer (both platforms) is read from the fixture keyed on both and cut down to the one asked for.
 */
function deps(renders: string[], tasks: string[]): JobDeps {
  const replay = createReplayClient({ fixturesDir: DEFAULT_FIXTURES_DIR });
  const client: LlmClient = {
    complete: async <T>(request: LlmRequest<T>) => {
      tasks.push(request.task);
      const fingerprint = request.fingerprint as { platforms?: string[] };
      if (request.task !== 'copy' || fingerprint.platforms?.length !== 1) {
        return replay.complete(request);
      }
      const path = fixturePath(
        DEFAULT_FIXTURES_DIR,
        request.task,
        request.promptVersion,
        request.role,
        {
          ...fingerprint,
          platforms: ['x', 'linkedin'],
        },
      );
      const fixture = JSON.parse(await readFile(path, 'utf8')) as {
        response: { social: { platform: string }[] };
      };
      const data = request.schema.parse({
        ...fixture.response,
        social: fixture.response.social.filter((post) =>
          fingerprint.platforms?.includes(post.platform),
        ),
      });
      const call: LlmCall = {
        task: request.task,
        role: request.role,
        model: 'mock/derived',
        promptVersion: request.promptVersion,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        latencyMs: 0,
        attempts: 1,
        mocked: true,
      };
      return { data, call };
    },
  };
  return { client, mockLlm: true, render: fakeRender(renders), tools: DEFAULT_TOOLS };
}

async function demoUploads(outRoot: string): Promise<Map<string, UploadRecord>> {
  const store = new Map<string, UploadRecord>();
  const bytes = await readFile(FIXTURE);
  await saveUpload(
    new File([new Uint8Array(bytes)], 'acme-export-demo.webm', { type: 'video/webm' }),
    'recording',
    outRoot,
    store,
  );
  return store;
}

/** The demo kit as the composer posts it: the text, the recording chip and the default chips. */
function demoForm(
  uploads: Map<string, UploadRecord>,
  overrides: Record<string, string> = {},
): FormData {
  const form = new FormData();
  form.set('action', 'create');
  form.set('text', updateText);
  for (const id of uploads.keys()) {
    form.append('uploadIds', id);
  }
  form.append('video', '16:9');
  form.set('carousel', 'on');
  form.set('music', 'upbeat');
  form.set('language', 'auto');
  for (const [key, value] of Object.entries(overrides)) {
    form.set(key, value);
  }
  return form;
}

const createIntent = (facts: string[] = []): Intent => ({
  kind: 'create',
  locale: 'en',
  userProvidedFacts: facts,
  confidence: 0.9,
  routerLatencyMs: 12,
});

async function waitFor(
  id: string,
  store: JobStore,
  until: (job: JobSnapshot) => boolean,
): Promise<JobSnapshot> {
  for (let i = 0; i < 2400; i += 1) {
    const job = await getJob(id, store);
    if (job !== undefined && until(job)) {
      return job;
    }
    if (job?.state === 'failed' || job?.edit?.state === 'failed') {
      throw new Error(job.error ?? job.edit?.error);
    }
    await new Promise((done) => setTimeout(done, 50));
  }
  const last = await getJob(id, store);
  throw new Error(
    [
      `job never reached the expected state (state ${last?.state ?? '?'}, edit ${last?.edit?.state ?? '-'}, step ${last?.step ?? '-'}):`,
      ...(last?.log ?? []),
    ].join(' | '),
  );
}

describe('turn form → kit options', () => {
  it('reads the chips and the uploads by id', async () => {
    const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-web-'));
    const uploads = await demoUploads(outRoot);
    const inputs = turnInputs(demoForm(uploads, { productUrl: 'acme-demo.test' }), uploads);
    expect(inputs.text).toBe(updateText);
    expect(inputs.productUrl).toBe('acme-demo.test');
    expect(inputs.uploads.map((upload) => upload.kind)).toEqual(['recording']);
    expect(inputs.chips).toEqual({ videoRatios: ['16:9'], carousel: true, music: 'upbeat' });
    const form = new FormData();
    form.append('video', '9:16,4:5');
    form.set('music', 'none');
    expect(chipsFromForm(form)).toEqual({
      videoRatios: ['9:16', '4:5'],
      carousel: false,
      music: 'none',
    });
    form.set('music', 'loud');
    expect(() => chipsFromForm(form)).toThrow(/Upbeat, Calm or None/);
    const bad = new FormData();
    bad.append('video', '1:1');
    expect(() => chipsFromForm(bad)).toThrow(/16:9, 9:16 or 4:5/);
    const gone = new FormData();
    gone.append('uploadIds', 'recording-nope');
    expect(() => turnInputs(gone, uploads)).toThrow(/Attach it again/);
  });

  it('writes the kit folder and builds autopilot options from the chips, the router and the uploads', async () => {
    const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-web-'));
    const uploads = await demoUploads(outRoot);
    const now = new Date('2026-10-18T12:00:00Z');
    const inputs = turnInputs(
      demoForm(uploads, { productUrl: 'https://acme-demo.test', referenceUrl: 'posthog.com' }),
      uploads,
    );
    const options = await kitOptionsFromTurn(
      inputs,
      createIntent(['Exports handle up to 100,000 rows per report.']),
      outRoot,
      now,
    );
    expect(options.kitId).toBe(await kitIdFor(updateText, now));
    expect(options.kitId).toMatch(/^20261018-120000-[a-z0-9-]+$/);
    expect(options.uploads.map((upload) => upload.kind)).toEqual(['recording']);
    expect((await readFile(options.updateFile, 'utf8')).trim()).toBe(updateText);
    expect(options).toMatchObject({
      autopilot: true,
      selection: {
        videoRatios: ['16:9'],
        carousel: true,
        gif: false,
        copyPlatforms: ['x', 'linkedin'],
        changelog: false,
        locales: ['en'],
      },
      musicMood: 'upbeat',
      productUrl: 'https://acme-demo.test',
      referenceUrl: 'https://posthog.com',
      facts: ['Exports handle up to 100,000 rows per report.'],
    });
    // The router already ran: the run loads steps/intent.json instead of calling it again.
    expect(options.intent).toEqual({ locales: true });
    expect(options.from).toBe('ingest.upload');
    expect(options.outDir).toBe(join(outRoot, options.kitId));
    const saved = JSON.parse(
      await readFile(join(options.outDir, 'steps', 'intent.json'), 'utf8'),
    ) as { step: string; data: Intent };
    expect(saved.step).toBe('intent');
    expect(saved.data.routerLatencyMs).toBe(12);
  });

  it('normalizes CRLF, follows the chips for a text-only kit and detects zh-TW', async () => {
    const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-web-'));
    const form = new FormData();
    form.set('text', '報表現在可以一鍵匯出 CSV。\r\n第二行。\r\n');
    form.set('music', 'none');
    const inputs = turnInputs(form);
    const options = await kitOptionsFromTurn(inputs, undefined, outRoot);
    expect(await readFile(options.updateFile, 'utf8')).toBe(
      '報表現在可以一鍵匯出 CSV。\n第二行。\n',
    );
    expect(options.selection).toMatchObject({
      videoRatios: [],
      carousel: false,
      locales: ['zh-TW'],
    });
    expect(options.musicMood).toBe('none');
    expect(options.uploads).toEqual([]);
    expect(options.transitions).toBeUndefined();
    // The thread's transition level rides along to later create turns (Q2).
    form.set('transitions', 'fewer');
    expect((await kitOptionsFromTurn(turnInputs(form), undefined, outRoot)).transitions).toBe(
      'fewer',
    );
  });

  it('a zh-TW text makes a zh-TW kit; English with one Chinese word stays English (UX3.1)', async () => {
    const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-web-'));
    const zh =
      '# 新功能：用自然語言查詢最新的醫療臨床文獻\n\n有任何醫療上的問題，可以用自然語言查詢問，Vela 會自動檢索FDA, dailyMed 的資料，\n並做出回覆，除了回覆還有可驗證的資料來源。';
    const routed = await intent(
      { text: zh, hasPreviousKit: false, hasVisuals: true },
      { client: createReplayClient({ fixturesDir: DEFAULT_FIXTURES_DIR }) },
    );
    expect(routed.data.locale).toBe('zh-TW');
    const form = new FormData();
    form.set('text', zh);
    form.set('music', 'calm');
    const options = await kitOptionsFromTurn(turnInputs(form), routed.data, outRoot);
    expect(options.selection.locales).toEqual(['zh-TW']);
    const mixed = new FormData();
    mixed.set('text', 'Add 中文 captions to every export.');
    expect(
      (await kitOptionsFromTurn(turnInputs(mixed), undefined, outRoot)).selection.locales,
    ).toEqual(['en']);
  });

  it('refuses an empty turn in plain words', async () => {
    const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-web-'));
    await expect(
      kitOptionsFromTurn(turnInputs(new FormData()), undefined, outRoot),
    ).rejects.toThrow(/Write what you shipped/);
  });

  it('builds research options from the thread and finds competitors in the text', async () => {
    const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-web-'));
    const inputs: Pick<TurnInputs, 'text' | 'productUrl' | 'referenceUrl' | 'language'> = {
      text: 'Not sure what to lead with. Competitors are elicit.com and https://scite.ai/pricing.',
      productUrl: 'https://vela.an-tho.com',
      referenceUrl: 'ref.example',
      language: 'auto',
    };
    const competitors = competitorsIn(inputs.text, inputs.productUrl);
    expect(competitors).toEqual(['https://elicit.com', 'https://scite.ai']);
    expect(
      competitorsIn('see docs.vela.an-tho.com and vela.an-tho.com', 'vela.an-tho.com'),
    ).toEqual([]);
    const options = await researchOptionsFromTurn(
      inputs,
      competitors,
      outRoot,
      new Date('2026-10-18T12:00:00Z'),
    );
    expect(options).toMatchObject({
      productUrl: 'https://vela.an-tho.com',
      competitorUrls: ['https://elicit.com', 'https://scite.ai'],
      referenceUrl: 'https://ref.example',
      locale: 'en',
    });
    expect(options.kitId).toBe('20261018-120000-research-vela-an-tho-com');
    expect((await readFile(options.notesFile ?? '', 'utf8')).startsWith('Not sure')).toBe(true);
    // Without a website and with nothing else to read, it says what is missing.
    await expect(
      researchOptionsFromTurn({ ...inputs, productUrl: '', text: '' }, [], outRoot),
    ).rejects.toThrow(/attach a recording first, or add your website/);
    // Without a website, the notes alone: no capture, no competitors.
    const notesOnly = await researchOptionsFromTurn(
      { ...inputs, productUrl: '' },
      competitors,
      outRoot,
      new Date('2026-10-18T12:00:00Z'),
    );
    expect(notesOnly.productUrl).toBeUndefined();
    expect(notesOnly.competitorUrls).toEqual([]);
    expect(notesOnly.kitId).toBe('20261018-120000-research-notes');
  });
});

describe('phases and files of an edit', () => {
  const selection: OutputSelection = {
    videoRatios: ['16:9'],
    carousel: true,
    imageCardRatios: [],
    gif: false,
    copyPlatforms: ['x', 'linkedin'],
    changelog: false,
    newsletter: false,
    locales: ['en'],
  };

  it('runs only what the edit needs', () => {
    expect(phasesFor({ music: 'calm' }, selection)).toEqual(['videos']);
    expect(phasesFor({ music: 'calm' }, { ...selection, videoRatios: [] })).toEqual([]);
    expect(phasesFor({ videoRatios: ['9:16'] }, selection)).toEqual(['videos']);
    // A carousel add renders from the saved storyboard: no storyboard or copy re-run (UX3.1).
    expect(phasesFor({ carousel: true }, selection)).toEqual(['carousel']);
    expect(phasesFor({ copyPlatforms: ['x'] }, selection)).toEqual(['copy']);
    // The transition level is render-only: the videos, nothing else (Q2).
    expect(phasesFor({ transitions: 'varied' }, selection)).toEqual(['videos']);
    expect(phasesFor({ transitions: 'fewer' }, selection)).toEqual(['videos']);
    expect(phasesFor({ transitions: 'varied' }, { ...selection, videoRatios: [] })).toEqual([]);
    expect(phasesFor({ mode: 'creative' }, selection)).toEqual(['stills', 'videos']);
    // T16: results-page text rebuilds the storyboard in code (stills, then videos); a hook switch is copy only.
    expect(phasesFor({ text: { claim: 'New claim' } }, selection)).toEqual(['text', 'videos']);
    expect(phasesFor({ text: {} }, { ...selection, videoRatios: [] })).toEqual(['text']);
    expect(phasesFor({ hooks: { x: 1 } }, selection)).toEqual(['copy']);
    expect(phasesFor({}, selection)).toEqual([]);
  });

  it('replaces files of the same kind and keeps the rest', () => {
    const current = [
      'video-16x9-en-a.mp4',
      'cover-16x9-en-a.png',
      'carousel-en-01.png',
      'copy-x-en.txt',
    ];
    expect(mergeFiles(current, ['video-16x9-en-b.mp4', 'cover-16x9-en-b.png'], 'videos')).toEqual([
      'carousel-en-01.png',
      'copy-x-en.txt',
      'video-16x9-en-b.mp4',
      'cover-16x9-en-b.png',
    ]);
    expect(mergeFiles(current, ['video-9x16-en-a.mp4'], 'videos')).toEqual([
      ...current,
      'video-9x16-en-a.mp4',
    ]);
    expect(mergeFiles(current, ['copy-x-en.txt'], 'copy')).toEqual([
      'video-16x9-en-a.mp4',
      'cover-16x9-en-a.png',
      'carousel-en-01.png',
      'copy-x-en.txt',
    ]);
    expect(mergeFiles(current, ['carousel-en-02.png', 'carousel-en.pdf'], 'carousel')).toEqual([
      'video-16x9-en-a.mp4',
      'cover-16x9-en-a.png',
      'copy-x-en.txt',
      'carousel-en-02.png',
      'carousel-en.pdf',
    ]);
    // A text edit replaces the stills and keeps the posts it does not re-write (T16).
    expect(mergeFiles(current, ['carousel-en-01.png', 'carousel-en.pdf'], 'text')).toEqual([
      'video-16x9-en-a.mp4',
      'cover-16x9-en-a.png',
      'copy-x-en.txt',
      'carousel-en-01.png',
      'carousel-en.pdf',
    ]);
    expect(mergeFiles(current, ['carousel-en-01.png', 'carousel-en.pdf'], 'stills')).toEqual([
      'video-16x9-en-a.mp4',
      'cover-16x9-en-a.png',
      'carousel-en-01.png',
      'carousel-en.pdf',
    ]);
  });

  it("turns the router's edits into kit edits", () => {
    const base = createIntent();
    expect(kitEditsFromIntent({ ...base, kind: 'edit' })).toEqual({});
    expect(
      kitEditsFromIntent({
        ...base,
        kind: 'edit',
        edits: { music: 'calm', addRatios: ['9:16'], copyPlatforms: [] },
      }),
    ).toEqual({ music: 'calm', videoRatios: ['9:16'] });
    expect(kitEditsFromIntent({ ...base, kind: 'edit', edits: { transitions: 'fewer' } })).toEqual({
      transitions: 'fewer',
    });
  });
});

describe('kit job (MOCK_LLM, autopilot)', () => {
  it("runs to done, then applies follow-ups that reuse the saved steps and keep each turn's files", async () => {
    const store = await testStore();
    const renders: string[] = [];
    const tasks: string[] = [];
    const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-web-'));
    const uploads = await demoUploads(outRoot);
    const inputs = turnInputs(demoForm(uploads), uploads);
    const options = await kitOptionsFromTurn(
      inputs,
      createIntent(['Exports handle up to 100,000 rows per report.']),
      outRoot,
    );
    const first = await startJob(options, deps(renders, tasks), store);
    expect(first.state).toBe('running');

    const done = await waitFor(first.id, store, (job) => job.state === 'done');
    expect(tasks).toEqual(['analyze', 'brief', 'storyboard', 'shorten', 'copy']);
    expect(done.cost?.steps.intent).toEqual({ seconds: 0, reused: true });
    expect(done.intent?.routerLatencyMs).toBe(12);
    expect(renders).toEqual(expect.arrayContaining(['carousel', 'video:16x9', 'mix:music']));
    expect(renders).not.toContain('preview');
    expect(done.brief?.claim).toBeTruthy();
    expect(done.brief?.cta.url).toBeUndefined();
    expect(done.storyboard?.scenes.map((scene) => scene.kind)).toContain('showcase');
    expect(done.selection).toMatchObject({ videoRatios: ['16:9'], carousel: true, gif: false });
    expect(done.music?.mood).toBe('upbeat');
    expect(done.music?.trackId).toBeDefined();
    expect(done.music?.trackTitle).toBeTruthy();
    expect(done.brand?.logo).toBe('none');
    expect(done.inputs).toEqual({ uploads: ['1-acme-export-demo.webm'], language: 'en' });
    const video = done.files.find((file) => /^video-16x9-en-\w+\.mp4$/.test(file.name));
    const cover = done.files.find((file) => /^cover-16x9-en-\w+\.png$/.test(file.name));
    expect(video).toBeDefined();
    expect(cover).toBeDefined();
    expect(done.created?.files).toEqual(done.files);
    expect(done.created?.pipelineSeconds).toBe(done.cost?.pipelineSeconds);
    expect(done.files.some((file) => /^carousel-.*\.pdf$/.test(file.name))).toBe(true);
    expect(done.files.some((file) => file.name === 'copy-x-en.txt')).toBe(true);
    // analyze, brief, storyboard, the intro subtitle's shorten (guardrail 3, S7-W1.2), copy.
    expect(done.cost?.llm.calls).toBe(5);
    expect(done.spentUsd).toBe(0);
    expect(done.edits).toEqual([]);
    expect(await jobFilePath(first.id, 'copy-x-en.txt', store)).toBe(
      join(options.outDir, 'copy-x-en.txt'),
    );
    expect(await jobFilePath(first.id, '../copy-x-en.txt', store)).toBeUndefined();
    expect(await jobLogoPath(first.id, store)).toBeUndefined();

    // "Calmer music": one step calmer than the current track, never the same one; the videos phase only, with
    // analyze, brief and storyboard reused, and the cover and carousel kept as they are (UX3.1).
    const rank = new Map(musicTracks().map((track) => [track.id, track.energyRank]));
    expect((await applyEdits('nope', { music: 'calm' }, store)).ok).toBe(false);
    renders.length = 0;
    tasks.length = 0;
    const outcome = await applyEdits(first.id, { music: 'calm' }, store);
    expect(outcome).toMatchObject({ ok: true, editId: 'edit-1' });
    const picked = outcome.ok ? outcome.music : undefined;
    expect(picked?.trackId).toBeDefined();
    expect(picked?.trackId).not.toBe(done.music?.trackId);
    expect(rank.get(picked?.trackId ?? '')).toBeLessThan(rank.get(done.music?.trackId ?? '') ?? 0);
    expect((await applyEdits(first.id, { music: 'calm' }, store)).ok).toBe(false);
    const calm = await waitFor(first.id, store, (job) => job.edit?.state === 'done');
    expect(tasks).toEqual([]);
    expect(renders).toEqual(['video:16x9', 'mix:music']);
    expect(calm.edit?.phases).toEqual(['videos']);
    expect(calm.edit?.reusedSteps).toEqual(['ingest.upload', 'analyze', 'brief', 'storyboard']);
    expect(calm.music?.trackId).toBe(picked?.trackId);
    expect(calm.edit?.music?.trackTitle).toBe(calm.music?.trackTitle);
    expect(calm.files.filter((file) => file.name.startsWith('video-'))).toHaveLength(1);
    expect(calm.files.some((file) => file.name === video?.name)).toBe(false);
    // The stills keep their files and names; the edit's own files are the new video and the reused cover.
    expect(calm.files.some((file) => file.name === cover?.name)).toBe(true);
    expect(renders).not.toContain('cover');
    expect(calm.edit?.files).toEqual(
      expect.arrayContaining([expect.stringMatching(/^video-16x9-en-/), cover?.name]),
    );
    // The create turn still shows (and serves) the video it made.
    expect(calm.created?.files.some((file) => file.name === video?.name)).toBe(true);
    expect(await jobFilePath(first.id, video?.name ?? '', store)).toBe(
      join(options.outDir, video?.name ?? ''),
    );

    // "Also make 9:16": that ratio only, with the same track; the 16:9 video stays.
    renders.length = 0;
    expect((await applyEdits(first.id, { videoRatios: ['9:16'] }, store)).ok).toBe(true);
    const tall = await waitFor(
      first.id,
      store,
      (job) => job.edit?.state === 'done' && job.edit.edit.videoRatios !== undefined,
    );
    expect([...renders].sort()).toEqual(['cover', 'mix:music', 'video:9x16']);
    expect(tall.music?.trackId).toBe(calm.music?.trackId);
    expect(tall.selection?.videoRatios).toEqual(['16:9', '9:16']);
    expect(
      tall.files
        .filter((file) => file.name.startsWith('video-'))
        .map((file) => file.name.slice(0, 11)),
    ).toEqual(['video-16x9-', 'video-9x16-']);
    expect(tall.edits.map((edit) => edit.id)).toEqual(['edit-1', 'edit-2']);
    expect(tall.edits[0]?.files).toEqual(calm.edit?.files);

    // Calmer again and again: every step is a new, calmer track until the calmest, which answers at once.
    let current = tall.music?.trackId;
    let calmest = false;
    for (let i = 0; i < rank.size; i += 1) {
      renders.length = 0;
      const step = await applyEdits(first.id, { music: 'calm' }, store);
      if (!step.ok) {
        throw new Error(step.error);
      }
      if (step.music?.unchanged === 'calmest') {
        const edge = await getJob(first.id, store);
        expect(edge?.edit).toMatchObject({ state: 'done', phases: [], files: [] });
        expect(edge?.edit?.music).toMatchObject({ unchanged: 'calmest', trackId: current });
        expect(renders).toEqual([]);
        calmest = true;
        break;
      }
      expect(step.music?.trackId).not.toBe(current);
      expect(rank.get(step.music?.trackId ?? '')).toBeLessThan(rank.get(current ?? '') ?? 0);
      const after = await waitFor(
        first.id,
        store,
        (job) => job.edit?.id === step.editId && job.edit.state === 'done',
      );
      current = after.music?.trackId;
      expect(current).toBe(step.music?.trackId);
    }
    expect(calmest).toBe(true);

    // "More varied transitions": the videos only, nothing re-analysed; the covers stay; "Fewer transitions" renders
    // the videos once more; "Default transitions" brings back the first files without rendering (Q2).
    const standardVideos = (await getJob(first.id, store))?.files
      .map((file) => file.name)
      .filter((name) => name.startsWith('video-'));
    renders.length = 0;
    tasks.length = 0;
    const boldEdit = await applyEdits(first.id, { transitions: 'varied' }, store);
    expect(boldEdit.ok).toBe(true);
    const bold = await waitFor(
      first.id,
      store,
      (job) => job.edit?.state === 'done' && job.edit.edit.transitions === 'varied',
    );
    expect(tasks).toEqual([]);
    expect([...renders].sort()).toEqual(['mix:music', 'mix:music', 'video:16x9', 'video:9x16']);
    expect(bold.transitions).toBe('varied');
    expect(bold.storyboard?.transitions).toBe('varied');
    expect(bold.edit?.phases).toEqual(['videos']);
    expect(bold.edit?.reusedSteps).toEqual(['ingest.upload', 'analyze', 'brief', 'storyboard']);
    expect(bold.files.some((file) => file.name === cover?.name)).toBe(true);
    const boldVideos = bold.files
      .map((file) => file.name)
      .filter((name) => name.startsWith('video-'));
    expect(boldVideos.some((name) => standardVideos?.includes(name))).toBe(false);
    expect(bold.videoSeconds).toBeGreaterThan(0);
    renders.length = 0;
    expect((await applyEdits(first.id, { transitions: 'fewer' }, store)).ok).toBe(true);
    const fewer = await waitFor(
      first.id,
      store,
      (job) => job.edit?.state === 'done' && job.edit.edit.transitions === 'fewer',
    );
    expect(fewer.transitions).toBe('fewer');
    expect([...renders].sort()).toEqual(['mix:music', 'mix:music', 'video:16x9', 'video:9x16']);
    expect(fewer.files.some((file) => file.name === cover?.name)).toBe(true);
    const fewerVideos = fewer.files
      .map((file) => file.name)
      .filter((name) => name.startsWith('video-'));
    expect(
      fewerVideos.some((name) => [...(standardVideos ?? []), ...boldVideos].includes(name)),
    ).toBe(false);
    renders.length = 0;
    expect((await applyEdits(first.id, { transitions: 'default' }, store)).ok).toBe(true);
    const back = await waitFor(
      first.id,
      store,
      (job) => job.edit?.state === 'done' && job.edit.edit.transitions === 'default',
    );
    expect(back.transitions).toBe('default');
    expect(renders).toEqual([]);
    expect(back.files.map((file) => file.name).filter((name) => name.startsWith('video-'))).toEqual(
      standardVideos,
    );

    // "Write the X post": copy only.
    renders.length = 0;
    tasks.length = 0;
    expect((await applyEdits(first.id, { copyPlatforms: ['x'] }, store)).ok).toBe(true);
    const post = await waitFor(
      first.id,
      store,
      (job) => job.edit?.state === 'done' && job.edit.edit.copyPlatforms !== undefined,
    );
    expect(tasks).toEqual(['copy']);
    expect(renders).toEqual([]);
    // Copy alone is a text-only run: no storyboard step, the brief and analysis reused.
    expect(post.edit?.reusedSteps).toEqual(['ingest.upload', 'analyze', 'brief']);
    expect(post.files.filter((file) => file.name.startsWith('video-'))).toHaveLength(2);
    expect(await applyEdits(first.id, {}, store)).toEqual({
      ok: false,
      error: 'Nothing to change.',
    });
    expect(await getJob('nope', store)).toBeUndefined();
  });
});

describe('spend per run', () => {
  it('counts only the calls a run made, not the saved steps it loaded (UX3.1 real run)', () => {
    const cost = {
      steps: {
        'ingest.upload': { seconds: 0, reused: true },
        analyze: { seconds: 0, reused: true },
        brief: { seconds: 0, reused: true },
        storyboard: { seconds: 0, reused: true },
        render: { seconds: 60, reused: false },
        copy: { seconds: 4, reused: false },
      },
      llm: {
        byStep: {
          analyze: { calls: 1, inputTokens: 1, outputTokens: 1, usd: 0.011 },
          brief: { calls: 1, inputTokens: 1, outputTokens: 1, usd: 0.012 },
          storyboard: { calls: 1, inputTokens: 1, outputTokens: 1, usd: 0.01 },
          render: { calls: 0, inputTokens: 0, outputTokens: 0, usd: 0 },
          copy: { calls: 1, inputTokens: 1, outputTokens: 1, usd: 0.006 },
        },
      },
      usd: { llm: 0.039, render: 0, total: 0.039 },
    } as unknown as KitCost;
    expect(freshUsd(cost)).toBe(0.006);
  });
});

describe('Find angles without a website (MOCK_LLM, UX3.1)', () => {
  it("reads the last kit's notes and frames and returns three cards labelled as notes-based", async () => {
    const store = await testStore();
    const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-web-'));
    const uploads = await demoUploads(outRoot);
    const options = await kitOptionsFromTurn(
      turnInputs(demoForm(uploads), uploads),
      createIntent(['Exports handle up to 100,000 rows per report.']),
      outRoot,
    );
    const kit = await startJob(options, deps([], []), store);
    await waitFor(kit.id, store, (job) => job.state === 'done');
    const source = await kitNotesSource(kit.id, store);
    expect(source).toEqual({ kitDir: options.outDir, notes: updateText });

    const research = await researchOptionsFromTurn(
      { text: '', productUrl: '', referenceUrl: '', language: 'auto' },
      [],
      outRoot,
      new Date('2026-10-19T08:00:00Z'),
      source,
    );
    expect(research).toMatchObject({ kitId: '20261019-080000-research-notes', locale: 'en' });
    expect(research.productUrl).toBeUndefined();
    expect(research.kitDir).toBe(options.outDir);
    const researchStore: ResearchStore = new Map();
    const started = startResearch(
      research,
      { client: createReplayClient({ fixturesDir: DEFAULT_FIXTURES_DIR }), mockLlm: true },
      researchStore,
    );
    expect(started.inputs.productUrl).toBeUndefined();
    let snapshot = getResearch(started.id, researchStore);
    for (let i = 0; i < 200 && snapshot?.state === 'running'; i += 1) {
      await new Promise((done) => setTimeout(done, 50));
      snapshot = getResearch(started.id, researchStore);
    }
    expect(snapshot?.error).toBeUndefined();
    expect(snapshot?.state).toBe('done');
    expect(snapshot?.angles?.basis).toBe('notes');
    expect(snapshot?.angles?.angles).toHaveLength(3);
    expect(snapshot?.angles?.competitorPhrases).toEqual([]);
    expect(snapshot?.log.some((line) => line.includes('No website: angles from your notes'))).toBe(
      true,
    );

    // With a website and an empty composer, the angles still read the thread's notes (and so its language).
    const captured: ResearchOptions[] = [];
    const form = new FormData();
    form.set('action', 'angles');
    form.set('productUrl', 'https://vela.an-tho.com');
    form.set('lastKitId', kit.id);
    const result = await routeTurn(form, {
      outRoot,
      store,
      kitDeps: () => Promise.reject(new Error('no kit expected')),
      researchDeps: () =>
        Promise.resolve({
          client: createReplayClient({ fixturesDir: DEFAULT_FIXTURES_DIR }),
          mockLlm: true,
        }),
      turnInputs: (f) => turnInputs(f, new Map()),
      kitOptionsFromTurn,
      researchOptionsFromTurn,
      startResearch: (o) => {
        captured.push(o);
        return {
          id: o.kitId,
          state: 'running',
          log: [],
          inputs: { competitorUrls: [], locale: o.locale },
          startedAt: new Date().toISOString(),
        };
      },
    });
    expect(result.kind).toBe('angles');
    expect(captured[0]).toMatchObject({ productUrl: 'https://vela.an-tho.com', locale: 'en' });
    expect(captured[0]?.kitDir).toBeUndefined();
    expect((await readFile(captured[0]?.notesFile ?? '', 'utf8')).trim()).toBe(updateText);
  });
});

describe('routeTurn', () => {
  const noDeps = (outRoot: string, route: TurnDeps['route']): TurnDeps => ({
    outRoot,
    kitDeps: () => Promise.reject(new Error('no kit expected')),
    researchDeps: () => Promise.reject(new Error('no research expected')),
    turnInputs: (form) => turnInputs(form, new Map()),
    kitOptionsFromTurn,
    researchOptionsFromTurn,
    startResearch: () => {
      throw new Error('no research expected');
    },
    ...(route === undefined ? {} : { route }),
  });

  it('answers with a question when there is nothing to edit or no site to research', async () => {
    const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-web-'));
    const edit = new FormData();
    edit.set('action', 'edit');
    edit.set('edit', JSON.stringify({ music: 'calm' }));
    expect(await routeTurn(edit, noDeps(outRoot, undefined))).toEqual({
      kind: 'ask',
      question: 'no_kit',
    });
    // Find angles with nothing to read (no website, no text, no recording, no kit) asks for the website.
    const angles = new FormData();
    angles.set('action', 'angles');
    expect(await routeTurn(angles, noDeps(outRoot, undefined))).toEqual({
      kind: 'ask',
      question: 'no_site',
    });
    // With notes but no website, it starts research from the notes alone (UX3.1).
    const started: { productUrl?: string; notesFile?: string }[] = [];
    const notes = new FormData();
    notes.set('action', 'angles');
    notes.set('text', 'Reports now export to CSV.');
    const fromNotes = await routeTurn(notes, {
      ...noDeps(outRoot, undefined),
      researchDeps: (options) => {
        expect(options.productUrl).toBeUndefined();
        return Promise.resolve({
          client: createReplayClient({ fixturesDir: DEFAULT_FIXTURES_DIR }),
          mockLlm: true,
        });
      },
      startResearch: (options) => {
        started.push(options);
        return {
          id: options.kitId,
          state: 'running',
          log: [],
          inputs: { competitorUrls: [], locale: options.locale },
          startedAt: new Date().toISOString(),
        };
      },
    });
    expect(fromNotes.kind).toBe('angles');
    expect(started[0]?.productUrl).toBeUndefined();
    expect(await readFile(started[0]?.notesFile ?? '', 'utf8')).toBe(
      'Reports now export to CSV.\n',
    );
    const what = new FormData();
    what.set('text', 'What can you make?');
    const asked = { ...createIntent(), kind: 'ask' as const };
    const seen: { text: string; hasPreviousKit: boolean; hasVisuals: boolean }[] = [];
    const result = await routeTurn(
      what,
      noDeps(outRoot, (input) => {
        seen.push(input);
        return Promise.resolve({ data: asked, calls: [] });
      }),
    );
    expect(result).toEqual({ kind: 'ask', intent: asked, question: 'what' });
    expect(seen).toEqual([
      { text: 'What can you make?', hasPreviousKit: false, hasVisuals: false },
    ]);
    // An "edit" read by the router with no kit in the thread falls back to a question too.
    const edited = { ...createIntent(), kind: 'edit' as const, edits: { music: 'calm' as const } };
    const noKit = await routeTurn(
      what,
      noDeps(outRoot, () => Promise.resolve({ data: edited, calls: [] })),
    );
    expect(noKit).toEqual({ kind: 'ask', intent: edited, question: 'no_kit' });
  });
});

describe('20 s preview (T16, MOCK_LLM)', () => {
  /** A timer the test fires by hand. */
  function manualTimer() {
    const pending: (() => void)[] = [];
    return {
      pending,
      timer: (_ms: number, done: () => void) => {
        pending.push(done);
        return () => {
          const index = pending.indexOf(done);
          if (index >= 0) {
            pending.splice(index, 1);
          }
        };
      },
      fire: () => {
        for (const done of pending.splice(0)) {
          done();
        }
      },
    };
  }

  async function startPreviewKit(
    clock: ReturnType<typeof manualTimer>,
    client?: JobDeps['client'],
  ) {
    const store = await testStore();
    const renders: string[] = [];
    const tasks: string[] = [];
    const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-web-'));
    const uploads = await demoUploads(outRoot);
    const options = await kitOptionsFromTurn(
      turnInputs(demoForm(uploads), uploads),
      createIntent(['Exports handle up to 100,000 rows per report.']),
      outRoot,
    );
    const base = deps(renders, tasks);
    const first = await startJob(
      options,
      client === undefined ? base : { ...base, client },
      store,
      undefined,
      { countdownMs: 20_000, timer: clock.timer, now: () => 1_000 },
    );
    const previewing = await waitFor(first.id, store, (job) => job.preview !== undefined);
    return { store, renders, tasks, id: first.id, previewing };
  }

  const chapterOne = (job: JobSnapshot) =>
    job.storyboard?.scenes.find((scene) => scene.id === 'chapter-1')?.captions.en;

  it('counts down after the brief phase and renders when the countdown runs out', async () => {
    const clock = manualTimer();
    const kit = await startPreviewKit(clock);
    expect(kit.previewing.state).toBe('running');
    expect(kit.previewing.step).toBe('previewing');
    expect(kit.previewing.preview).toMatchObject({
      state: 'counting',
      countdownMs: 20_000,
      remainingMs: 20_000,
      version: 1,
      editDistance: 0,
      blockers: [],
    });
    expect(kit.previewing.preview?.sceneText?.scenes.length).toBeGreaterThan(0);
    // Nothing renders before the countdown ends. The brief phase shortened the intro subtitle (guardrail 3, S7-W1.2).
    expect(kit.renders).toEqual([]);
    expect(kit.tasks).toEqual(['analyze', 'brief', 'storyboard', 'shorten']);
    clock.fire();
    const done = await waitFor(kit.id, kit.store, (job) => job.state === 'done');
    expect(done.preview?.state).toBe('closed');
    expect(kit.tasks).toEqual(['analyze', 'brief', 'storyboard', 'shorten', 'copy']);
    expect(kit.renders).toEqual(expect.arrayContaining(['carousel', 'video:16x9']));
    expect(done.cost?.llm.byStep.storyboard?.calls).toBe(0);
    expect((await renderNow(kit.id, kit.store)).ok).toBe(false);
  });

  it('an edit pauses the countdown; Render now renders the edited text with no LLM call', async () => {
    const clock = manualTimer();
    const kit = await startPreviewKit(clock);
    const edited = await editPreview(
      kit.id,
      { scenes: { 'chapter-1': { captions: { en: 'Export menu' } } } },
      kit.store,
    );
    expect(edited).toMatchObject({ ok: true, preview: { state: 'paused', version: 2 } });
    expect(edited.ok && edited.preview.editDistance).toBeGreaterThan(0);
    expect(edited.ok && edited.preview.remainingMs).toBeUndefined();
    // The countdown no longer runs: the paused preview waits for Render now.
    expect(clock.pending).toEqual([]);
    expect((await getJob(kit.id, kit.store))?.state).toBe('running');
    expect(kit.tasks).toEqual(['analyze', 'brief', 'storyboard', 'shorten']);
    expect(await renderNow(kit.id, kit.store)).toEqual({ ok: true });
    const done = await waitFor(kit.id, kit.store, (job) => job.state === 'done');
    expect(chapterOne(done)).toBe('Export menu');
    // The edit and the storyboard step made no call; copy follows as before.
    expect(kit.tasks).toEqual(['analyze', 'brief', 'storyboard', 'shorten', 'copy']);
    expect(done.cost?.steps.previewing?.reused).toBe(false);
  });

  it('an open red flag blocks Render now and the countdown until the line is fixed', async () => {
    const clock = manualTimer();
    const kit = await startPreviewKit(clock);
    const flagged = await editPreview(
      kit.id,
      { scenes: { 'chapter-1': { captions: { en: 'Faster exports' } } } },
      kit.store,
    );
    expect(flagged.ok && flagged.preview.state).toBe('blocked');
    expect(flagged.ok && flagged.preview.blockers.map((flag) => flag.text)).toEqual(['Faster']);
    expect(await renderNow(kit.id, kit.store)).toEqual({
      ok: false,
      error: 'Edit the red-flagged lines first.',
    });
    clock.fire();
    expect((await getJob(kit.id, kit.store))?.preview?.state).toBe('blocked');
    const fixed = await editPreview(
      kit.id,
      { scenes: { 'chapter-1': { captions: { en: 'Export menu' } } } },
      kit.store,
    );
    expect(fixed).toMatchObject({ ok: true, preview: { state: 'paused', blockers: [] } });
    expect((await renderNow(kit.id, kit.store)).ok).toBe(true);
    const done = await waitFor(kit.id, kit.store, (job) => job.state === 'done');
    expect(chapterOne(done)).toBe('Export menu');
  });

  it('results-page text goes storyboard → render with no LLM call; a hook switch re-writes that post only', async () => {
    const clock = manualTimer();
    // A hook switch changes the brief, so its copy answer is built here: the post opens with the chosen hook.
    const replay = createReplayClient({ fixturesDir: DEFAULT_FIXTURES_DIR });
    const posts: string[] = [];
    const client: LlmClient = {
      complete: async <T>(request: LlmRequest<T>) => {
        const fingerprint = request.fingerprint as {
          platforms?: string[];
          brief?: Brief;
        };
        const chosen = fingerprint.brief?.hooks.x?.chosen;
        if (request.task !== 'copy' || chosen === undefined) {
          return replay.complete(request);
        }
        posts.push(...(fingerprint.platforms ?? []));
        const hook = fingerprint.brief?.hooks.x?.options[chosen] ?? '';
        const data = request.schema.parse({
          social: (fingerprint.platforms ?? []).map((platform) => ({
            platform,
            text: `${hook} Export from any report.`,
          })),
          changelog: null,
          newsletter: null,
        });
        return {
          data,
          call: {
            ...MOCK_CALL,
            task: request.task,
            role: request.role,
            promptVersion: request.promptVersion,
          },
        };
      },
    };
    const kit = await startPreviewKit(clock, client);
    clock.fire();
    const done = await waitFor(kit.id, kit.store, (job) => job.state === 'done');
    kit.tasks.length = 0;
    kit.renders.length = 0;
    const applied = await applyEdits(
      kit.id,
      { text: { scenes: { 'chapter-2': { captions: { en: 'Pick CSV' } } } } },
      kit.store,
    );
    expect(applied).toMatchObject({ ok: true, rejected: [] });
    const text = await waitFor(kit.id, kit.store, (job) => job.edit?.state === 'done');
    expect(text.edit?.phases).toEqual(['text', 'videos']);
    expect(kit.tasks).toEqual([]);
    expect(kit.renders).toEqual(expect.arrayContaining(['carousel', 'video:16x9']));
    expect(text.storyboard?.scenes.find((scene) => scene.id === 'chapter-2')?.captions.en).toBe(
      'Pick CSV',
    );
    // The posts stay as they were.
    expect(text.files.filter((file) => file.name.startsWith('copy-'))).toEqual(
      done.files.filter((file) => file.name.startsWith('copy-')),
    );
    const over = await applyEdits(
      kit.id,
      { text: { scenes: { 'chapter-2': { captions: { en: 'x'.repeat(400) } } } } },
      kit.store,
    );
    expect(over).toMatchObject({ ok: false, error: 'Nothing to change.' });
    expect(!over.ok && over.rejected?.[0]?.reason).toBe('over_limit');

    kit.renders.length = 0;
    expect((await applyEdits(kit.id, { hooks: { x: 2 } }, kit.store)).ok).toBe(true);
    const hook = await waitFor(
      kit.id,
      kit.store,
      (job) => job.edit?.state === 'done' && job.edit.edit.hooks !== undefined,
    );
    expect(hook.edit?.phases).toEqual(['copy']);
    expect(posts).toEqual(['x']);
    expect(kit.renders).toEqual([]);
    expect(hook.brief?.hooks.x?.chosen).toBe(2);
    const post = await readFile(
      join(kit.store.jobs.get(kit.id)?.options.outDir ?? '', 'copy-x-en.txt'),
      'utf8',
    );
    expect(post.startsWith(hook.brief?.hooks.x?.options[2] ?? '?')).toBe(true);
  });
});

describe('D36: unbacked text after the strict-facts retries (MOCK_LLM)', () => {
  it('pauses the preview on the flagged line instead of failing; the edited line renders', async () => {
    const renders: string[] = [];
    const tasks: string[] = [];
    const base = deps(renders, tasks);
    // Every storyboard answer keeps an unbacked chapter title; checked as the gateway checks its last answer.
    const client: LlmClient = {
      complete: async <T>(request: LlmRequest<T>) => {
        if (request.task !== 'storyboard') {
          return base.client.complete(request);
        }
        tasks.push(request.task);
        const fixture = JSON.parse(
          await readFile(
            fixturePath(
              DEFAULT_FIXTURES_DIR,
              request.task,
              request.promptVersion,
              request.role,
              request.fingerprint,
            ),
            'utf8',
          ),
        ) as { response: { chapters: Record<string, unknown>[] } };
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
          throw new Error('storyboard: model output still invalid after 2 retries');
        }
        return {
          data: parsed.data,
          call: {
            ...MOCK_CALL,
            task: request.task,
            role: request.role,
            promptVersion: request.promptVersion,
          },
        };
      },
    };
    const store = await testStore();
    const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-web-'));
    const uploads = await demoUploads(outRoot);
    const options = await kitOptionsFromTurn(
      turnInputs(demoForm(uploads), uploads),
      createIntent(['Exports handle up to 100,000 rows per report.']),
      outRoot,
    );
    const pending: (() => void)[] = [];
    const first = await startJob(options, { ...base, client }, store, undefined, {
      timer: (_ms, done) => {
        pending.push(done);
        return () => undefined;
      },
    });
    const paused = await waitFor(first.id, store, (job) => job.preview !== undefined);
    expect(paused.state).toBe('running');
    expect(paused.preview?.state).toBe('blocked');
    expect(paused.preview?.blockers.map((flag) => [flag.field, flag.text])).toEqual([
      ['scenes.chapter-1.captions.en', '3x'],
      ['scenes.chapter-1.captions.en', 'faster'],
    ]);
    // No countdown runs, and Render now is refused.
    expect(pending).toEqual([]);
    expect((await renderNow(first.id, store)).ok).toBe(false);
    // A chapter card's title cannot be emptied (D36); it must be edited.
    const emptied = await editPreview(
      first.id,
      { scenes: { 'chapter-1': { captions: { en: '' } } } },
      store,
    );
    expect(emptied.ok && emptied.preview.state).toBe('blocked');
    expect(emptied.ok && emptied.preview.rejected[0]?.reason).toBe('empty');
    const fixed = await editPreview(
      first.id,
      { scenes: { 'chapter-1': { captions: { en: 'Export menu' } } } },
      store,
    );
    expect(fixed).toMatchObject({ ok: true, preview: { state: 'paused', blockers: [] } });
    expect(await renderNow(first.id, store)).toEqual({ ok: true });
    const done = await waitFor(first.id, store, (job) => job.state === 'done');
    expect(done.storyboard?.scenes.find((scene) => scene.id === 'chapter-1')?.captions.en).toBe(
      'Export menu',
    );
    expect(renders).toEqual(expect.arrayContaining(['carousel', 'video:16x9']));
  });
});

describe('results-page edits and versions (S7-W2, MOCK_LLM)', () => {
  /**
   * The replay client, plus a written answer for the copy requests no fixture has (an added changelog entry,
   * newsletter blurb or Threads post): one mocked call each, counted in `tasks`.
   */
  function results(): { deps: JobDeps; renders: string[]; tasks: string[] } {
    const renders: string[] = [];
    const tasks: string[] = [];
    const base = deps(renders, tasks);
    const client: LlmClient = {
      complete: async <T>(request: LlmRequest<T>) => {
        const fingerprint = request.fingerprint as {
          platforms?: string[];
          changelog?: boolean;
          newsletter?: boolean;
        };
        const known =
          (fingerprint.platforms ?? []).every((p) => p === 'x' || p === 'linkedin') &&
          fingerprint.changelog !== true &&
          fingerprint.newsletter !== true;
        if (request.task !== 'copy' || known) {
          return base.client.complete(request);
        }
        tasks.push(request.task);
        const data = request.schema.parse({
          social: (fingerprint.platforms ?? []).map((platform) => ({
            platform,
            text: `On ${platform}: every report now exports to CSV.`,
          })),
          changelog:
            fingerprint.changelog === true
              ? { title: 'Export reports to CSV', paragraphs: ['Every report has an Export menu.'] }
              : null,
          newsletter:
            fingerprint.newsletter === true
              ? {
                  title: 'CSV export',
                  paragraph: 'Every report now exports to CSV.',
                  button: 'Try it',
                }
              : null,
        });
        return {
          data,
          call: {
            ...MOCK_CALL,
            task: request.task,
            role: request.role,
            promptVersion: request.promptVersion,
          },
        };
      },
    };
    return { deps: { ...base, client }, renders, tasks };
  }

  async function finishedKit() {
    const store = await testStore();
    const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-web-'));
    const uploads = await demoUploads(outRoot);
    const options = await kitOptionsFromTurn(
      turnInputs(demoForm(uploads), uploads),
      createIntent(['Exports handle up to 100,000 rows per report.']),
      outRoot,
    );
    const kit = results();
    const first = await startJob(options, kit.deps, store);
    const done = await waitFor(first.id, store, (job) => job.state === 'done');
    kit.tasks.length = 0;
    kit.renders.length = 0;
    return { ...kit, store, id: first.id, outDir: options.outDir, done };
  }

  const edited = (kit: { id: string; store: JobStore }, version: string): Promise<JobSnapshot> =>
    waitFor(kit.id, kit.store, (job) =>
      job.versions.some((candidate) => candidate.id === version && candidate.state === 'done'),
    );

  const versionOf = (job: JobSnapshot, id: string) =>
    job.versions.find((version) => version.id === id);

  /** Calls the run made itself (cost.json also lists the reused steps' calls, BACKLOG T15). */
  const freshCalls = (cost: KitCost | undefined): number =>
    Object.entries(cost?.llm.byStep ?? {})
      .filter(([step]) => cost?.steps[step]?.reused !== true)
      .reduce((sum, [, totals]) => sum + totals.calls, 0);

  const isVisual = (name: string): boolean => /^(?:video|cover|carousel|card|clip)-/.test(name);

  it('the create run is version 1 with its complete file set; text files are kept per version', async () => {
    const kit = await finishedKit();
    expect(kit.done.versions).toHaveLength(1);
    const v1 = versionOf(kit.done, 'v1');
    expect(v1).toMatchObject({ number: 1, change: { kind: 'created' }, state: 'done' });
    expect(v1?.files.filter(isVisual)).toEqual(kit.done.files.map((f) => f.name).filter(isVisual));
    const post = v1?.files.find((name) => name.endsWith('/copy-x-en.txt'));
    expect(post).toMatch(/^texts\/[0-9a-f]{10}\/copy-x-en\.txt$/);
    expect(await jobFilePath(kit.id, post ?? '', kit.store)).toBe(
      join(kit.outDir, ...(post ?? '').split('/')),
    );
    expect(kit.done.skipped).toEqual([]);
    expect(kit.done.briefVersion).toBe(1);
    expect(kit.done.sceneText?.scenes.length).toBeGreaterThan(0);
    expect(kit.done.masks).toEqual({});
    // The mask review reads the ingest frames of the recording (R1) and serves only those.
    const listing = await kitFrames(kit.id, kit.store);
    const recording = listing?.assets[0];
    expect(recording?.kind).toBe('recording');
    expect(recording?.name).toMatch(/[.]webm$/);
    expect(recording?.frames.length).toBeGreaterThan(1);
    expect(listing?.masks).toEqual({});
    const path = await kitFramePath(kit.id, recording?.frames[1]?.index ?? -1, kit.store);
    expect(path).toMatch(/[.]jpg$/);
    expect((await readFile(path ?? '')).length).toBeGreaterThan(0);
    expect(await kitFramePath(kit.id, 9999, kit.store)).toBeUndefined();
    expect(await kitFrames('nope', kit.store)).toBeUndefined();
  });

  it("each version carries the scene times of its own videos; a transitions change brings the new video's (C5)", async () => {
    const kit = await finishedKit();
    /** Where the last scene of a version's 16:9 video ends, in seconds. */
    const endOf = (job: JobSnapshot, id: string): number => {
      const last = versionOf(job, id)?.sceneTimes?.['16:9']?.at(-1);
      return ((last?.from ?? 0) + (last?.durationInFrames ?? 0)) / 30;
    };
    const created = versionOf(kit.done, 'v1')?.sceneTimes?.['16:9'] ?? [];
    expect(created.map((time) => time.sceneId)).toEqual(
      kit.done.storyboard?.scenes.map((scene) => scene.id),
    );
    // The ranges tile the rendered video, and every scene is fully shown inside its own range.
    expect(endOf(kit.done, 'v1')).toBeCloseTo(kit.done.videoSeconds ?? -1, 1);
    for (const time of created) {
      expect(time.shownFrame).toBeGreaterThanOrEqual(time.from);
      expect(time.shownFrame).toBeLessThan(time.from + time.durationInFrames);
    }

    expect((await applyEdits(kit.id, { transitions: 'varied' }, kit.store)).ok).toBe(true);
    // While the varied videos render, version 2 still shows version 1's videos, with their times.
    const during = await getJob(kit.id, kit.store);
    const running = during === undefined ? undefined : versionOf(during, 'v2');
    if (running?.state === 'running') {
      expect(running.sceneTimes).toEqual(versionOf(kit.done, 'v1')?.sceneTimes);
    }
    const varied = await edited(kit, 'v2');
    expect(endOf(varied, 'v2')).toBeCloseTo(varied.videoSeconds ?? -1, 1);
    // Version 1 keeps the times of its own files.
    expect(versionOf(varied, 'v1')?.sceneTimes).toEqual(versionOf(kit.done, 'v1')?.sceneTimes);
    await flushed(kit.id, kit.store);
    const back = await getJob(kit.id, restarted(kit.store, kit.deps));
    expect(back?.versions.map((version) => version.sceneTimes)).toEqual(
      varied.versions.map((version) => version.sceneTimes),
    );
    expect(back?.versions[1]?.sceneTimes?.['16:9']?.length).toBe(created.length);
  });

  it('a kit, its brief versions and output versions survive a restart; edits go on after it (S7-W3)', async () => {
    const kit = await finishedKit();
    const applied = await applyEdits(
      kit.id,
      { text: { scenes: { 'chapter-2': { captions: { en: 'Pick CSV' } } } } },
      kit.store,
    );
    expect(applied).toMatchObject({ ok: true, versionId: 'v2' });
    const before = await edited(kit, 'v2');
    await flushed(kit.id, kit.store);

    // A restart: the same database, nothing in memory.
    const after = restarted(kit.store, kit.deps);
    const back = await getJob(kit.id, after);
    expect(back).toMatchObject({
      state: 'done',
      briefVersion: 2,
      brief: before.brief,
      sceneText: before.sceneText,
      selection: before.selection,
      versions: before.versions,
      files: before.files,
      music: before.music,
    });
    expect(back?.storyboard?.scenes.find((scene) => scene.id === 'chapter-2')?.captions.en).toBe(
      'Pick CSV',
    );
    const post = before.versions.at(-1)?.files.find((name) => name.endsWith('/copy-x-en.txt'));
    expect(await jobFilePath(kit.id, post ?? '', after)).toBe(
      join(kit.outDir, ...(post ?? '').split('/')),
    );
    expect(await versionDownloads(kit.id, 'v1', after)).toHaveLength(
      before.versions[0]?.files.length ?? -1,
    );

    // The results page goes on: an edit after the restart is version 3, with the restored deps.
    expect(await applyEdits(kit.id, { transitions: 'fewer' }, after)).toMatchObject({
      ok: true,
      versionId: 'v3',
    });
    await edited({ id: kit.id, store: after }, 'v3');
    await flushed(kit.id, after);

    // Every row is in the dev workspace (W1).
    const { db } = kit.store.handle;
    const scoped = async (table: typeof kits | typeof briefs | typeof outputVersions) =>
      (await db.select().from(table)).map((row) => row.workspaceId);
    expect(await scoped(kits)).toEqual(['ws_dev']);
    expect(await scoped(briefs)).toEqual(['ws_dev', 'ws_dev']);
    expect(await scoped(outputVersions)).toEqual(['ws_dev', 'ws_dev', 'ws_dev']);
    const [row] = await db.select().from(kits);
    expect(row?.createdBy).toBe('mem_dev');
  });

  it('a kit still running at a restart comes back failed, saying so', async () => {
    const store = await testStore();
    const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-web-'));
    const uploads = await demoUploads(outRoot);
    const options = await kitOptionsFromTurn(
      turnInputs(demoForm(uploads), uploads),
      createIntent(['Exports handle up to 100,000 rows per report.']),
      outRoot,
    );
    const pending: (() => void)[] = [];
    const first = await startJob(options, results().deps, store, undefined, {
      timer: (_ms, done) => {
        pending.push(done);
        return () => undefined;
      },
    });
    await waitFor(first.id, store, (job) => job.preview !== undefined);
    await flushed(first.id, store);
    const back = await getJob(first.id, restarted(store));
    expect(back).toMatchObject({ state: 'failed', error: INTERRUPTED });
    expect(back?.preview).toBeUndefined();
  });

  it('a mask edit makes no LLM call, re-renders every output of that asset and keeps the posts', async () => {
    const kit = await finishedKit();
    const asset = kit.store.jobs.get(kit.id)?.options.uploads[0]?.id ?? '?';
    const before = kit.done.files.map((file) => file.name);
    expect(
      await applyEdits(kit.id, { masks: { nope: [[0.1, 0.1, 0.2, 0.1]] } }, kit.store),
    ).toEqual({
      ok: false,
      error: 'Not an asset of this kit: nope.',
    });
    expect(await applyEdits(kit.id, { masks: { [asset]: [] } }, kit.store)).toEqual({
      ok: false,
      error: 'Nothing to change.',
    });
    const box: [number, number, number, number] = [0.1, 0.1, 0.2, 0.1];
    const applied = await applyEdits(kit.id, { masks: { [asset]: [box] } }, kit.store);
    expect(applied).toMatchObject({ ok: true, versionId: 'v2' });
    const masked = await edited(kit, 'v2');
    expect(masked.edit?.phases).toEqual(['masks', 'videos']);
    expect(kit.tasks).toEqual([]);
    expect(freshCalls(masked.cost)).toBe(0);
    expect(masked.masks).toEqual({ [asset]: [box] });
    expect(JSON.parse(await readFile(join(kit.outDir, 'masks.json'), 'utf8'))).toEqual({
      [asset]: [box],
    });
    // Every scene that shows the asset carries the boxes.
    const shown = masked.storyboard?.scenes.filter((scene) => scene.source?.assetId === asset);
    expect(shown?.length).toBeGreaterThan(0);
    expect(shown?.every((scene) => JSON.stringify(scene.masks) === JSON.stringify([box]))).toBe(
      true,
    );
    // Every visual output uses the recording: each one has a new hash; the posts are the same files.
    const after = masked.files.map((file) => file.name);
    expect(after.filter(isVisual).length).toBe(before.filter(isVisual).length);
    expect(after.filter(isVisual).some((name) => before.includes(name))).toBe(false);
    expect(after.filter((name) => !isVisual(name))).toEqual(
      before.filter((name) => !isVisual(name)),
    );
    expect(versionOf(masked, 'v2')).toMatchObject({ change: { kind: 'masks', boxes: 1 } });
    // Version 1 keeps its files.
    expect(versionOf(masked, 'v1')?.files.filter(isVisual)).toEqual(before.filter(isVisual));
    // Removing the boxes renders the unmasked kit again: its files come back under their old names.
    await applyEdits(kit.id, { masks: { [asset]: [] } }, kit.store);
    const cleared = await edited(kit, 'v3');
    expect(cleared.masks).toEqual({});
    expect(
      cleared.files
        .map((file) => file.name)
        .filter(isVisual)
        .sort(),
    ).toEqual(before.filter(isVisual).sort());
  });

  it('Calmer music, then a text Apply: the rebuilt storyboard keeps the track and the transitions', async () => {
    const kit = await finishedKit();
    const first = kit.done.music?.trackId;
    expect((await applyEdits(kit.id, { music: 'calm' }, kit.store)).ok).toBe(true);
    const calmer = await edited(kit, 'v2');
    const calm = calmer.music?.trackId;
    expect(calm).toBeDefined();
    expect(calm).not.toBe(first);
    expect(versionOf(calmer, 'v2')?.change).toMatchObject({ kind: 'music', change: 'calm' });
    expect((await applyEdits(kit.id, { transitions: 'fewer' }, kit.store)).ok).toBe(true);
    await edited(kit, 'v3');
    const applied = await applyEdits(
      kit.id,
      { text: { scenes: { 'chapter-2': { captions: { en: 'Pick CSV' } } } } },
      kit.store,
    );
    expect(applied).toMatchObject({ ok: true, versionId: 'v4' });
    const text = await edited(kit, 'v4');
    expect(text.storyboard?.scenes.find((scene) => scene.id === 'chapter-2')?.captions.en).toBe(
      'Pick CSV',
    );
    expect(text.music?.trackId).toBe(calm);
    expect(text.transitions).toBe('fewer');
    expect(text.briefVersion).toBe(2);
    expect(versionOf(text, 'v4')?.change).toEqual({ kind: 'text' });
  });

  it('adds a changelog entry, then a GIF embedded in it by code with no call; older text versions stay', async () => {
    const kit = await finishedKit();
    expect((await applyEdits(kit.id, { changelog: true }, kit.store)).ok).toBe(true);
    const entry = await edited(kit, 'v2');
    expect(entry.edit?.phases).toEqual(['copy']);
    // One copy call for the added format only.
    expect(kit.tasks).toEqual(['copy']);
    expect(versionOf(entry, 'v2')?.change).toEqual({ kind: 'formats', added: ['changelog'] });
    const plain = await readFile(join(kit.outDir, 'changelog-en.md'), 'utf8');
    expect(plain).not.toContain('.gif');
    // The posts were not written again.
    expect(versionOf(entry, 'v2')?.files.filter((name) => name.endsWith('copy-x-en.txt'))).toEqual(
      versionOf(entry, 'v1')?.files.filter((name) => name.endsWith('copy-x-en.txt')),
    );

    kit.tasks.length = 0;
    expect(await applyEdits(kit.id, { gif: true }, kit.store)).toMatchObject({ ok: true });
    const gif = await edited(kit, 'v3');
    expect(gif.edit?.phases).toEqual(['carousel']);
    expect(kit.tasks).toEqual([]);
    const clip = gif.files.map((file) => file.name).find((name) => /^clip-.*\.gif$/.test(name));
    expect(clip).toBeDefined();
    expect(gif.files.some((file) => /^clip-.*\.mp4$/.test(file.name))).toBe(true);
    const embedded = await readFile(join(kit.outDir, 'changelog-en.md'), 'utf8');
    expect(embedded).toContain(`](${clip ?? '?'})`);
    expect(freshCalls(gif.cost)).toBe(0);
    // Version 2's entry is the one without the GIF, still downloadable; version 3 has its own copy.
    const old = versionOf(gif, 'v2')?.files.find((name) => name.endsWith('/changelog-en.md'));
    const fresh = versionOf(gif, 'v3')?.files.find((name) => name.endsWith('/changelog-en.md'));
    expect(old).not.toBe(fresh);
    expect(await readFile((await jobFilePath(kit.id, old ?? '', kit.store)) ?? '', 'utf8')).toBe(
      plain,
    );
    expect(await readFile((await jobFilePath(kit.id, fresh ?? '', kit.store)) ?? '', 'utf8')).toBe(
      embedded,
    );

    // A newsletter added after the GIF embeds it as copy writes it.
    kit.tasks.length = 0;
    expect((await applyEdits(kit.id, { newsletter: true }, kit.store)).ok).toBe(true);
    const blurb = await edited(kit, 'v4');
    expect(kit.tasks).toEqual(['copy']);
    expect(await readFile(join(kit.outDir, 'newsletter-en.html'), 'utf8')).toContain(
      `<img src="${clip ?? '?'}"`,
    );
    expect(versionOf(blurb, 'v4')?.files.some((name) => name.endsWith('/newsletter-en.md'))).toBe(
      true,
    );
  });

  it('adds an image card and a Threads post (one call, no hook to switch)', async () => {
    const kit = await finishedKit();
    expect((await applyEdits(kit.id, { imageCardRatios: ['16:9'] }, kit.store)).ok).toBe(true);
    const card = await edited(kit, 'v2');
    expect(card.edit?.phases).toEqual(['carousel']);
    expect(kit.tasks).toEqual([]);
    expect(card.files.filter((file) => file.name.startsWith('card-16x9-'))).toHaveLength(1);
    expect(card.selection?.imageCardRatios).toEqual(['16:9']);
    expect(versionOf(card, 'v2')?.change).toEqual({ kind: 'formats', added: ['card:16:9'] });
    // The carousel stays as it was.
    expect(card.files.filter((file) => file.name.startsWith('carousel-'))).toEqual(
      kit.done.files.filter((file) => file.name.startsWith('carousel-')),
    );

    expect((await applyEdits(kit.id, { copyPlatforms: ['threads'] }, kit.store)).ok).toBe(true);
    const threads = await edited(kit, 'v3');
    expect(kit.tasks).toEqual(['copy']);
    expect(threads.brief?.hooks.threads).toBeUndefined();
    expect(await readFile(join(kit.outDir, 'copy-threads-en.txt'), 'utf8')).toContain('On threads');
    // The X and LinkedIn posts are still part of the kit.
    expect(versionOf(threads, 'v3')?.files.filter((name) => name.includes('/copy-'))).toHaveLength(
      3,
    );
  });
});

const MOCK_CALL: LlmCall = {
  task: 'copy',
  role: 'writer',
  model: 'mock/derived',
  promptVersion: 'v1',
  inputTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  latencyMs: 0,
  attempts: 1,
  mocked: true,
};
