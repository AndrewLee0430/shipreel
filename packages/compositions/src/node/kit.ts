import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { MIX_VERSION, mixVideoAudio, WHOOSH_GAIN } from '@shipreel/audio';
import type { MediaTools } from '@shipreel/media';
import { DEFAULT_TOOLS, deriveClips, extractStill, makeRenderCopy } from '@shipreel/media';
import type {
  Box,
  BrandKit,
  CompositionProps,
  OutputSelection,
  OutputSpec,
  PlanId,
  RenderAssets,
  RenderedFile,
  RenderRun,
  Resolution,
  Storyboard,
} from '@shipreel/schema';
import {
  canonicalJson,
  expandOutputSelection,
  RATIO_ORDER,
  renderQualityForPlan,
} from '@shipreel/schema';
import { PDFDocument } from 'pdf-lib';

import { planCarousel } from '../carousel.js';
import { videoForRatio } from '../changelog.js';
import { coverFrame, framesToMs, musicFadeOutMs, sceneTimings, totalFrames } from '../timeline.js';
import type { AssetServer } from './asset-server.js';
import { serveFiles } from './asset-server.js';
import {
  bundleCompositions,
  renderCarousel,
  renderImageCard,
  renderPreviewStills,
  renderVideo,
  renderWatermark,
} from './render.js';
import type { SystemResources } from './settings.js';
import {
  chooseRenderSettings,
  isCompositorFrameError,
  renderCopyPlan,
  systemResources,
} from './settings.js';

// The render step (ARCHITECTURE §5 step 7): OutputSelection → OutputSpecs → files. Remotion renders videos,
// carousel pages and image cards; ffmpeg cuts covers, GIFs and silent MP4s (§8); pdf-lib joins the carousel.
// Only selected formats are written. Files are named by a hash of everything that changes their pixels and
// are reused when that file already exists. Remotion's concurrency and frame cache follow free memory;
// videos decode a downscaled copy of recordings wider than the output; a compositor frame error retries
// that output once with one tab (PRD F-7). Videos render silent; ffmpeg then mixes in the aligned music and a click
// on each showcase cut (ARCHITECTURE §8 v1.6 audio). The cover is the proof showcase's key still.
// T16 (ARCHITECTURE §5 提早顯示): the carousel and image cards render first, then the GIF and silent MP4, then each
// video followed by its cover, so the stills exist before any video; the GIF's name is known before it renders.

export interface KitAsset {
  /** Local file (normalized recording or screenshot) under `assetRoot`. */
  readonly path: string;
  readonly kind: 'recording' | 'screenshot';
  readonly width: number;
  readonly height: number;
  readonly durationMs: number;
}

export interface RenderKitInput {
  readonly storyboard: Storyboard;
  /**
   * What the videos render and hash: the transition-level plan (`planMotion`, Q2). Defaults to `storyboard`; a default
   * kit passes the storyboard itself. Stills always use `storyboard`.
   */
  readonly videoStoryboard?: Storyboard;
  /** `logoUrl` may be a `file:` URL under `assetRoot`; it is served to the renderer. */
  readonly brandKit: BrandKit;
  readonly selection: OutputSelection;
  readonly plan: PlanId;
  readonly assets: Readonly<Record<string, KitAsset>>;
  /** Directory that contains every asset and the logo (served on 127.0.0.1 during the render). */
  readonly assetRoot: string;
  /**
   * The proof moment: GIF and silent MP4 are cut around it (falls back to the first footage scene), starting at
   * `startMs` when given (a settled frame); the cover shows its showcase.
   */
  readonly proof?: {
    readonly assetId: string;
    readonly atMs: number;
    readonly box?: Box;
    readonly startMs?: number;
  };
  /**
   * Audio mixed into videos: the storyboard's music from its aligned offset, the click for showcase cuts and the
   * whoosh for changelog chapter cuts (Q3).
   */
  readonly audio?: {
    readonly music?: { readonly path: string; readonly offsetMs: number };
    readonly click?: string;
    readonly whoosh?: string;
  };
  readonly outDir: string;
  /** Scratch space for intermediate files (watermark overlay). Never an output directory. */
  readonly workDir: string;
}

export interface RenderKitDeps {
  readonly bundle: () => Promise<string>;
  readonly serve: (root: string) => Promise<AssetServer>;
  readonly renderVideo: typeof renderVideo;
  readonly renderCarousel: typeof renderCarousel;
  readonly renderImageCard: typeof renderImageCard;
  readonly renderWatermark: typeof renderWatermark;
  readonly renderPreviewStills: typeof renderPreviewStills;
  readonly extractStill: typeof extractStill;
  readonly deriveClips: typeof deriveClips;
  readonly makeRenderCopy: typeof makeRenderCopy;
  readonly mixAudio: typeof mixVideoAudio;
  /** Free memory and CPU threads, read once per render step. */
  readonly resources: () => SystemResources;
  readonly tools: MediaTools;
}

export const DEFAULT_RENDER_DEPS: RenderKitDeps = {
  makeRenderCopy,
  mixAudio: mixVideoAudio,
  resources: systemResources,
  bundle: bundleCompositions,
  serve: serveFiles,
  renderVideo,
  renderCarousel,
  renderImageCard,
  renderWatermark,
  renderPreviewStills,
  extractStill,
  deriveClips,
  tools: DEFAULT_TOOLS,
};

export class RenderKitError extends Error {
  override readonly name = 'RenderKitError';
}

export interface RenderKitResult {
  readonly files: readonly RenderedFile[];
  /** Total time spent rendering and encoding (reused files count 0). */
  readonly renderSeconds: number;
  /** Memory seen, settings chosen, render copies made and outputs retried (saved in the step JSON). */
  readonly run: RenderRun;
}

const ratioTag = (spec: OutputSpec): string => (spec.ratio ?? 'source').replace(':', 'x');

/** A local logo is identified by its content, so replacing the file with a same-named one re-renders. */
function logoIdentity(logoUrl: string | undefined): string | null {
  if (logoUrl === undefined) {
    return null;
  }
  if (!logoUrl.startsWith('file:')) {
    return basename(logoUrl);
  }
  try {
    return createHash('sha256')
      .update(readFileSync(fileURLToPath(logoUrl)))
      .digest('hex')
      .slice(0, 16);
  } catch {
    return basename(logoUrl);
  }
}

/**
 * The storyboard as a still sees it: covers, carousel pages, image cards, GIFs and silent MP4s never hear the music,
 * and the transition level leaves their pixels alone (every level keeps the cover frame as it is), so a music or
 * transition change keeps their files and names (UX3.1 "render-only edits re-render videos only").
 */
export function stillStoryboard(storyboard: Storyboard): Storyboard {
  if (storyboard.audio === undefined && storyboard.transitions === undefined) {
    return storyboard;
  }
  const rest = { ...storyboard };
  delete rest.audio;
  delete rest.transitions;
  return rest;
}

/**
 * Hash of everything that changes an output's pixels or sound; served URLs and ports are left out. Videos hash the
 * whole storyboard and their audio, with the mix recipe version (`mixVersion`, default MIX_VERSION; a parameter only
 * so tests can bump it) when they carry mixed audio; every other output hashes the storyboard without its audio.
 */
export function outputHash(
  input: RenderKitInput,
  spec: OutputSpec,
  mixVersion: number = MIX_VERSION,
): string {
  const { logoUrl, ...brand } = input.brandKit;
  const assets = Object.fromEntries(
    Object.entries(input.assets).map(([id, asset]) => [
      id,
      {
        kind: asset.kind,
        width: asset.width,
        height: asset.height,
        durationMs: asset.durationMs,
        file: basename(asset.path),
      },
    ]),
  );
  const material = {
    storyboard:
      spec.kind === 'video'
        ? (input.videoStoryboard ?? input.storyboard)
        : stillStoryboard(input.storyboard),
    templateVersion: input.storyboard.templateVersion,
    spec,
    brand: { ...brand, logo: logoIdentity(logoUrl) },
    assets,
    audio:
      spec.kind === 'video' && input.audio !== undefined
        ? {
            music:
              input.audio.music === undefined
                ? null
                : { file: basename(input.audio.music.path), offsetMs: input.audio.music.offsetMs },
            click: input.audio.click === undefined ? null : basename(input.audio.click),
            ...(input.audio.whoosh === undefined ? {} : { whoosh: basename(input.audio.whoosh) }),
            // How the audio was mixed: a mix change renames the videos that carry mixed audio, nothing else.
            ...(input.audio.music === undefined && input.audio.click === undefined
              ? {}
              : { mix: mixVersion }),
          }
        : null,
    proof:
      spec.kind === 'thumbnail' || spec.kind === 'gif' || spec.kind === 'silent_mp4'
        ? (input.proof ?? null)
        : null,
  };
  return createHash('sha256').update(canonicalJson(material)).digest('hex').slice(0, 12);
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function bytes(path: string): Promise<number> {
  return (await stat(path)).size;
}

const STILL_ORDER: Partial<Record<OutputSpec['kind'], number>> = {
  carousel: 0,
  image_card: 1,
  gif: 2,
  silent_mp4: 3,
};

/**
 * The order outputs render in (T16): carousel pages and image cards, then the GIF and silent MP4 (ffmpeg, seconds),
 * then each video with its cover right after it (a cover is cut from its video).
 */
export function renderOrder(specs: readonly OutputSpec[]): OutputSpec[] {
  const stills = specs
    .filter((spec) => STILL_ORDER[spec.kind] !== undefined)
    .sort((a, b) => (STILL_ORDER[a.kind] ?? 0) - (STILL_ORDER[b.kind] ?? 0));
  const covers = specs.filter((spec) => spec.kind === 'thumbnail');
  const videos = specs
    .filter((spec) => spec.kind === 'video')
    .flatMap((video) => [
      video,
      ...covers.filter((cover) => cover.ratio === video.ratio && cover.locale === video.locale),
    ]);
  return [...stills, ...videos];
}

/** The file name of a GIF or silent MP4 clip. */
const clipName = (spec: OutputSpec, hash: string): string =>
  `clip-${hash}.${spec.kind === 'gif' ? 'gif' : 'mp4'}`;

/**
 * The GIF's file name before it renders (its output hash), so the changelog and newsletter can embed it while the
 * render runs (T16). Undefined when the selection has no GIF.
 */
export function gifFileName(input: RenderKitInput): string | undefined {
  const spec = expandOutputSelection(input.selection, input.plan).find(
    (candidate) => candidate.kind === 'gif',
  );
  return spec === undefined ? undefined : clipName(spec, outputHash(input, spec));
}

/** Carousel PDF from the page PNGs, in page order, one PNG per page at its pixel size. */
export async function buildCarouselPdf(pages: readonly string[], output: string): Promise<void> {
  const pdf = await PDFDocument.create();
  for (const page of pages) {
    const png = await pdf.embedPng(await readFile(page));
    const sheet = pdf.addPage([png.width, png.height]);
    sheet.drawImage(png, { x: 0, y: 0, width: png.width, height: png.height });
  }
  await writeFile(output, await pdf.save());
}

function masksFor(storyboard: Storyboard, assetId: string): Box[] {
  const seen = new Set<string>();
  const masks: Box[] = [];
  for (const scene of storyboard.scenes) {
    if (scene.source?.assetId !== assetId) {
      continue;
    }
    for (const mask of scene.masks ?? []) {
      const key = mask.join(',');
      if (!seen.has(key)) {
        seen.add(key);
        masks.push(mask);
      }
    }
  }
  return masks;
}

/** The asset manifest and brand kit as the renderer sees them: local files served on 127.0.0.1. */
function servedInputs(
  input: Pick<RenderKitInput, 'assets' | 'brandKit'>,
  server: AssetServer | undefined,
): { assets: RenderAssets; brandKit: BrandKit } {
  const assets: RenderAssets = {};
  if (server !== undefined) {
    for (const [id, asset] of Object.entries(input.assets)) {
      assets[id] = {
        kind: asset.kind,
        src: server.urlFor(asset.path),
        width: asset.width,
        height: asset.height,
        durationMs: asset.durationMs,
      };
    }
  }
  const logoUrl =
    input.brandKit.logoUrl !== undefined &&
    input.brandKit.logoUrl.startsWith('file:') &&
    server !== undefined
      ? server.urlFor(fileURLToPath(input.brandKit.logoUrl))
      : input.brandKit.logoUrl;
  return { assets, brandKit: { ...input.brandKit, ...(logoUrl === undefined ? {} : { logoUrl }) } };
}

/**
 * The four key stills shown before render (PRD F-5 v1.7), for the first selected video ratio (16:9 when no video is
 * selected) in the primary locale, from the same composition and props the render step uses.
 */
export async function renderKitPreview(
  input: Pick<
    RenderKitInput,
    'storyboard' | 'brandKit' | 'selection' | 'plan' | 'assets' | 'assetRoot' | 'proof'
  > & { readonly outDir: string },
  deps: RenderKitDeps = DEFAULT_RENDER_DEPS,
): Promise<{ stills: { sceneId: string; frame: number; path: string }[]; seconds: number }> {
  const settings = chooseRenderSettings(deps.resources());
  const server = await deps.serve(input.assetRoot);
  try {
    const serveUrl = await deps.bundle();
    const { assets, brandKit } = servedInputs(input, server);
    const [locale] = input.selection.locales;
    const ratio =
      RATIO_ORDER.find((candidate) => input.selection.videoRatios.includes(candidate)) ?? '16:9';
    const spec: OutputSpec = {
      kind: 'video',
      ratio,
      locale: locale ?? 'en',
      ...renderQualityForPlan(input.plan),
    };
    await mkdir(input.outDir, { recursive: true });
    return await deps.renderPreviewStills({
      serveUrl,
      props: { storyboard: input.storyboard, brandKit, spec, assets },
      outDir: input.outDir,
      ...(input.proof === undefined ? {} : { proof: input.proof }),
      offthreadVideoCacheSizeInBytes: settings.offthreadVideoCacheSizeInBytes,
    });
  } finally {
    await server.close();
  }
}

/** Changelog chapter cuts (ms from the video start), where the mix plays a soft whoosh (Q3). */
export function whooshTimes(storyboard: Storyboard): number[] {
  return sceneTimings(storyboard)
    .filter((timing) => timing.scene.kind === 'chapter' && timing.from > 0)
    .map((timing) => framesToMs(timing.from));
}

/** Showcase cuts (ms from the video start), where the mix plays a click. */
export function clickTimes(storyboard: Storyboard): number[] {
  return sceneTimings(storyboard)
    .filter((timing) => timing.scene.kind === 'showcase' && timing.from > 0)
    .map((timing) => framesToMs(timing.from));
}

function proofFor(input: RenderKitInput): {
  assetId: string;
  atMs: number;
  box?: Box;
  startMs?: number;
} {
  if (input.proof !== undefined) {
    return input.proof;
  }
  const scene = input.storyboard.scenes.find(
    (s) => s.kind === 'showcase' && s.source !== undefined,
  );
  if (scene?.source === undefined) {
    throw new RenderKitError('A GIF needs a footage scene or a proof moment');
  }
  const box = scene.zoom?.keyframes[scene.zoom.keyframes.length - 1]?.box;
  return {
    assetId: scene.source.assetId,
    atMs: scene.source.startMs + 1000,
    ...(box === undefined ? {} : { box }),
  };
}

export async function renderKit(
  input: RenderKitInput,
  deps: RenderKitDeps = DEFAULT_RENDER_DEPS,
): Promise<RenderKitResult> {
  const specs = renderOrder(expandOutputSelection(input.selection, input.plan));
  const files: RenderedFile[] = [];
  const resources = deps.resources();
  const settings = chooseRenderSettings(resources);
  const renderCopies: RenderRun['renderCopies'] = [];
  const retries: RenderRun['retries'] = [];
  const run: RenderRun = { ...resources, ...settings, renderCopies, retries };
  if (specs.length === 0) {
    return { files, renderSeconds: 0, run };
  }
  await mkdir(input.outDir, { recursive: true });
  await mkdir(input.workDir, { recursive: true });

  const needsRemotion = specs.some(
    (spec) =>
      spec.kind === 'video' ||
      spec.kind === 'carousel' ||
      spec.kind === 'image_card' ||
      ((spec.kind === 'gif' || spec.kind === 'silent_mp4') && spec.watermark),
  );
  let server: AssetServer | undefined;
  let serveUrl: string | undefined;
  try {
    if (needsRemotion) {
      server = await deps.serve(input.assetRoot);
      serveUrl = await deps.bundle();
    }
    const { assets, brandKit } = servedInputs(input, server);
    const videoBoard = input.videoStoryboard ?? input.storyboard;
    const props = (
      spec: OutputSpec,
      footage: RenderAssets = assets,
      storyboard: Storyboard = input.storyboard,
    ): CompositionProps => ({
      storyboard,
      brandKit,
      spec,
      assets: footage,
    });
    // Videos at a resolution share one manifest whose wide recordings point at a downscaled copy (made on
    // first use, under assetRoot so it is served). Width and height stay the original's, so layout, zoom
    // and masks match the stills.
    const videoAssets = new Map<Resolution, RenderAssets>();
    const assetsForVideo = async (resolution: Resolution): Promise<RenderAssets> => {
      const made = videoAssets.get(resolution);
      if (made !== undefined) {
        return made;
      }
      const footage: RenderAssets = { ...assets };
      for (const [id, size] of Object.entries(renderCopyPlan(input.assets, resolution))) {
        const asset = input.assets[id];
        const served = assets[id];
        if (asset === undefined || served === undefined || server === undefined) {
          continue;
        }
        const path = join(
          input.assetRoot,
          'render-copies',
          `${id}-${String(size.width)}x${String(size.height)}.mp4`,
        );
        await mkdir(dirname(path), { recursive: true });
        await deps.makeRenderCopy(asset.path, path, size, deps.tools);
        footage[id] = { ...served, src: server.urlFor(path) };
        renderCopies.push({
          assetId: id,
          ...size,
          sourceWidth: asset.width,
          sourceHeight: asset.height,
        });
      }
      videoAssets.set(resolution, footage);
      return footage;
    };
    const cache = { offthreadVideoCacheSizeInBytes: settings.offthreadVideoCacheSizeInBytes };
    /** Runs one Remotion output; after a compositor frame error, deletes its files and retries once with one tab. */
    const withRetry = async <T>(
      label: string,
      outputs: readonly string[],
      render: (concurrency: number) => Promise<T>,
    ): Promise<T> => {
      const clean = (): Promise<unknown> =>
        Promise.all(outputs.map((path) => rm(path, { force: true })));
      try {
        return await render(settings.concurrency);
      } catch (error) {
        await clean();
        if (!isCompositorFrameError(error)) {
          throw error;
        }
        retries.push({
          file: label,
          error: (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? '',
        });
        try {
          return await render(1);
        } catch (second) {
          await clean();
          throw second;
        }
      }
    };

    const videos = new Map<string, string>();
    let watermarkPng: string | undefined;
    for (const spec of specs) {
      const hash = outputHash(input, spec);
      const record = async (
        kind: RenderedFile['kind'],
        path: string,
        seconds: number,
        reused: boolean,
      ): Promise<void> => {
        files.push({ kind, spec, path, bytes: await bytes(path), seconds, reused, hash });
      };
      const requireServe = (): string => {
        if (serveUrl === undefined) {
          throw new RenderKitError('renderer was not started');
        }
        return serveUrl;
      };
      switch (spec.kind) {
        case 'video': {
          const path = join(input.outDir, `video-${ratioTag(spec)}-${spec.locale}-${hash}.mp4`);
          videos.set(`${ratioTag(spec)}:${spec.locale}`, path);
          if (await exists(path)) {
            await record('video', path, 0, true);
          } else {
            const footage = await assetsForVideo(spec.resolution);
            // Changelog 9:16 and 4:5 condense to ≤ 30 s (Q3); every other video renders the plan as it is.
            const board = videoForRatio(videoBoard, spec.ratio ?? '16:9');
            const audio = input.audio;
            const click = audio?.click;
            const whoosh = audio?.whoosh;
            const effects = [
              ...(click === undefined
                ? []
                : clickTimes(board).map((atMs) => ({ path: click, atMs }))),
              ...(whoosh === undefined
                ? []
                : whooshTimes(board).map((atMs) => ({ path: whoosh, atMs, gain: WHOOSH_GAIN }))),
            ].sort((a, b) => a.atMs - b.atMs);
            const mixing = audio !== undefined && (audio.music !== undefined || effects.length > 0);
            const silent = mixing ? join(input.workDir, `silent-${basename(path)}`) : path;
            const result = await withRetry(basename(path), [silent], (concurrency) =>
              deps.renderVideo({
                serveUrl: requireServe(),
                props: props(spec, footage, board),
                output: silent,
                concurrency,
                ...cache,
              }),
            );
            let seconds = result.seconds;
            if (mixing) {
              const started = performance.now();
              await deps.mixAudio(
                {
                  video: silent,
                  output: path,
                  durationMs: framesToMs(totalFrames(board)),
                  ...(audio.music === undefined ? {} : { music: audio.music }),
                  sfx: effects,
                  // The music fades out over the CTA scene, to silence on the last frame (Q2).
                  fadeOutMs: musicFadeOutMs(board),
                },
                deps.tools,
              );
              await rm(silent, { force: true });
              seconds += (performance.now() - started) / 1000;
            }
            await record('video', path, Math.round(seconds * 100) / 100, false);
          }
          break;
        }
        case 'thumbnail': {
          const path = join(input.outDir, `cover-${ratioTag(spec)}-${spec.locale}-${hash}.png`);
          if (await exists(path)) {
            await record('thumbnail', path, 0, true);
            break;
          }
          const video = videos.get(`${ratioTag(spec)}:${spec.locale}`);
          if (video === undefined) {
            throw new RenderKitError(
              `cover ${spec.ratio ?? ''} ${spec.locale} has no matching video`,
            );
          }
          const started = performance.now();
          await deps.extractStill(
            video,
            // The cover frame is the same at every transition level; only its place in the video moves.
            framesToMs(coverFrame(videoBoard, input.proof)),
            path,
            {},
            deps.tools,
          );
          await record('thumbnail', path, (performance.now() - started) / 1000, false);
          break;
        }
        case 'carousel': {
          const base = `carousel-${spec.locale}-${hash}`;
          const pdf = join(input.outDir, `${base}.pdf`);
          const count = planCarousel(input.storyboard).length;
          const pages = Array.from({ length: count }, (_, i) =>
            join(input.outDir, `${base}-${String(i + 1).padStart(2, '0')}.png`),
          );
          const reused =
            (await exists(pdf)) && (await Promise.all(pages.map(exists))).every(Boolean);
          let seconds = 0;
          if (!reused) {
            const result = await withRetry(base, [...pages, pdf], () =>
              deps.renderCarousel({
                serveUrl: requireServe(),
                props: props(spec),
                outDir: input.outDir,
                baseName: base,
                ...cache,
              }),
            );
            const started = performance.now();
            await buildCarouselPdf(result.pages, pdf);
            seconds = result.seconds + (performance.now() - started) / 1000;
          }
          for (const page of pages) {
            await record('carousel_page', page, reused ? 0 : seconds / (count + 1), reused);
          }
          await record('carousel_pdf', pdf, reused ? 0 : seconds / (count + 1), reused);
          break;
        }
        case 'image_card': {
          const path = join(input.outDir, `card-${ratioTag(spec)}-${spec.locale}-${hash}.png`);
          if (await exists(path)) {
            await record('image_card', path, 0, true);
          } else {
            const result = await withRetry(basename(path), [path], () =>
              deps.renderImageCard({
                serveUrl: requireServe(),
                props: props(spec),
                output: path,
                ...cache,
              }),
            );
            await record('image_card', path, result.seconds, false);
          }
          break;
        }
        case 'gif':
        case 'silent_mp4': {
          const path = join(input.outDir, clipName(spec, hash));
          if (await exists(path)) {
            await record(spec.kind, path, 0, true);
            break;
          }
          const proof = proofFor(input);
          const asset = input.assets[proof.assetId];
          if (asset?.kind !== 'recording') {
            throw new RenderKitError(
              'GIF and silent MP4 need a screen recording; this kit has only screenshots',
            );
          }
          if (spec.watermark && watermarkPng === undefined) {
            watermarkPng = join(input.workDir, 'watermark.png');
            await deps.renderWatermark({ serveUrl: requireServe(), output: watermarkPng });
          }
          const started = performance.now();
          await deps.deriveClips(
            {
              recording: asset.path,
              durationMs: asset.durationMs,
              proof,
              masks: masksFor(input.storyboard, proof.assetId),
              ...(spec.watermark && watermarkPng !== undefined ? { watermarkPng } : {}),
              ...(spec.kind === 'gif' ? { gifPath: path } : { mp4Path: path }),
            },
            deps.tools,
          );
          await record(spec.kind, path, (performance.now() - started) / 1000, false);
          break;
        }
      }
    }
  } finally {
    await server?.close();
  }
  const renderSeconds = Math.round(files.reduce((sum, file) => sum + file.seconds, 0) * 100) / 100;
  return { files, renderSeconds, run };
}
