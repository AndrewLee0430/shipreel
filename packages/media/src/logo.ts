import { extname } from 'node:path';

import type { LogoStyle } from '@shipreel/schema';
import sharp from 'sharp';
import type { Sharp } from 'sharp';

// Logo clean-up (Q3 A3, closes I2). A logo screenshot from a site header can carry the header's opaque background
// (a white header box behind a wordmark, a grey square behind Vela). When the file's border is one flat, neutral colour, a
// flood fill from the edges cuts it out, and the result is kept only if the logo's own pixels survive; otherwise
// the logo stays as it is and scenes draw it on a deliberate plate. The style also records whether the logo reads
// light or dark, so a scene can add the plate when the logo would vanish into its background.

export interface LogoPixels {
  readonly width: number;
  readonly height: number;
  /** RGBA, row by row. */
  readonly data: Uint8Array;
}

/** transparent: already had alpha around it; cut-out: its flat background was removed; plate: kept opaque. */
export type LogoTreatment = 'transparent' | 'cut-out' | 'plate';

export interface LogoCutOut {
  readonly image: LogoPixels;
  readonly treatment: LogoTreatment;
  readonly style: LogoStyle;
  /** Visible pixels of `image` (alpha above ALPHA_VISIBLE). */
  readonly bounds: { left: number; top: number; width: number; height: number };
}

/** A pixel belongs to the background when every channel is within this of the background colour. */
const TOLERANCE = 28;
/** Pixels this far from the background are the logo's own (they survive any fill). */
const STRONG = 42;
/** A flat background covers at least this share of the border. */
const FLAT_BORDER = 0.6;
/** The border counts as transparent when this share of it is (nearly) see-through. */
const TRANSPARENT_BORDER = 0.5;
const ALPHA_VISIBLE = 16;
/** The logo's own pixels must cover this share of the file for the cut-out to be kept. */
const MIN_STRONG_SHARE = 0.02;
/** A fill that removes less than this share found no real background. */
const MIN_REMOVED_SHARE = 0.05;
/** Mean luminance above which a logo reads light. */
const LIGHT_LUMINANCE = 0.35;

type Rgb = readonly [number, number, number];

function rgbAt(image: LogoPixels, index: number): Rgb {
  const i = index * 4;
  return [image.data[i] ?? 0, image.data[i + 1] ?? 0, image.data[i + 2] ?? 0];
}

const alphaOf = (image: LogoPixels, index: number): number => image.data[index * 4 + 3] ?? 0;

const distance = (a: Rgb, b: Rgb): number =>
  Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));

function borderIndexes(width: number, height: number): number[] {
  const out: number[] = [];
  for (let x = 0; x < width; x += 1) {
    out.push(x, (height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y += 1) {
    out.push(y * width, y * width + width - 1);
  }
  return out;
}

/** The most common colour on the border (16-level buckets, averaged inside the winner). */
function dominantColor(image: LogoPixels, indexes: readonly number[]): Rgb {
  const buckets = new Map<number, { count: number; r: number; g: number; b: number }>();
  for (const index of indexes) {
    const [r, g, b] = rgbAt(image, index);
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const bucket = buckets.get(key) ?? { count: 0, r: 0, g: 0, b: 0 };
    bucket.count += 1;
    bucket.r += r;
    bucket.g += g;
    bucket.b += b;
    buckets.set(key, bucket);
  }
  let best = { count: 0, r: 0, g: 0, b: 0 };
  for (const bucket of buckets.values()) {
    if (bucket.count > best.count) best = bucket;
  }
  const n = Math.max(1, best.count);
  return [Math.round(best.r / n), Math.round(best.g / n), Math.round(best.b / n)];
}

/** White, black or grey: a header background, not a badge that is the logo itself. */
function isNeutral([r, g, b]: Rgb): boolean {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  const lightness = (max + min) / 2;
  const saturation = max === min ? 0 : (max - min) / (lightness > 0.5 ? 2 - max - min : max + min);
  return saturation <= 0.2 || lightness >= 0.92 || lightness <= 0.08;
}

const linear = (channel: number): number => {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

const luminance = ([r, g, b]: Rgb): number =>
  0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);

function boundsOf(image: LogoPixels): LogoCutOut['bounds'] {
  let left = image.width;
  let top = image.height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      if (alphaOf(image, y * image.width + x) > ALPHA_VISIBLE) {
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
      }
    }
  }
  return right < 0
    ? { left: 0, top: 0, width: image.width, height: image.height }
    : { left, top, width: right - left + 1, height: bottom - top + 1 };
}

/** Alpha-weighted mean luminance of the visible pixels → light or dark. */
function toneOf(image: LogoPixels): LogoStyle['tone'] {
  let sum = 0;
  let weight = 0;
  for (let index = 0; index < image.width * image.height; index += 1) {
    const alpha = alphaOf(image, index) / 255;
    sum += luminance(rgbAt(image, index)) * alpha;
    weight += alpha;
  }
  return weight > 0 && sum / weight > LIGHT_LUMINANCE ? 'light' : 'dark';
}

function result(image: LogoPixels, treatment: LogoTreatment): LogoCutOut {
  const bounds = boundsOf(image);
  return {
    image,
    treatment,
    bounds,
    style: {
      tone: toneOf(image),
      plate: treatment === 'plate',
      aspect: Number((bounds.width / bounds.height).toFixed(4)),
    },
  };
}

/** Cuts a flat, neutral border background out of a logo, or says why the logo keeps its background. */
export function cutOutLogo(image: LogoPixels): LogoCutOut {
  const { width, height } = image;
  const border = borderIndexes(width, height);
  const seeThrough = border.filter((index) => alphaOf(image, index) < ALPHA_VISIBLE).length;
  if (seeThrough / border.length >= TRANSPARENT_BORDER) {
    return result(image, 'transparent');
  }
  const background = dominantColor(image, border);
  const nearBackground = (index: number): boolean =>
    alphaOf(image, index) >= ALPHA_VISIBLE &&
    distance(rgbAt(image, index), background) <= TOLERANCE;
  const flat = border.filter(nearBackground).length / border.length;
  if (flat < FLAT_BORDER || !isNeutral(background)) {
    return result(image, 'plate');
  }

  // Flood fill (4-connected) from every border pixel that matches the background.
  const total = width * height;
  const removed = new Uint8Array(total);
  const queue: number[] = border.filter(nearBackground);
  for (const index of queue) removed[index] = 1;
  // The queue grows while it is walked; for-of visits the pushed pixels too.
  for (const index of queue) {
    const x = index % width;
    const neighbours = [
      x > 0 ? index - 1 : -1,
      x < width - 1 ? index + 1 : -1,
      index - width,
      index + width,
    ];
    for (const next of neighbours) {
      if (next >= 0 && next < total && removed[next] === 0 && nearBackground(next)) {
        removed[next] = 1;
        queue.push(next);
      }
    }
  }

  let removedCount = 0;
  let strong = 0;
  for (let index = 0; index < total; index += 1) {
    if (removed[index] === 1) removedCount += 1;
    else if (distance(rgbAt(image, index), background) > STRONG) strong += 1;
  }
  if (strong / total < MIN_STRONG_SHARE || removedCount / total < MIN_REMOVED_SHARE) {
    return result(image, 'plate');
  }

  // Removed pixels become transparent; their kept neighbours fade with their distance from the background, so the
  // anti-aliased edge does not keep a halo of it.
  const data = new Uint8Array(image.data);
  for (let index = 0; index < total; index += 1) {
    if (removed[index] === 1) {
      data[index * 4 + 3] = 0;
      continue;
    }
    const x = index % width;
    const touches =
      (x > 0 && removed[index - 1] === 1) ||
      (x < width - 1 && removed[index + 1] === 1) ||
      (index >= width && removed[index - width] === 1) ||
      (index + width < total && removed[index + width] === 1);
    if (touches) {
      const d = distance(rgbAt(image, index), background);
      const keep = Math.min(1, Math.max(0, (d - TOLERANCE) / (STRONG - TOLERANCE)));
      data[index * 4 + 3] = Math.round(alphaOf(image, index) * (0.35 + 0.65 * keep));
    }
  }
  return result({ width, height, data }, 'cut-out');
}

async function readPixels(input: Sharp): Promise<LogoPixels> {
  const { data, info } = await input.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data: new Uint8Array(data) };
}

/**
 * Prepares a logo file for the scenes: a PNG is cut out (or kept, for a plate) and trimmed to its visible pixels at
 * `output`; an SVG that is already transparent stays as it is, any other is rasterized there.
 */
export async function prepareLogo(
  input: string,
  output: string,
): Promise<{ path: string; style: LogoStyle; treatment: LogoTreatment }> {
  const svg = extname(input).toLowerCase() === '.svg';
  const source = await readPixels(sharp(input, svg ? { density: 288 } : {}));
  const cut = cutOutLogo(source);
  if (svg && cut.treatment === 'transparent') {
    return {
      path: input,
      treatment: cut.treatment,
      style: { ...cut.style, aspect: Number((source.width / source.height).toFixed(4)) },
    };
  }
  const { image, bounds } = cut;
  await sharp(Buffer.from(image.data), {
    raw: { width: image.width, height: image.height, channels: 4 },
  })
    .extract(bounds)
    .png()
    .toFile(output);
  return { path: output, treatment: cut.treatment, style: cut.style };
}
