import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { createReplayClient, DEFAULT_FIXTURES_DIR } from '@shipreel/ai';
import type { LlmClient, LlmRequest } from '@shipreel/ai';
import type { RenderKitDeps } from '@shipreel/compositions';
import { DEFAULT_RENDER_DEPS, planCarousel } from '@shipreel/compositions';
import { DEFAULT_TOOLS, validateUploads } from '@shipreel/media';
import { chosenHookIndex, parseBriefStep, safeHookIndexes } from '@shipreel/schema';
import type { KitEdits } from '@shipreel/cli';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { kitOptionsFromHome, researchOptionsFromHome } from './create';
import { KitRequestSchema } from './home';
import type { JobDeps, JobSnapshot, JobStore, PreviewSettings } from './jobs';
import { applyEdits, getJob, renderNow, startJob } from './jobs';
import type { ResearchSnapshot, ResearchStore } from './research';
import { getResearch, startResearch } from './research';
import { completeUpload, signUpload, uploadRecordOf } from './signed-uploads';
import { memoryObjectStore } from './storage';
import { closeStores, testStore } from './test-store';
import type { UploadRecord } from './uploads';
import { saveUpload } from './uploads';
import { lineProblem, previewModel } from './working';

// The UX4 flow on the server side with MOCK_LLM replays (fixtures recorded by the CLI), real ffmpeg ingest and fake
// Remotion renderers: home (the demo recording and notes) → (Find 3 angles first → Use this angle) → working (the
// router as the run's first step, the 20 s preview, the countdown or Render now) → done, with the posts and the
// carousel pages shown before the videos finish. No network, no renders.

const ROOT = resolve(import.meta.dirname, '../../../..');
const FIXTURE = join(ROOT, 'fixtures', 'media', 'acme-export-demo.webm');
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

/** The fixture's update text, verbatim: the replay fixtures are keyed on it. */
let updateText: string;

afterEach(async () => {
  await closeStores();
});

beforeAll(async () => {
  updateText = (
    await readFile(join(ROOT, 'fixtures', 'media', 'acme-export-demo.md'), 'utf8')
  ).trim();
});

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

/** Lines of the 20 s preview over the limit the page shows them with (S7-W1.2: none, before any edit). */
function overLimitLines(job: JobSnapshot): string[] {
  const preview = job.preview;
  if (preview === undefined) {
    return ['no preview'];
  }
  const model = previewModel(preview.brief, preview.sceneText);
  return [model.claim, model.cta, ...model.scenes.flatMap((scene) => scene.lines)]
    .filter((line) => lineProblem(line, line.text) !== undefined)
    .map((line) => `${line.key}: ${line.text}`);
}

/**
 * `shorten` calls (guardrail 3 on scene text) of the kit started from each angle card: cards 1 and 3 had the intro
 * subtitle and the chapter-1 description over their limits, card 2 the chapter-1 description only.
 */
const SHORTENED_PER_CARD = [2, 1, 2];

interface FlowClient extends LlmClient {
  /** Tasks asked, in order. */
  readonly tasks: string[];
  /** The fingerprint of each task's last request. */
  readonly fingerprints: Record<string, unknown>;
}

/**
 * Plain replay of the recorded fixtures, every call keyed exactly as the dev server keys it (T31: the angles of a
 * recording attached on home, and the brief, scene text and copy of a kit started from each of its 3 angles).
 */
function flowClient(): FlowClient {
  const replay = createReplayClient({ fixturesDir: DEFAULT_FIXTURES_DIR });
  const tasks: string[] = [];
  const fingerprints: Record<string, unknown> = {};
  return {
    tasks,
    fingerprints,
    complete: <T>(request: LlmRequest<T>) => {
      tasks.push(request.task);
      fingerprints[request.task] = request.fingerprint;
      return replay.complete(request);
    },
  };
}

/** Fake Remotion renderers; the videos wait for `release` so the test can look at the run before they finish. */
function fakeRender(renders: string[], videos: Promise<void>): RenderKitDeps {
  const touch = (path: string): Promise<void> => writeFile(path, PNG);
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
      await videos;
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
    extractStill: async (_video, _atMs, output) => {
      renders.push('cover');
      await touch(output);
      return output;
    },
    mixAudio: async (mix) => {
      await touch(mix.output);
      return { path: mix.output };
    },
  };
}

async function waitFor(
  id: string,
  store: JobStore,
  until: (job: JobSnapshot) => boolean,
): Promise<JobSnapshot> {
  for (let i = 0; i < 1200; i += 1) {
    const job = await getJob(id, store);
    if (job !== undefined && (until(job) || job.state === 'failed')) {
      return job;
    }
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error('the kit never got there');
}

async function researchDone(id: string, store: ResearchStore): Promise<ResearchSnapshot> {
  for (let i = 0; i < 600; i += 1) {
    const snapshot = getResearch(id, store);
    if (snapshot !== undefined && snapshot.state !== 'running') {
      return snapshot;
    }
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error('research never finished');
}

interface Harness {
  readonly client: FlowClient;
  readonly deps: JobDeps;
  readonly renders: string[];
  readonly release: () => void;
  /** Countdown timers started by the preview; calling one runs the countdown out. */
  readonly countdowns: (() => void)[];
  readonly preview: PreviewSettings;
}

function harness(): Harness {
  const client = flowClient();
  const renders: string[] = [];
  let release: () => void = () => undefined;
  const videos = new Promise<void>((done) => {
    release = done;
  });
  const countdowns: (() => void)[] = [];
  return {
    client,
    deps: { client, mockLlm: true, render: fakeRender(renders, videos), tools: DEFAULT_TOOLS },
    renders,
    release,
    countdowns,
    preview: {
      timer: (_ms, done) => {
        countdowns.push(done);
        return () => undefined;
      },
    },
  };
}

describe('signed uploads reach the kit (S7-W3, memory storage)', () => {
  it('a recording sent in parts and completed is what runKit ingests', async () => {
    const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-web-'));
    const h = harness();
    const store = await testStore();
    const repo = await store.repo();
    const objects = memoryObjectStore();
    const uploadDeps = { repo, objects, outRoot, validate: validateUploads, partSize: 512 * 1024 };
    const bytes = await readFile(FIXTURE);
    const signed = await signUpload(
      {
        kind: 'recording',
        name: 'acme-export-demo.webm',
        contentType: 'video/webm',
        bytes: bytes.length,
      },
      uploadDeps,
    );
    expect(signed.parts).toHaveLength(3);
    for (const part of signed.parts) {
      const start = (part.partNumber - 1) * signed.partSize;
      objects.put(part.url, bytes.subarray(start, start + signed.partSize));
    }
    // Completing validates the file with ffprobe (packages/media), as the multipart route did.
    const chip = await completeUpload(signed.id, uploadDeps);
    expect(chip).toMatchObject({ kind: 'recording', name: 'acme-export-demo.webm' });
    expect(chip.durationMs).toBeGreaterThan(10_000);

    const options = await kitOptionsFromHome(
      KitRequestSchema.parse({
        text: updateText,
        uploadIds: [chip.id],
        formats: ['16:9', 'carousel', 'posts'],
      }),
      outRoot,
      (id) => uploadRecordOf(id, repo),
    );
    const input = join(options.outDir, 'input', '1-acme-export-demo.webm');
    expect(options.uploads.map((upload) => [upload.kind, upload.path])).toEqual([
      ['recording', input],
    ]);
    const started = await startJob(options, h.deps, store, undefined, h.preview);
    const previewing = await waitFor(started.id, store, (job) => job.preview !== undefined);
    expect(previewing.error).toBeUndefined();
    expect(previewing.inputs.uploads).toEqual(['1-acme-export-demo.webm']);
    // runKit's ingest step read the uploaded file.
    const ingest = JSON.parse(
      await readFile(join(options.outDir, 'steps', 'ingest.upload.json'), 'utf8'),
    ) as { data: { assets: { kind: string; sourcePath: string; durationMs: number }[] } };
    expect(ingest.data.assets.map((asset) => [asset.kind, asset.sourcePath])).toEqual([
      ['recording', input],
    ]);
    expect((await readFile(input)).equals(bytes)).toBe(true);
  });
});

describe('UX4 flow (MOCK_LLM, fake renderers)', () => {
  it('home → Create kit → 20 s preview → the countdown runs out → posts and carousel before the videos → done', async () => {
    const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-web-'));
    const uploads = await demoUploads(outRoot);
    const recording = [...uploads.values()][0];
    const h = harness();
    const store = await testStore();
    const options = await kitOptionsFromHome(
      KitRequestSchema.parse({
        text: updateText,
        uploadIds: [recording?.id],
        formats: ['16:9', 'carousel', 'posts'],
      }),
      outRoot,
      uploads,
    );
    const started = await startJob(options, h.deps, store, undefined, h.preview);

    const previewing = await waitFor(started.id, store, (job) => job.preview !== undefined);
    expect(previewing.error).toBeUndefined();
    expect(previewing.step).toBe('previewing');
    expect(previewing.preview?.state).toBe('counting');
    expect(previewing.preview?.blockers).toEqual([]);
    // The router ran as the run's first step; the brief phase wrote the brief and the scene text; nothing rendered.
    // The intro subtitle was written over its 2 s limit: guardrail 3 shortened it with the cheap model (S7-W1.2).
    expect(h.client.tasks).toEqual(['intent', 'analyze', 'brief', 'storyboard', 'shorten']);
    const scenes = previewing.preview?.sceneText?.scenes ?? [];
    expect(scenes.length).toBeGreaterThan(2);
    expect(scenes.every((scene) => scene.limits.captions?.en !== undefined)).toBe(true);
    // The founder's test (2026-11-09) showed the opening line at 38 / 34 here before any edit.
    const intro = scenes[0];
    expect([intro?.id, intro?.limits.subtitle?.en]).toEqual(['intro', 34]);
    expect(intro?.subtitle?.en).toBe('Export reports CSV, filters kept');
    expect(overLimitLines(previewing)).toEqual([]);
    expect(h.renders).toEqual([]);

    // The countdown runs out: the storyboard (code only) and the render go on.
    expect(h.countdowns).toHaveLength(1);
    h.countdowns[0]?.();
    const early = await waitFor(
      started.id,
      store,
      (job) => (job.early?.carousel.length ?? 0) > 0 && (job.early?.posts.length ?? 0) > 0,
    );
    expect(early.state).toBe('running');
    expect(h.renders.some((render) => render.startsWith('video:'))).toBe(false);
    expect(early.early?.posts.map((post) => post.platform).sort()).toEqual(['linkedin', 'x']);
    expect(early.early?.carousel.every((name) => name.startsWith('carousel-'))).toBe(true);
    expect(h.client.tasks.slice(5)).toEqual(['copy']);

    h.release();
    const done = await waitFor(started.id, store, (job) => job.state === 'done');
    expect(done.error).toBeUndefined();
    const names = done.files.map((file) => file.name);
    expect(names.some((name) => /^video-16x9-.*\.mp4$/.test(name))).toBe(true);
    expect(names.some((name) => /^carousel-.*\.pdf$/.test(name))).toBe(true);
    expect(names.filter((name) => /^copy-(x|linkedin)-en\.txt$/.test(name))).toHaveLength(2);
    expect(h.renders).toContain('video:16x9');
  });

  it('results-page copy edits replay under MOCK_LLM: new posts, changelog, newsletter, then hook switches (T35)', async () => {
    const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-web-'));
    const uploads = await demoUploads(outRoot);
    const recording = [...uploads.values()][0];
    const h = harness();
    const store = await testStore();
    const options = await kitOptionsFromHome(
      KitRequestSchema.parse({
        text: updateText,
        uploadIds: [recording?.id],
        formats: ['16:9', 'carousel', 'posts'],
      }),
      outRoot,
      uploads,
    );
    const started = await startJob(options, h.deps, store, undefined, h.preview);
    await waitFor(started.id, store, (job) => job.preview !== undefined);
    h.countdowns[0]?.();
    h.release();
    const done = await waitFor(started.id, store, (job) => job.state === 'done');
    expect(done.error).toBeUndefined();
    h.client.tasks.length = 0;

    const apply = async (edit: KitEdits, version: string): Promise<JobSnapshot> => {
      expect(await applyEdits(started.id, edit, store)).toMatchObject({
        ok: true,
        versionId: version,
      });
      const after = await waitFor(started.id, store, (job) =>
        job.versions.some((candidate) => candidate.id === version && candidate.state !== 'running'),
      );
      expect(after.versions.find((candidate) => candidate.id === version)?.error).toBeUndefined();
      return after;
    };
    // Added text formats never change the brief, so each replays whatever was added before it.
    await apply({ copyPlatforms: ['threads'] }, 'v2');
    await apply({ copyPlatforms: ['instagram'] }, 'v3');
    await apply({ copyPlatforms: ['shorts'] }, 'v4');
    await apply({ changelog: true }, 'v5');
    const blurb = await apply({ newsletter: true }, 'v6');
    expect(h.client.tasks).toEqual(['copy', 'copy', 'copy', 'copy', 'copy']);
    const posts = blurb.versions.at(-1)?.files.map((name) => name.split('/').at(-1)) ?? [];
    expect(
      posts.filter((name) => /^(?:copy|changelog|newsletter)-/.test(name ?? '')).sort(),
    ).toEqual([
      'changelog-en.md',
      'copy-instagram-en.txt',
      'copy-linkedin-en.txt',
      'copy-shorts-en.txt',
      'copy-threads-en.txt',
      'copy-x-en.txt',
      'newsletter-en.html',
      'newsletter-en.md',
    ]);

    // Hook switches: X to its next safe opening line, then LinkedIn to its next one.
    const brief = blurb.brief;
    if (brief === undefined) {
      throw new Error('no brief');
    }
    const next = (platform: 'x' | 'linkedin'): number => {
      const chosen = chosenHookIndex(brief, platform);
      const other = safeHookIndexes(brief, platform).find((index) => index !== chosen);
      if (other === undefined) {
        throw new Error(`${platform} has no other safe hook`);
      }
      return other;
    };
    const x = next('x');
    const switched = await apply({ hooks: { x } }, 'v7');
    expect(switched.brief?.hooks.x?.chosen).toBe(x);
    const linkedin = next('linkedin');
    const both = await apply({ hooks: { linkedin } }, 'v8');
    expect(both.brief?.hooks.linkedin?.chosen).toBe(linkedin);
    expect(h.client.tasks).toHaveLength(7);
    const post = await readFile(join(options.outDir, 'copy-x-en.txt'), 'utf8');
    expect(post.startsWith(brief.hooks.x?.options[x] ?? '?')).toBe(true);
  });

  it('home → Find 3 angles first → Use this angle (each card) → preview → Render now → done', async () => {
    const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-web-'));
    const uploads = await demoUploads(outRoot);
    const recording = [...uploads.values()][0];
    const home = {
      text: updateText,
      uploadIds: [recording?.id],
      formats: ['16:9', 'carousel', 'posts'],
    };
    const researchOptions = await researchOptionsFromHome(
      KitRequestSchema.parse(home),
      outRoot,
      uploads,
    );
    const researchClient = flowClient();
    const researchStore: ResearchStore = new Map();
    const researchId = startResearch(
      researchOptions,
      { client: researchClient, mockLlm: true, tools: DEFAULT_TOOLS },
      researchStore,
    ).id;
    const research = await researchDone(researchId, researchStore);
    expect(research.error).toBeUndefined();
    expect(research.angles?.basis).toBe('notes');
    expect(research.angles?.competitorPhrases).toEqual([]);
    // Keyed on the frames of the recording as attached on home (one sample at 13 040 ms), not a kit folder's.
    expect(researchClient.fingerprints.angles).toMatchObject({
      basis: 'notes',
      notes: updateText,
      frames: expect.arrayContaining([{ assetId: 'rec-1', atMs: 13_040 }]) as unknown,
    });
    expect(research.angles?.angles[1]?.claim).toBe('Your filters come along with the file');

    // Every card works with MOCK_LLM, so the dev server can start a kit from any of the three (T31).
    for (const [index, picked] of (research.angles?.angles ?? []).entries()) {
      const angle = {
        source: `${researchId}#${String(index + 1)}`,
        claim: picked.claim,
        hook: picked.hook,
        tone: picked.tone,
      };
      const h = harness();
      const store = await testStore();
      const options = await kitOptionsFromHome(
        KitRequestSchema.parse({ ...home, angle }),
        outRoot,
        uploads,
      );
      // The formats stay as on home (not the card's suggestion); the angle is a typed input, not tone hints (T30).
      expect(options.selection).toMatchObject({ videoRatios: ['16:9'], carousel: true });
      expect(options.angle).toEqual(angle);
      expect(options.toneHints).toBeUndefined();
      const started = await startJob(options, h.deps, store, undefined, h.preview);
      const previewing = await waitFor(started.id, store, (job) => job.preview !== undefined);
      expect(previewing.error).toBeUndefined();
      expect(previewing.preview?.state).toBe('counting');
      expect(previewing.preview?.blockers).toEqual([]);
      expect(overLimitLines(previewing)).toEqual([]);
      // The angle's claim word for word, its hook as option 1 of every platform; the facts are the text's alone.
      const brief = previewing.preview?.brief;
      expect(brief?.claim).toBe(angle.claim);
      expect(brief?.hooks.x?.options[0]).toBe(angle.hook);
      expect(brief?.hooks.linkedin?.options[0]).toBe(angle.hook);
      expect(brief?.userProvidedFacts.some((fact) => fact.includes(angle.claim))).toBe(false);
      const keyed = { angle: { claim: angle.claim, hook: angle.hook, tone: angle.tone } };
      expect(h.client.fingerprints.brief).toMatchObject(keyed);

      expect(await renderNow(started.id, store)).toEqual({ ok: true });
      h.release();
      const done = await waitFor(started.id, store, (job) => job.state === 'done');
      expect(done.error).toBeUndefined();
      // Each card's intro subtitle and / or chapter-1 description was over its limit: shortened (S7-W1.2).
      const shortened = h.client.tasks.filter((task) => task === 'shorten').length;
      expect([index, shortened]).toEqual([index, SHORTENED_PER_CARD[index]]);
      expect(h.client.tasks).toEqual([
        'intent',
        'analyze',
        'brief',
        'storyboard',
        ...Array<string>(shortened).fill('shorten'),
        'copy',
      ]);
      expect(h.client.fingerprints.copy).toMatchObject(keyed);
      // The posts open with the angle's hook (copy uses each platform's first safe hook, D35).
      expect(done.early?.posts.map((post) => post.platform).sort()).toEqual(['linkedin', 'x']);
      for (const post of done.early?.posts ?? []) {
        expect(post.text.startsWith(angle.hook)).toBe(true);
      }
      expect(done.files.some((file) => file.name.startsWith('video-16x9-'))).toBe(true);
      // Render now closed the preview: the countdown never had to run out.
      expect(done.preview?.state).toBe('closed');
      // The generated brief version records the angle and how its claim was used.
      const saved = JSON.parse(
        await readFile(join(options.outDir, 'steps', 'brief.json'), 'utf8'),
      ) as { data: unknown };
      expect(parseBriefStep(saved.data, new Date().toISOString()).versions[0]?.angle).toEqual({
        ...angle,
        claimUse: 'verbatim',
      });
    }
  });
});
