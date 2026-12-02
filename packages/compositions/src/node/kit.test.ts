import { access, mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { MixInput } from '@shipreel/audio';
import { MIX_VERSION } from '@shipreel/audio';
import type { DeriveInput } from '@shipreel/media';
import type { OutputSelection } from '@shipreel/schema';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { beforeEach, describe, expect, it } from 'vitest';

import { planCarousel } from '../carousel.js';
import { planMotion, withTransitions } from '../motion.js';
import { SAMPLE_ASSET_ID, sampleProps } from '../sample.js';
import { musicFadeOutMs } from '../timeline.js';
import type { RenderKitDeps, RenderKitInput } from './kit.js';
import {
  buildCarouselPdf,
  gifFileName,
  outputHash,
  renderKit,
  RenderKitError,
  renderKitPreview,
} from './kit.js';

// Orchestration with fake renderers: proves which files appear for a selection, reuse by hash, and that the
// plan reaches every renderer. Real rendering is covered in render.test.ts.

interface RenderOptions {
  kind: 'video' | 'carousel' | 'card';
  concurrency?: number;
  cache?: number;
  src?: string;
  width?: number;
}

interface Calls {
  bundle: number;
  options: RenderOptions[];
  copies: { input: string; output: string; size: { width: number; height: number } }[];
  video: { ratio?: string; locale: string; resolution: string; watermark: boolean }[];
  carousel: number;
  card: number;
  watermark: number;
  derive: DeriveInput[];
  still: number;
  stillAt: number[];
  mix: MixInput[];
  rendered: string[];
  preview: { spec: unknown; outDir: string; proof?: unknown }[];
}

let calls: Calls;
let root: string;

const LOW_MEMORY = { freeMemoryBytes: 1_700_000_000, cpuCount: 8 };

const touch = async (path: string): Promise<void> => {
  await writeFile(path, 'x');
};

function fakeDeps(): RenderKitDeps {
  return {
    resources: () => LOW_MEMORY,
    makeRenderCopy: async (input, output, size) => {
      calls.copies.push({ input, output, size });
      await touch(output);
    },
    bundle: () => {
      calls.bundle += 1;
      return Promise.resolve('bundle://fake');
    },
    serve: () =>
      Promise.resolve({
        origin: 'http://127.0.0.1:1',
        urlFor: (path) => `http://127.0.0.1:1/${path}`,
        close: () => Promise.resolve(),
      }),
    renderVideo: async ({ props, output, concurrency, offthreadVideoCacheSizeInBytes }) => {
      calls.options.push({
        kind: 'video',
        ...(concurrency === undefined ? {} : { concurrency }),
        ...(offthreadVideoCacheSizeInBytes === undefined
          ? {}
          : { cache: offthreadVideoCacheSizeInBytes }),
        src: props.assets[SAMPLE_ASSET_ID]?.src ?? '',
        width: props.assets[SAMPLE_ASSET_ID]?.width ?? 0,
      });
      calls.video.push({
        ...(props.spec.ratio === undefined ? {} : { ratio: props.spec.ratio }),
        locale: props.spec.locale,
        resolution: props.spec.resolution,
        watermark: props.spec.watermark,
      });
      calls.rendered.push(output);
      await touch(output);
      return { path: output, seconds: 3 };
    },
    renderCarousel: async ({ props, outDir, baseName, offthreadVideoCacheSizeInBytes }) => {
      calls.carousel += 1;
      calls.options.push({
        kind: 'carousel',
        ...(offthreadVideoCacheSizeInBytes === undefined
          ? {}
          : { cache: offthreadVideoCacheSizeInBytes }),
        src: props.assets[SAMPLE_ASSET_ID]?.src ?? '',
      });
      const pages: string[] = [];
      for (let i = 0; i < planCarousel(props.storyboard).length; i += 1) {
        const page = join(
          outDir,
          `${baseName ?? 'carousel'}-${String(i + 1).padStart(2, '0')}.png`,
        );
        await sharp({ create: { width: 108, height: 135, channels: 3, background: '#4f46e5' } })
          .png()
          .toFile(page);
        pages.push(page);
      }
      return { pages, seconds: 2 };
    },
    renderImageCard: async ({ output, offthreadVideoCacheSizeInBytes }) => {
      calls.card += 1;
      calls.options.push({
        kind: 'card',
        ...(offthreadVideoCacheSizeInBytes === undefined
          ? {}
          : { cache: offthreadVideoCacheSizeInBytes }),
      });
      await touch(output);
      return { path: output, seconds: 1 };
    },
    renderWatermark: async ({ output }) => {
      calls.watermark += 1;
      await touch(output);
      return { path: output, seconds: 1 };
    },
    extractStill: async (_input, atMs, output) => {
      calls.still += 1;
      calls.stillAt.push(atMs);
      await touch(output);
      return output;
    },
    deriveClips: async (input) => {
      calls.derive.push(input);
      for (const path of [input.gifPath, input.mp4Path]) {
        if (path !== undefined) {
          await touch(path);
        }
      }
      return { window: { startMs: 0, endMs: 4000 } };
    },
    mixAudio: async (mix) => {
      calls.mix.push(mix);
      await touch(mix.output);
      return { path: mix.output };
    },
    renderPreviewStills: async ({ props, outDir, proof }) => {
      calls.preview.push({ spec: props.spec, outDir, ...(proof === undefined ? {} : { proof }) });
      const path = join(outDir, 'preview-1-hook.png');
      await touch(path);
      return { stills: [{ sceneId: 'hook', frame: 59, path }], seconds: 1 };
    },
    tools: { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' },
  };
}

const none: OutputSelection = {
  videoRatios: [],
  carousel: false,
  imageCardRatios: [],
  gif: false,
  copyPlatforms: [],
  changelog: false,
  newsletter: false,
  locales: ['en'],
};

function input(
  selection: Partial<OutputSelection>,
  overrides: Partial<RenderKitInput> = {},
): RenderKitInput {
  const props = sampleProps();
  return {
    storyboard: props.storyboard,
    brandKit: props.brandKit,
    selection: { ...none, ...selection },
    plan: 'team',
    assets: {
      [SAMPLE_ASSET_ID]: {
        path: join(root, 'rec.mp4'),
        kind: 'recording',
        width: 1280,
        height: 720,
        durationMs: 8000,
      },
    },
    assetRoot: root,
    outDir: join(root, 'out'),
    workDir: join(root, 'work'),
    ...overrides,
  };
}

beforeEach(async () => {
  calls = {
    bundle: 0,
    options: [],
    copies: [],
    video: [],
    carousel: 0,
    card: 0,
    watermark: 0,
    derive: [],
    still: 0,
    stillAt: [],
    mix: [],
    rendered: [],
    preview: [],
  };
  root = await mkdtemp(join(tmpdir(), 'shipreel-kit-'));
});

async function listOut(): Promise<string[]> {
  try {
    return (await readdir(join(root, 'out'))).sort();
  } catch {
    return [];
  }
}

describe('renderKit: only selected formats appear on disk', () => {
  it('16:9 video only → one video and its cover', async () => {
    const result = await renderKit(
      input({ videoRatios: ['16:9'], copyPlatforms: ['x'] }),
      fakeDeps(),
    );
    expect(result.files.map((file) => file.kind)).toEqual(['video', 'thumbnail']);
    const names = await listOut();
    expect(names).toHaveLength(2);
    expect(names.filter((name) => name.startsWith('video-16x9-en-'))).toHaveLength(1);
    expect(names.filter((name) => name.startsWith('cover-16x9-en-'))).toHaveLength(1);
  });

  it('carousel + GIF → pages, one PDF, GIF and silent MP4, and no video', async () => {
    const result = await renderKit(input({ carousel: true, gif: true }), fakeDeps());
    const pages = planCarousel(sampleProps().storyboard).length;
    expect(result.files.filter((file) => file.kind === 'carousel_page')).toHaveLength(pages);
    expect(
      result.files.map((file) => file.kind).filter((kind) => kind !== 'carousel_page'),
    ).toEqual(['carousel_pdf', 'gif', 'silent_mp4']);
    expect(await listOut()).toHaveLength(pages + 3);
    expect(calls.video).toEqual([]);
  });

  it('every visual format in two locales', async () => {
    const result = await renderKit(
      input({
        videoRatios: ['16:9', '9:16', '4:5'],
        carousel: true,
        imageCardRatios: ['16:9', '4:5'],
        gif: true,
        locales: ['en', 'zh-TW'],
      }),
      fakeDeps(),
    );
    const count = (kind: string): number =>
      result.files.filter((file) => file.kind === kind).length;
    expect([
      count('video'),
      count('thumbnail'),
      count('carousel_pdf'),
      count('image_card'),
      count('gif'),
      count('silent_mp4'),
    ]).toEqual([6, 6, 2, 4, 1, 1]);
    expect(calls.bundle).toBe(1);
  });

  it('renders the carousel and image cards first, then the GIF, then each video with its cover (T16)', async () => {
    const order: string[] = [];
    const deps = fakeDeps();
    const result = await renderKit(
      input({
        videoRatios: ['16:9', '9:16'],
        carousel: true,
        imageCardRatios: ['16:9'],
        gif: true,
      }),
      {
        ...deps,
        renderVideo: (options) => {
          order.push(`video ${options.props.spec.ratio ?? ''}`);
          return deps.renderVideo(options);
        },
        renderCarousel: (options) => {
          order.push('carousel');
          return deps.renderCarousel(options);
        },
        renderImageCard: (options) => {
          order.push('card');
          return deps.renderImageCard(options);
        },
        deriveClips: (options, tools) => {
          order.push(options.gifPath === undefined ? 'mp4' : 'gif');
          return deps.deriveClips(options, tools);
        },
        extractStill: (video, atMs, output, options, tools) => {
          order.push(`cover ${/cover-(\w+)-/.exec(output)?.[1] ?? ''}`);
          return deps.extractStill(video, atMs, output, options, tools);
        },
      },
    );
    expect(order).toEqual([
      'carousel',
      'card',
      'gif',
      'mp4',
      'video 16:9',
      'cover 16x9',
      'video 9:16',
      'cover 9x16',
    ]);
    // The GIF's name is known before it renders.
    const gif = result.files.find((file) => file.kind === 'gif');
    expect(gifFileName(input({ gif: true }))).toBe(gif === undefined ? '?' : basename(gif.path));
    expect(gifFileName(input({ carousel: true }))).toBeUndefined();
  });

  it('writes nothing and starts no renderer for a text-only selection', async () => {
    const result = await renderKit(
      input({ copyPlatforms: ['x', 'linkedin'], changelog: true }),
      fakeDeps(),
    );
    expect(result.files).toEqual([]);
    expect(await listOut()).toEqual([]);
    expect(calls.bundle).toBe(0);
  });
});

describe('renderKit: plan, masks and reuse', () => {
  it('free plan → 720p + watermark everywhere, including GIF and silent MP4', async () => {
    await renderKit(input({ videoRatios: ['9:16'], gif: true }, { plan: 'free' }), fakeDeps());
    expect(calls.video).toEqual([
      { ratio: '9:16', locale: 'en', resolution: '720p', watermark: true },
    ]);
    expect(calls.watermark).toBe(1);
    expect(
      calls.derive.every((call) => call.watermarkPng === join(root, 'work', 'watermark.png')),
    ).toBe(true);
    expect(await listOut()).not.toContain('watermark.png');
  });

  it('passes the storyboard masks and the proof moment to the GIF', async () => {
    await renderKit(
      input(
        { gif: true },
        { proof: { assetId: SAMPLE_ASSET_ID, atMs: 3000, box: [0.5, 0.1, 0.3, 0.2] } },
      ),
      fakeDeps(),
    );
    expect(calls.derive[0]).toMatchObject({
      proof: { atMs: 3000, box: [0.5, 0.1, 0.3, 0.2] },
      masks: [[0.8, 0.02, 0.15, 0.05]],
      durationMs: 8000,
    });
    expect(calls.watermark).toBe(0);
    expect(calls.bundle).toBe(0);
  });

  it('reuses every existing output on a second run', async () => {
    const selection = { videoRatios: ['16:9' as const], carousel: true, gif: true };
    await renderKit(input(selection), fakeDeps());
    const before = { ...calls };
    const second = await renderKit(input(selection), fakeDeps());
    expect(second.files.every((file) => file.reused && file.seconds === 0)).toBe(true);
    expect(second.renderSeconds).toBe(0);
    expect(calls.video.length).toBe(before.video.length);
    expect(calls.carousel).toBe(before.carousel);
  });

  it('hashes inputs that change pixels, never served URLs', () => {
    const base = input({ videoRatios: ['16:9'] });
    const spec = {
      kind: 'video' as const,
      ratio: '16:9' as const,
      locale: 'en' as const,
      resolution: '1080p' as const,
      watermark: false,
    };
    expect(outputHash(base, spec)).toBe(
      outputHash({ ...base, assetRoot: '/elsewhere', outDir: '/other' }, spec),
    );
    expect(
      outputHash({ ...base, brandKit: { ...base.brandKit, colors: ['#ff0000'] } }, spec),
    ).not.toBe(outputHash(base, spec));
    expect(outputHash(base, { ...spec, locale: 'zh-TW' })).not.toBe(outputHash(base, spec));
  });

  it('keeps the video hashes of kits made before UX3.1 (pinned)', () => {
    const base = input({ videoRatios: ['16:9'] });
    const spec = {
      kind: 'video' as const,
      ratio: '16:9' as const,
      locale: 'en' as const,
      resolution: '1080p' as const,
      watermark: false,
    };
    // Computed with the UX3 build (commit 7dfb2ae) on the same sample input; Q3 renamed every output once (template
    // 2.1.0: type-on, shape reveals, logo plates, full-bleed crops; UX3 names 44b0494c253d and 1d4e1b103768), and T46
    // once more (template 2.2.0: full-bleed views below the recording, edge-keeping push-ins; Q3 names 875b1998f430 and
    // 224d8da74fd7).
    expect(outputHash(base, spec)).toBe('c775ca03cf5e');
    expect(outputHash(base, { ...spec, ratio: '9:16' })).toBe('bb9a5bd8a333');
    const audio = { music: { path: '/a/track.mp3', offsetMs: 4000 }, click: '/a/click.ogg' };
    const tracked = {
      ...base,
      audio,
      storyboard: {
        ...base.storyboard,
        audio: { musicTrackId: 'holizna-advertisements', sfx: true },
      },
    };
    // Videos with mixed audio were renamed once by Q2.1 (MIX_VERSION 2 joined their hash; UX3 names: 8faacdad2072
    // and 90509a99c3fe), so a video mixed with the pre-Q2 1 s fade is rendered again, not reused; then by Q3 (Q2.1
    // names 4730571adb83 and 7741a7625ceb; MIX_VERSION 3 adds per-effect gain for the changelog whoosh), and by T46's
    // template 2.2.0 (Q3 names 6825a29dab5b and 1369c4f2c6f2).
    expect(MIX_VERSION).toBe(3);
    expect(outputHash({ ...base, audio }, spec)).toBe('8c0d50732e54');
    expect(outputHash(tracked, spec)).toBe('adb50cc3b8bc');
  });

  it('a mix version bump renames only the videos that carry mixed audio (Q2.1)', () => {
    const silent = input({ videoRatios: ['16:9'], carousel: true, gif: true });
    const mixed: RenderKitInput = {
      ...silent,
      audio: { music: { path: '/a/track.mp3', offsetMs: 4000 }, click: '/a/click.ogg' },
    };
    const clicks: RenderKitInput = { ...silent, audio: { click: '/a/click.ogg' } };
    const spec = (
      kind: 'video' | 'thumbnail' | 'carousel' | 'image_card' | 'gif' | 'silent_mp4',
    ) => ({
      kind,
      ratio: kind === 'carousel' ? ('4:5' as const) : ('16:9' as const),
      locale: 'en' as const,
      resolution: '1080p' as const,
      watermark: false,
    });
    const bump = MIX_VERSION + 1;
    expect(outputHash(mixed, spec('video'), bump)).not.toBe(outputHash(mixed, spec('video')));
    expect(outputHash(clicks, spec('video'), bump)).not.toBe(outputHash(clicks, spec('video')));
    // Nothing to mix, nothing renamed.
    expect(outputHash(silent, spec('video'), bump)).toBe(outputHash(silent, spec('video')));
    for (const kind of ['thumbnail', 'carousel', 'image_card', 'gif', 'silent_mp4'] as const) {
      expect(outputHash(mixed, spec(kind), bump), kind).toBe(outputHash(mixed, spec(kind)));
      expect(outputHash(mixed, spec(kind)), kind).toBe(outputHash(silent, spec(kind)));
    }
  });

  it('renders a video mixed before Q2 again instead of reusing its file (Q2.1)', async () => {
    const audio = {
      music: { path: join(root, 'track.mp3'), offsetMs: 4000 },
      click: join(root, 'click.ogg'),
    };
    const kit = input({ videoRatios: ['16:9'] }, { audio });
    // The pre-Q2 render of this video sits in the output folder under its old name: the UX3 hash pinned above (the
    // hash reads only the file names of the track and the click).
    const oldName = 'video-16x9-en-8faacdad2072.mp4';
    await mkdir(join(root, 'out'), { recursive: true });
    await writeFile(join(root, 'out', oldName), Buffer.from('pre-Q2 mix, 1 s fade'));
    const result = await renderKit(kit, fakeDeps());
    const video = result.files.find((file) => file.kind === 'video');
    expect(basename(video?.path ?? '')).not.toBe(oldName);
    expect(video?.reused).toBe(false);
    expect(calls.mix).toHaveLength(1);
    expect(calls.mix[0]?.fadeOutMs).toBe(musicFadeOutMs(kit.storyboard));
  });

  it('a music change renames only the videos: covers, carousel, cards and GIFs keep their hash (UX3.1)', async () => {
    const withTrack = (trackId: string, offsetMs: number): RenderKitInput => {
      const base = input({ videoRatios: ['16:9'], carousel: true, gif: true });
      return {
        ...base,
        storyboard: { ...base.storyboard, audio: { musicTrackId: trackId, sfx: true } },
        audio: { music: { path: `/a/${trackId}.ogg`, offsetMs } },
      };
    };
    const upbeat = withTrack('of-far-different-nature-funky-house', 40_033);
    const calm = withTrack('holizna-advertisements', 81_533);
    const spec = (kind: 'video' | 'thumbnail' | 'carousel' | 'image_card' | 'gif') => ({
      kind,
      ratio: kind === 'carousel' ? ('4:5' as const) : ('16:9' as const),
      locale: 'en' as const,
      resolution: '1080p' as const,
      watermark: false,
    });
    expect(outputHash(calm, spec('video'))).not.toBe(outputHash(upbeat, spec('video')));
    for (const kind of ['thumbnail', 'carousel', 'image_card', 'gif'] as const) {
      expect(outputHash(calm, spec(kind)), kind).toBe(outputHash(upbeat, spec(kind)));
    }
    const first = await renderKit(upbeat, fakeDeps());
    const stills = calls.still;
    const carousels = calls.carousel;
    const derived = calls.derive.length;
    const second = await renderKit(calm, fakeDeps());
    const name = (files: typeof first.files, kind: string): string | undefined =>
      files.find((file) => file.kind === kind)?.path;
    expect(name(second.files, 'video')).not.toBe(name(first.files, 'video'));
    for (const kind of ['thumbnail', 'carousel_pdf', 'gif'] as const) {
      expect(name(second.files, kind), kind).toBe(name(first.files, kind));
      expect(second.files.find((file) => file.kind === kind)?.reused, kind).toBe(true);
    }
    expect(calls.still).toBe(stills);
    expect(calls.carousel).toBe(carousels);
    expect(calls.derive.length).toBe(derived);
  });

  it.each(['varied', 'fewer'] as const)(
    '%s transitions rename only the videos, the same way every time; stills keep their hash (Q2)',
    async (level) => {
      const standard = input({ videoRatios: ['16:9'], carousel: true, gif: true });
      const saved = withTransitions(standard.storyboard, level);
      const plan = planMotion(saved);
      const changed: RenderKitInput = {
        ...standard,
        storyboard: saved,
        videoStoryboard: plan.storyboard,
      };
      const again: RenderKitInput = {
        ...standard,
        storyboard: withTransitions(standard.storyboard, level),
        videoStoryboard: planMotion(withTransitions(standard.storyboard, level)).storyboard,
      };
      const spec = (kind: 'video' | 'thumbnail' | 'carousel' | 'gif') => ({
        kind,
        ratio: kind === 'carousel' ? ('4:5' as const) : ('16:9' as const),
        locale: 'en' as const,
        resolution: '1080p' as const,
        watermark: false,
      });
      // A default plan is the storyboard itself: the hash pinned before Q2 (the UX3.1 standard motion).
      expect(planMotion(standard.storyboard).storyboard).toBe(standard.storyboard);
      expect(
        outputHash(
          { ...standard, videoStoryboard: planMotion(standard.storyboard).storyboard },
          spec('video'),
        ),
      ).toBe('c775ca03cf5e');
      expect(outputHash(changed, spec('video'))).not.toBe(outputHash(standard, spec('video')));
      expect(outputHash(again, spec('video'))).toBe(outputHash(changed, spec('video')));
      for (const kind of ['thumbnail', 'carousel', 'gif'] as const) {
        expect(outputHash(changed, spec(kind)), kind).toBe(outputHash(standard, spec(kind)));
      }
      // Rendering the level after the default: one new video, the cover, carousel and GIF reused as they are.
      const first = await renderKit(standard, fakeDeps());
      const videos = calls.video.length;
      const stills = calls.still;
      const second = await renderKit(changed, fakeDeps());
      expect(calls.video.length).toBe(videos + 1);
      expect(calls.still).toBe(stills);
      for (const kind of ['thumbnail', 'carousel_pdf', 'gif'] as const) {
        const before = first.files.find((file) => file.kind === kind);
        const after = second.files.find((file) => file.kind === kind);
        expect(after?.path, kind).toBe(before?.path);
        expect(after?.reused, kind).toBe(true);
      }
      // And the same render again is a reuse.
      const third = await renderKit(again, fakeDeps());
      expect(third.files.every((file) => file.reused)).toBe(true);
    },
  );

  it('identifies a local logo by its content, so a replaced file re-renders (UX1 Step 4)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-logo-'));
    const logo = join(dir, 'logo.png');
    await writeFile(logo, Buffer.from('logo-one'));
    const base = input({ videoRatios: ['16:9'] });
    const spec = {
      kind: 'video' as const,
      ratio: '16:9' as const,
      locale: 'en' as const,
      resolution: '1080p' as const,
      watermark: false,
    };
    const withLogo = {
      ...base,
      brandKit: { ...base.brandKit, logoUrl: pathToFileURL(logo).toString() },
    };
    const first = outputHash(withLogo, spec);
    expect(first).not.toBe(outputHash(base, spec));
    expect(outputHash(withLogo, spec)).toBe(first);
    await writeFile(logo, Buffer.from('logo-two'));
    expect(outputHash(withLogo, spec)).not.toBe(first);
    // Same bytes under another name: the same output.
    const copy = join(dir, 'other.png');
    await writeFile(copy, Buffer.from('logo-two'));
    expect(
      outputHash(
        { ...base, brandKit: { ...base.brandKit, logoUrl: pathToFileURL(copy).toString() } },
        spec,
      ),
    ).toBe(outputHash(withLogo, spec));
  });

  it('mixes music and a click on each showcase cut into a silently rendered video', async () => {
    const audio = {
      music: { path: join(root, 'track.mp3'), offsetMs: 4000 },
      click: join(root, 'click.ogg'),
    };
    const kit = input({ videoRatios: ['16:9'] }, { audio });
    const result = await renderKit(kit, fakeDeps());
    const video = result.files.find((file) => file.kind === 'video');
    // Remotion renders a silent copy in the work folder; the mix writes the deliverable.
    expect(calls.rendered[0]).toBe(join(root, 'work', `silent-${basename(video?.path ?? '')}`));
    expect(calls.mix).toEqual([
      {
        video: calls.rendered[0],
        output: video?.path,
        durationMs: 12_000,
        music: audio.music,
        // The sample's one showcase starts at frame 60 = 2 s.
        sfx: [{ path: audio.click, atMs: 2000 }],
        // The music fades out over the CTA scene (Q2).
        fadeOutMs: musicFadeOutMs(kit.storyboard),
      },
    ]);
    expect(musicFadeOutMs(kit.storyboard)).toBeGreaterThanOrEqual(2500);
    expect(await listOut()).not.toContain(`silent-${basename(video?.path ?? '')}`);
  });

  it('renders straight to the output without audio, and hashes the music into the video name', async () => {
    await renderKit(input({ videoRatios: ['16:9'] }), fakeDeps());
    expect(calls.mix).toEqual([]);
    expect(calls.rendered[0]?.startsWith(join(root, 'out'))).toBe(true);
    const spec = {
      kind: 'video' as const,
      ratio: '16:9' as const,
      locale: 'en' as const,
      resolution: '1080p' as const,
      watermark: false,
    };
    const base = input({ videoRatios: ['16:9'] });
    const withMusic = { ...base, audio: { music: { path: '/a/track.mp3', offsetMs: 4000 } } };
    expect(outputHash(withMusic, spec)).not.toBe(outputHash(base, spec));
    expect(
      outputHash(
        { ...withMusic, audio: { music: { path: '/a/track.mp3', offsetMs: 5000 } } },
        spec,
      ),
    ).not.toBe(outputHash(withMusic, spec));
    // Stills do not depend on audio.
    const card = { ...spec, kind: 'image_card' as const };
    expect(outputHash(withMusic, card)).toBe(outputHash(base, card));
  });

  it('cuts the cover at the proof showcase still and starts the GIF on the settled frame', async () => {
    const props = sampleProps();
    const storyboard = {
      ...props.storyboard,
      scenes: props.storyboard.scenes.map((scene) =>
        scene.kind === 'showcase' ? { ...scene, still: { atMs: 3000 } } : scene,
      ),
    };
    await renderKit(
      input(
        { videoRatios: ['16:9'], gif: true },
        { storyboard, proof: { assetId: SAMPLE_ASSET_ID, atMs: 2500, startMs: 1800 } },
      ),
      fakeDeps(),
    );
    // Frame 120 (showcase from 60 + 60 frames into the clip) = 4 s.
    expect(calls.stillAt).toEqual([4000]);
    expect(calls.derive[0]?.proof).toMatchObject({ atMs: 2500, startMs: 1800 });
  });

  it('renders the four preview stills for the first selected ratio (PRD F-7 order) in the primary locale', async () => {
    const base = input(
      { videoRatios: ['9:16', '16:9'], locales: ['zh-TW', 'en'] },
      { proof: { assetId: SAMPLE_ASSET_ID, atMs: 2000 }, plan: 'free' },
    );
    const result = await renderKitPreview({ ...base, outDir: join(root, 'preview') }, fakeDeps());
    expect(result.stills).toHaveLength(1);
    expect(calls.preview[0]).toEqual({
      spec: { kind: 'video', ratio: '16:9', locale: 'zh-TW', resolution: '720p', watermark: true },
      outDir: join(root, 'preview'),
      proof: { assetId: SAMPLE_ASSET_ID, atMs: 2000 },
    });
  });

  it('refuses a GIF for a screenshot-only kit', async () => {
    const shots = input(
      { gif: true },
      {
        assets: {
          [SAMPLE_ASSET_ID]: {
            path: join(root, 'shot.png'),
            kind: 'screenshot',
            width: 1440,
            height: 900,
            durationMs: 0,
          },
        },
      },
    );
    await expect(renderKit(shots, fakeDeps())).rejects.toBeInstanceOf(RenderKitError);
  });
});

describe('renderKit: low-memory settings, render copies and the compositor retry', () => {
  const FRAME_ERROR =
    'Compositor error: No frame found at position 15872 for source C:\\Temp\\1.mp4 (original source = http://127.0.0.1:1/rec.mp4).';
  const wide = (): Partial<RenderKitInput> => ({
    assets: {
      [SAMPLE_ASSET_ID]: {
        path: join(root, 'rec.mp4'),
        kind: 'recording',
        width: 3840,
        height: 2160,
        durationMs: 8000,
      },
    },
  });
  const exists = (path: string): Promise<boolean> =>
    access(path).then(
      () => true,
      () => false,
    );

  it('passes the settings chosen from free memory to every Remotion render and reports them', async () => {
    const result = await renderKit(
      input({ videoRatios: ['16:9'], carousel: true, imageCardRatios: ['4:5'] }),
      fakeDeps(),
    );
    const cache = 425_000_000;
    expect(
      calls.options.map((call) => ({
        kind: call.kind,
        concurrency: call.concurrency,
        cache: call.cache,
      })),
    ).toEqual([
      { kind: 'carousel', concurrency: undefined, cache },
      { kind: 'card', concurrency: undefined, cache },
      { kind: 'video', concurrency: 1, cache },
    ]);
    expect(result.run).toEqual({
      ...LOW_MEMORY,
      concurrency: 1,
      offthreadVideoCacheSizeInBytes: cache,
      renderCopies: [],
      retries: [],
    });
  });

  it('renders videos from a downscaled copy of a wide recording; stills keep the original', async () => {
    const result = await renderKit(
      input({ videoRatios: ['16:9'], carousel: true }, wide()),
      fakeDeps(),
    );
    expect(calls.copies).toHaveLength(1);
    const copy = calls.copies[0];
    expect(copy?.input).toBe(join(root, 'rec.mp4'));
    expect(copy?.size).toEqual({ width: 1920, height: 1080 });
    expect(copy?.output.startsWith(root)).toBe(true);
    const video = calls.options.find((call) => call.kind === 'video');
    const carousel = calls.options.find((call) => call.kind === 'carousel');
    expect(video?.src).toBe(`http://127.0.0.1:1/${copy?.output ?? ''}`);
    expect(video?.width).toBe(3840);
    expect(carousel?.src).toBe(`http://127.0.0.1:1/${join(root, 'rec.mp4')}`);
    expect(result.run.renderCopies).toEqual([
      {
        assetId: SAMPLE_ASSET_ID,
        width: 1920,
        height: 1080,
        sourceWidth: 3840,
        sourceHeight: 2160,
      },
    ]);
  });

  it('makes no copy when the recording fits the output or no video is rendered', async () => {
    await renderKit(input({ videoRatios: ['16:9', '9:16'] }), fakeDeps());
    await renderKit(input({ carousel: true }, wide()), fakeDeps());
    expect(calls.copies).toEqual([]);
  });

  it('retries a video once with concurrency 1 after a compositor frame error, from a clean file', async () => {
    const deps = fakeDeps();
    let attempt = 0;
    const leftovers: boolean[] = [];
    const renderVideo: RenderKitDeps['renderVideo'] = async (options) => {
      attempt += 1;
      leftovers.push(await exists(options.output));
      if (attempt === 1) {
        await touch(options.output);
        throw new Error(`${FRAME_ERROR}\n   0: std::backtrace::Backtrace::force_capture`);
      }
      return deps.renderVideo(options);
    };
    const result = await renderKit(input({ videoRatios: ['16:9'] }), { ...deps, renderVideo });
    expect(attempt).toBe(2);
    expect(leftovers).toEqual([false, false]);
    expect(calls.options.map((call) => call.concurrency)).toEqual([1]);
    expect(result.files.map((file) => file.kind)).toEqual(['video', 'thumbnail']);
    expect(result.run.retries).toHaveLength(1);
    expect(result.run.retries[0]?.file).toMatch(/^video-16x9-en-[0-9a-f]{12}\.mp4$/);
    expect(result.run.retries[0]?.error).toBe(FRAME_ERROR);
  });

  it('asks the retry for one tab even when memory allowed more', async () => {
    const deps: RenderKitDeps = {
      ...fakeDeps(),
      resources: () => ({ freeMemoryBytes: 16 * 1024 ** 3, cpuCount: 8 }),
    };
    const seen: (number | undefined)[] = [];
    const renderVideo: RenderKitDeps['renderVideo'] = async (options) => {
      seen.push(options.concurrency);
      if (seen.length === 1) {
        throw new Error(FRAME_ERROR);
      }
      return deps.renderVideo(options);
    };
    await renderKit(input({ videoRatios: ['16:9'] }), { ...deps, renderVideo });
    expect(seen).toEqual([4, 1]);
  });

  it('retries carousel pages once after a compositor frame error', async () => {
    const deps = fakeDeps();
    let attempt = 0;
    const renderCarousel: RenderKitDeps['renderCarousel'] = async (options) => {
      attempt += 1;
      if (attempt === 1) {
        throw new Error(FRAME_ERROR);
      }
      return deps.renderCarousel(options);
    };
    const result = await renderKit(input({ carousel: true }), { ...deps, renderCarousel });
    expect(attempt).toBe(2);
    expect(result.run.retries).toHaveLength(1);
  });

  it('fails when the retry fails too, leaving no partial file', async () => {
    let attempts = 0;
    let output = '';
    await expect(
      renderKit(input({ videoRatios: ['16:9'] }), {
        ...fakeDeps(),
        renderVideo: async (options) => {
          attempts += 1;
          output = options.output;
          await touch(options.output);
          throw new Error(FRAME_ERROR);
        },
      }),
    ).rejects.toThrow('No frame found');
    expect(attempts).toBe(2);
    expect(await exists(output)).toBe(false);
  });

  it('never retries other errors', async () => {
    let attempts = 0;
    await expect(
      renderKit(input({ videoRatios: ['16:9'] }), {
        ...fakeDeps(),
        renderVideo: () => {
          attempts += 1;
          return Promise.reject(new Error('ENOSPC: no space left on device'));
        },
      }),
    ).rejects.toThrow('ENOSPC');
    expect(attempts).toBe(1);
  });
});

describe('buildCarouselPdf', () => {
  it('joins the pages into one PDF in order', async () => {
    const pages: string[] = [];
    for (const [i, color] of ['#ff0000', '#00ff00', '#0000ff'].entries()) {
      const page = join(root, `p${String(i)}.png`);
      await sharp({ create: { width: 1080, height: 1350, channels: 3, background: color } })
        .png()
        .toFile(page);
      pages.push(page);
    }
    const output = join(root, 'carousel.pdf');
    await buildCarouselPdf(pages, output);
    const pdf = await PDFDocument.load(await readFile(output));
    expect(pdf.getPageCount()).toBe(3);
    expect(pdf.getPage(0).getSize()).toEqual({ width: 1080, height: 1350 });
  });
});
