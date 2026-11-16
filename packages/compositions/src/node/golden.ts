import { copyFile, mkdir, mkdtemp, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CompositionProps, Ratio } from '@shipreel/schema';
import { RATIO_ORDER } from '@shipreel/schema';
import sharp from 'sharp';

import { videoForRatio } from '../changelog.js';
import type { TemplateName } from '../layout.js';
import { TEMPLATE_VERSIONS } from '../layout.js';
import { sampleProps } from '../sample.js';
import { previewFrames, sceneTimings } from '../timeline.js';
import { serveFiles } from './asset-server.js';
import { bundleCompositions, renderVideoFrame } from './render.js';

// Golden still baselines (BACKLOG T6, frontend rules "Golden tests"): per template × ratio, the four key stills (hook,
// showcase, claim, CTA: the PRD F-5 preview frames) of a fixed storyboard (the sample), brand kit and committed
// recording, joined into one 2 × 2 sheet and pixel-compared against PNGs under fixtures/baselines/<platform>/. Chrome rasterizes text differently per OS, so baselines are per platform; a
// platform without baselines skips the compare. Baselines change only with an explicit --update-baselines.

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
export const BASELINES_DIR = join(REPO_ROOT, 'fixtures', 'baselines');
export const GOLDEN_FOOTAGE = join(REPO_ROOT, 'fixtures', 'media', 'acme-export-demo.webm');
const GOLDEN_FOOTAGE_SIZE = { width: 1280, height: 720, durationMs: 15520 };

/**
 * Per-channel difference (0–255) a pixel may show and still count as equal. Repeat renders on one machine are
 * identical; the margin absorbs nothing larger than PNG rounding. Any pixel beyond it fails the compare.
 */
export const GOLDEN_CHANNEL_TOLERANCE = 2;
/** Pixels allowed beyond the channel tolerance: none, so a single changed pixel fails. */
export const GOLDEN_MAX_DIFF_PIXELS = 0;

export interface GoldenCase {
  readonly template: TemplateName;
  readonly ratio: Ratio;
  /** File name under the platform's baseline folder. */
  readonly file: string;
}

export const GOLDEN_CASES: readonly GoldenCase[] = (
  Object.keys(TEMPLATE_VERSIONS) as TemplateName[]
).flatMap((template) =>
  RATIO_ORDER.map((ratio) => ({
    template,
    ratio,
    file: `${template}-${ratio.replace(':', 'x')}.png`,
  })),
);

export const baselineDir = (platform: string = process.platform): string =>
  join(BASELINES_DIR, platform);

/** The fixed props of a golden case: the sample storyboard and brand kit at 720p over the committed recording. */
export function goldenProps(golden: GoldenCase, assetSrc: string): CompositionProps {
  const props = sampleProps({
    template: golden.template,
    ratio: golden.ratio,
    resolution: '720p',
    assetSrc,
    assetSize: GOLDEN_FOOTAGE_SIZE,
  });
  // Portrait changelog videos render the condensed storyboard (Q3).
  return { ...props, storyboard: videoForRatio(props.storyboard, golden.ratio) };
}

/**
 * The frames a golden sheet shows: the four key stills (hook, showcase with zoom and mask, claim, CTA), plus the
 * first chapter card and the outro of a changelog.
 */
export function goldenFrames(props: CompositionProps): number[] {
  const frames = previewFrames(props.storyboard).map((still) => still.frame);
  const timings = sceneTimings(props.storyboard);
  const chapter = timings.find((timing) => timing.scene.kind === 'chapter');
  const cta = timings.find((timing) => timing.scene.kind === 'cta');
  if (chapter === undefined || cta === undefined) {
    return frames;
  }
  // A changelog has no claim scene: its sheet adds the first chapter card and the outro.
  const extra = [chapter, cta].map((timing) => timing.from + timing.durationInFrames - 1);
  return [...frames, ...extra.filter((frame) => !frames.includes(frame))];
}

/** Joins frames of equal size into a 2-column sheet, row by row. */
async function sheet(frames: readonly string[], output: string): Promise<void> {
  const first = frames[0];
  if (first === undefined) {
    throw new Error('a golden sheet needs at least one frame');
  }
  const { width, height } = await sharp(first).metadata();
  const rows = Math.ceil(frames.length / 2);
  await sharp({
    create: { width: width * 2, height: height * rows, channels: 4, background: '#000000ff' },
  })
    .composite(
      frames.map((input, i) => ({ input, left: (i % 2) * width, top: Math.floor(i / 2) * height })),
    )
    .png({ compressionLevel: 9 })
    .toFile(output);
}

/** Renders every golden sheet into `outDir`; returns the written paths in GOLDEN_CASES order. */
export async function renderGoldenStills(outDir: string): Promise<string[]> {
  await mkdir(outDir, { recursive: true });
  const server = await serveFiles(join(REPO_ROOT, 'fixtures', 'media'));
  try {
    const serveUrl = await bundleCompositions();
    const paths: string[] = [];
    for (const golden of GOLDEN_CASES) {
      const props = goldenProps(golden, server.urlFor(GOLDEN_FOOTAGE));
      const frames: string[] = [];
      for (const frame of goldenFrames(props)) {
        const output = join(
          outDir,
          'frames',
          `${golden.file.replace(/.png$/, '')}-${String(frame)}.png`,
        );
        await renderVideoFrame({ serveUrl, props, frame, output });
        frames.push(output);
      }
      const output = join(outDir, golden.file);
      await sheet(frames, output);
      paths.push(output);
    }
    return paths;
  } finally {
    await server.close();
  }
}

export interface PixelCompare {
  readonly sameSize: boolean;
  /** Pixels whose largest channel difference exceeds the tolerance. */
  readonly diffPixels: number;
  readonly maxChannelDelta: number;
  readonly pass: boolean;
  /** Written when the compare fails: changed pixels in red over a faded copy of the expected image. */
  readonly diffPath?: string;
}

async function rgba(path: string): Promise<{ data: Buffer; width: number; height: number }> {
  const { data, info } = await sharp(path)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** Pixel compare of two PNGs; a failing compare writes a diff image when `diffPath` is given. */
export async function comparePng(
  actualPath: string,
  expectedPath: string,
  options: { readonly diffPath?: string; readonly tolerance?: number } = {},
): Promise<PixelCompare> {
  const tolerance = options.tolerance ?? GOLDEN_CHANNEL_TOLERANCE;
  const [actual, expected] = await Promise.all([rgba(actualPath), rgba(expectedPath)]);
  if (actual.width !== expected.width || actual.height !== expected.height) {
    return { sameSize: false, diffPixels: -1, maxChannelDelta: 255, pass: false };
  }
  const diff = Buffer.alloc(expected.data.length);
  let diffPixels = 0;
  let maxChannelDelta = 0;
  for (let i = 0; i < expected.data.length; i += 4) {
    let delta = 0;
    for (let c = 0; c < 4; c += 1) {
      delta = Math.max(delta, Math.abs((actual.data[i + c] ?? 0) - (expected.data[i + c] ?? 0)));
    }
    maxChannelDelta = Math.max(maxChannelDelta, delta);
    const changed = delta > tolerance;
    if (changed) {
      diffPixels += 1;
    }
    const gray = Math.round(((expected.data[i] ?? 0) + (expected.data[i + 1] ?? 0)) / 2 / 3 + 170);
    diff[i] = changed ? 255 : gray;
    diff[i + 1] = changed ? 0 : gray;
    diff[i + 2] = changed ? 0 : gray;
    diff[i + 3] = 255;
  }
  const pass = diffPixels <= GOLDEN_MAX_DIFF_PIXELS;
  if (!pass && options.diffPath !== undefined) {
    await sharp(diff, { raw: { width: expected.width, height: expected.height, channels: 4 } })
      .png()
      .toFile(options.diffPath);
    return { sameSize: true, diffPixels, maxChannelDelta, pass, diffPath: options.diffPath };
  }
  return { sameSize: true, diffPixels, maxChannelDelta, pass };
}

export interface GoldenResult {
  readonly golden: GoldenCase;
  readonly actual: string;
  readonly compare?: PixelCompare;
  readonly updated: boolean;
}

export interface GoldenRun {
  readonly platform: string;
  /** False when this platform has no baselines and nothing was updated. */
  readonly compared: boolean;
  readonly results: readonly GoldenResult[];
  readonly baselineBytes: number;
}

async function hasBaselines(dir: string): Promise<boolean> {
  try {
    return (await readdir(dir)).some((name) => name.endsWith('.png'));
  } catch {
    return false;
  }
}

async function folderBytes(dir: string): Promise<number> {
  let total = 0;
  for (const golden of GOLDEN_CASES) {
    try {
      total += (await stat(join(dir, golden.file))).size;
    } catch {
      // missing baseline: counted as 0
    }
  }
  return total;
}

/**
 * Renders the golden stills and compares them with this platform's baselines (diff images next to the renders), or,
 * with `update`, writes them as the new baselines. Never updates on its own.
 */
export async function runGolden(
  options: { readonly update?: boolean; readonly outDir?: string } = {},
): Promise<GoldenRun> {
  const platform = process.platform;
  const dir = baselineDir(platform);
  const outDir = options.outDir ?? (await mkdtemp(join(tmpdir(), 'shipreel-golden-')));
  const update = options.update === true;
  if (!update && !(await hasBaselines(dir))) {
    return { platform, compared: false, results: [], baselineBytes: 0 };
  }
  const paths = await renderGoldenStills(outDir);
  const results: GoldenResult[] = [];
  if (update) {
    await mkdir(dir, { recursive: true });
  }
  for (const [index, golden] of GOLDEN_CASES.entries()) {
    const actual = paths[index] ?? join(outDir, golden.file);
    const baseline = join(dir, golden.file);
    if (update) {
      await copyFile(actual, baseline);
      results.push({ golden, actual, updated: true });
      continue;
    }
    const compare = await comparePng(actual, baseline, {
      diffPath: join(outDir, golden.file.replace(/\.png$/, '.diff.png')),
    }).catch((): PixelCompare => ({
      sameSize: false,
      diffPixels: -1,
      maxChannelDelta: 255,
      pass: false,
    }));
    results.push({ golden, actual, compare, updated: false });
  }
  return { platform, compared: !update, results, baselineBytes: await folderBytes(dir) };
}
