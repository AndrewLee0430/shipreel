import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { bundle } from '@remotion/bundler';
import { ensureBrowser, renderMedia, renderStill, selectComposition } from '@remotion/renderer';
import { VERSION } from 'remotion/version';
import type { CompositionProps } from '@shipreel/schema';
import { CompositionPropsSchema } from '@shipreel/schema';

import { planCarousel } from '../carousel.js';
import { renderScale } from '../geometry.js';
import { templateName, TEMPLATE_VERSIONS } from '../layout.js';
import { assertCaptions } from '../text.js';
import { previewFrames } from '../timeline.js';
import type { CacheRestoreWatch } from './bundle-cache.js';
import {
  buildWithFreshCache,
  cachedBundle,
  isRemotionTemp,
  removeStaleTemp,
} from './bundle-cache.js';

// Node-side rendering (ARCHITECTURE §3, §8): renderMedia for videos, renderStill for carousel pages, image
// cards and the watermark overlay. Each render is one Remotion render for licence counting (§14.1).

const PACKAGE_ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const ENTRY_POINT = join(PACKAGE_ROOT, 'src', 'remotion', 'index.ts');

/** Downloads Chrome Headless Shell if missing (one-time setup; tests and renders reuse it). */
export async function ensureRenderBrowser(): Promise<void> {
  await ensureBrowser();
}

const REPO_ROOT = join(PACKAGE_ROOT, '..', '..');
/** Reused Remotion bundles, one folder per input hash (git-ignored; P0-4). */
export const BUNDLE_CACHE_DIR = join(REPO_ROOT, '.cache', 'remotion-bundle');
/** Webpack's persistent cache: Remotion names its sub-folder, webpack puts it beside the closest package.json. */
export const WEBPACK_CACHE_DIR = join(PACKAGE_ROOT, 'node_modules', '.cache', 'webpack');
const DAY_MS = 24 * 60 * 60 * 1000;

const require = createRequire(import.meta.url);
const distOf = (name: string): string => dirname(require.resolve(name));

/**
 * Everything the bundle is built from: this package's sources (the webpack override included), the built workspace
 * packages webpack resolves (their `dist/`), the lockfile (Remotion, React, fonts) and the dependency patches.
 */
export function bundleInputs(): string[] {
  return [
    join(PACKAGE_ROOT, 'src'),
    ...['@shipreel/schema', '@shipreel/media', '@shipreel/audio'].map(distOf),
    join(REPO_ROOT, 'pnpm-lock.yaml'),
    join(REPO_ROOT, 'patches'),
  ];
}

const isTestFile = (path: string): boolean => /\.test\.tsx?$/.test(path);

function runBundler(outDir: string, watch: CacheRestoreWatch): Promise<string> {
  return bundle({
    entryPoint: ENTRY_POINT,
    outDir,
    webpackOverride: (config) => ({
      ...config,
      resolve: {
        ...config.resolve,
        // Sources import TypeScript files with NodeNext-style ".js" specifiers.
        extensionAlias: { '.js': ['.tsx', '.ts', '.js'] },
      },
      plugins: [...(config.plugins ?? []), watch],
    }),
  });
}

const buildBundle = (outDir: string): Promise<void> =>
  buildWithFreshCache({
    outDir,
    webpackCacheDir: WEBPACK_CACHE_DIR,
    run: runBundler,
    warn: (line) => process.stderr.write(`${line}\n`),
  });

let tempSwept = false;

/**
 * The compositions bundle for every render: reused from BUNDLE_CACHE_DIR while its inputs are unchanged, else built
 * once per process. The first call also deletes Remotion temp folders older than a day in the OS temp dir.
 */
export async function bundleCompositions(): Promise<string> {
  await ensureBrowser();
  if (!tempSwept) {
    tempSwept = true;
    await removeStaleTemp(tmpdir(), isRemotionTemp, DAY_MS);
  }
  return cachedBundle({
    root: BUNDLE_CACHE_DIR,
    inputs: bundleInputs(),
    salt: `remotion@${VERSION}`,
    ignore: isTestFile,
    build: buildBundle,
  });
}

/** Validates props and the template version before any render. */
export function prepareProps(props: CompositionProps): CompositionProps {
  const parsed = CompositionPropsSchema.parse(props);
  const template = templateName(parsed.storyboard.templateId);
  if (parsed.storyboard.templateVersion !== TEMPLATE_VERSIONS[template]) {
    throw new Error(
      `Storyboard was made for ${template}@${parsed.storyboard.templateVersion}; this build renders ${template}@${TEMPLATE_VERSIONS[template]}`,
    );
  }
  assertCaptions(parsed.storyboard, parsed.spec.locale);
  return parsed;
}

export interface RenderResult {
  readonly path: string;
  readonly seconds: number;
}

const secondsSince = (start: number): number => Math.round((performance.now() - start) / 10) / 100;

export async function renderVideo(options: {
  serveUrl: string;
  props: CompositionProps;
  output: string;
  concurrency?: number;
  offthreadVideoCacheSizeInBytes?: number;
}): Promise<RenderResult> {
  const inputProps = prepareProps(options.props);
  if (inputProps.spec.kind !== 'video') {
    throw new Error(`renderVideo needs a video OutputSpec, got ${inputProps.spec.kind}`);
  }
  const started = performance.now();
  const composition = await selectComposition({
    serveUrl: options.serveUrl,
    id: 'video',
    inputProps,
  });
  await mkdir(dirname(options.output), { recursive: true });
  await renderMedia({
    composition,
    serveUrl: options.serveUrl,
    codec: 'h264',
    outputLocation: options.output,
    inputProps,
    scale: renderScale(inputProps.spec.resolution),
    muted: inputProps.music === undefined,
    imageFormat: 'jpeg',
    jpegQuality: 92,
    ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
    ...cacheOption(options.offthreadVideoCacheSizeInBytes),
  });
  return { path: options.output, seconds: secondsSince(started) };
}

const cacheOption = (bytes: number | undefined): { offthreadVideoCacheSizeInBytes?: number } =>
  bytes === undefined ? {} : { offthreadVideoCacheSizeInBytes: bytes };

async function still(options: {
  serveUrl: string;
  id: string;
  inputProps: Record<string, unknown>;
  output: string;
  frame?: number;
  scale?: number;
  offthreadVideoCacheSizeInBytes?: number;
}): Promise<RenderResult> {
  const started = performance.now();
  const composition = await selectComposition({
    serveUrl: options.serveUrl,
    id: options.id,
    inputProps: options.inputProps,
  });
  await mkdir(dirname(options.output), { recursive: true });
  await renderStill({
    composition,
    serveUrl: options.serveUrl,
    output: options.output,
    inputProps: options.inputProps,
    frame: options.frame ?? 0,
    scale: options.scale ?? 1,
    imageFormat: 'png',
    ...cacheOption(options.offthreadVideoCacheSizeInBytes),
  });
  return { path: options.output, seconds: secondsSince(started) };
}

/** One frame of the video composition as PNG (key-frame stills for evals and tests, EVALS §3 item 5). */
export async function renderVideoFrame(options: {
  serveUrl: string;
  props: CompositionProps;
  frame: number;
  output: string;
  offthreadVideoCacheSizeInBytes?: number;
}): Promise<RenderResult> {
  const inputProps = prepareProps(options.props);
  return still({
    serveUrl: options.serveUrl,
    id: 'video',
    inputProps,
    output: options.output,
    frame: options.frame,
    scale: renderScale(inputProps.spec.resolution),
    ...cacheOption(options.offthreadVideoCacheSizeInBytes),
  });
}

/**
 * The four key stills shown before render (PRD F-5 v1.7): frames of the real video composition (hook, showcase
 * key stills, claim, or CTA), so the human confirms what will render. Free for the user; each counts as a Remotion
 * render (ARCHITECTURE §8, §14).
 */
export async function renderPreviewStills(options: {
  serveUrl: string;
  props: CompositionProps;
  outDir: string;
  proof?: { readonly assetId: string; readonly atMs: number };
  offthreadVideoCacheSizeInBytes?: number;
}): Promise<{ stills: { sceneId: string; frame: number; path: string }[]; seconds: number }> {
  const inputProps = prepareProps(options.props);
  const stills: { sceneId: string; frame: number; path: string }[] = [];
  let seconds = 0;
  for (const [index, { sceneId, frame }] of previewFrames(
    inputProps.storyboard,
    options.proof,
  ).entries()) {
    const path = join(options.outDir, `preview-${String(index + 1)}-${sceneId}.png`);
    const result = await still({
      serveUrl: options.serveUrl,
      id: 'video',
      inputProps,
      output: path,
      frame,
      scale: renderScale(inputProps.spec.resolution),
      ...cacheOption(options.offthreadVideoCacheSizeInBytes),
    });
    stills.push({ sceneId, frame, path });
    seconds += result.seconds;
  }
  return { stills, seconds: Math.round(seconds * 100) / 100 };
}

/** All carousel pages (PRD F-7: 4:5, 5–8 PNG). The PDF is assembled by the render step. */
export async function renderCarousel(options: {
  serveUrl: string;
  props: CompositionProps;
  outDir: string;
  baseName?: string;
  offthreadVideoCacheSizeInBytes?: number;
}): Promise<{ pages: string[]; seconds: number }> {
  const composition = prepareProps(options.props);
  const count = planCarousel(composition.storyboard).length;
  const pages: string[] = [];
  let seconds = 0;
  for (let page = 0; page < count; page += 1) {
    const result = await still({
      serveUrl: options.serveUrl,
      id: 'carousel-page',
      inputProps: { composition, page },
      output: join(
        options.outDir,
        `${options.baseName ?? 'carousel'}-${String(page + 1).padStart(2, '0')}.png`,
      ),
      scale: renderScale(composition.spec.resolution),
      ...cacheOption(options.offthreadVideoCacheSizeInBytes),
    });
    pages.push(result.path);
    seconds += result.seconds;
  }
  return { pages, seconds: Math.round(seconds * 100) / 100 };
}

/** Image card (PRD F-7): claim + proof frame + brand, 16:9 or 4:5. */
export async function renderImageCard(options: {
  serveUrl: string;
  props: CompositionProps;
  output: string;
  offthreadVideoCacheSizeInBytes?: number;
}): Promise<RenderResult> {
  const inputProps = prepareProps(options.props);
  return still({
    serveUrl: options.serveUrl,
    id: 'image-card',
    inputProps,
    output: options.output,
    scale: renderScale(inputProps.spec.resolution),
    ...cacheOption(options.offthreadVideoCacheSizeInBytes),
  });
}

/** Transparent watermark PNG for ffmpeg outputs (GIF, silent MP4) on the free plan. */
export async function renderWatermark(options: {
  serveUrl: string;
  output: string;
}): Promise<RenderResult> {
  return still({
    serveUrl: options.serveUrl,
    id: 'watermark',
    inputProps: {},
    output: options.output,
  });
}
