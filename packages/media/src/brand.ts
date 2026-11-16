import type { BrandKitCandidate } from '@shipreel/schema';
import sharp from 'sharp';

import { NEUTRAL_BRAND_COLOR, toHex } from './palette.js';

// Brand colors from product frames (PRD F-1, ARCHITECTURE §5 `ingest.upload` v1.6): saturated accents such as
// buttons, links and chart marks, never grays; whether the product UI is light or dark (the template theme follows
// it); and a confidence, so a weak guess is reported and the operator can pass --brand-color.

export type UiTheme = 'light' | 'dark';

export interface BrandAnalysis {
  /** 1–3 accent colors, strongest first; empty when the frames have no saturated color. */
  readonly colors: readonly string[];
  readonly theme: UiTheme;
  readonly confidence: 'high' | 'low';
  /** Why confidence is low (empty when high). */
  readonly reasons: readonly string[];
}

const SAMPLE_WIDTH = 160;
/** A bucket's pixels count fully up to this share of a frame; beyond it (backgrounds, photos) they count a tenth. */
const AREA_CAP = 0.12;
/** Accent: saturated, neither near-white nor near-black. */
const MIN_SATURATION = 0.45;
const MIN_LIGHTNESS = 0.22;
const MAX_LIGHTNESS = 0.82;
/** High confidence needs the top accent on at least this share of pixels and in this share of the frames. */
const MIN_PIXEL_SHARE = 0.001;
const MIN_FRAME_SHARE = 0.3;

interface Bucket {
  weight: number;
  pixels: number;
  frames: number;
  r: number;
  g: number;
  b: number;
  saturation: number;
}

function hsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) {
    return { h: 0, s: 0, l };
  }
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) {
    h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
  } else if (max === gn) {
    h = ((bn - rn) / d + 2) * 60;
  } else {
    h = ((rn - gn) / d + 4) * 60;
  }
  return { h, s, l };
}

const luma = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Accent colors, UI theme and confidence from frames or screenshots. Deterministic. */
export async function analyzeBrandColors(imagePaths: readonly string[]): Promise<BrandAnalysis> {
  const buckets = new Map<number, Bucket>();
  let totalPixels = 0;
  let darkVotes = 0;
  for (const path of imagePaths) {
    const { data, info } = await sharp(path)
      .resize({ width: SAMPLE_WIDTH })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const pixels = info.width * info.height;
    totalPixels += pixels;
    const lumaBins = new Array<number>(32).fill(0);
    const frame = new Map<number, Bucket>();
    for (let i = 0; i + 2 < data.length; i += info.channels) {
      const r = data[i] ?? 0;
      const g = data[i + 1] ?? 0;
      const b = data[i + 2] ?? 0;
      const bin = Math.min(31, Math.floor(luma(r, g, b) / 8));
      lumaBins[bin] = (lumaBins[bin] ?? 0) + 1;
      const { h, s, l } = hsl(r, g, b);
      if (s < MIN_SATURATION || l < MIN_LIGHTNESS || l > MAX_LIGHTNESS) {
        continue;
      }
      const key = Math.floor(h / 15) * 4 + Math.min(3, Math.floor(l * 4));
      const bucket = frame.get(key) ?? {
        weight: 0,
        pixels: 0,
        frames: 0,
        r: 0,
        g: 0,
        b: 0,
        saturation: 0,
      };
      bucket.pixels += 1;
      bucket.r += r;
      bucket.g += g;
      bucket.b += b;
      bucket.saturation += s;
      frame.set(key, bucket);
    }
    // The page background is the most common brightness; a dark background means a dark UI.
    const background = lumaBins.indexOf(Math.max(...lumaBins)) * 8 + 4;
    if (background < 96) {
      darkVotes += 1;
    }
    for (const [key, bucket] of frame) {
      const share = bucket.pixels / pixels;
      const counted = Math.min(share, AREA_CAP) + Math.max(0, share - AREA_CAP) / 10;
      const meanSaturation = bucket.saturation / bucket.pixels;
      const total = buckets.get(key) ?? {
        weight: 0,
        pixels: 0,
        frames: 0,
        r: 0,
        g: 0,
        b: 0,
        saturation: 0,
      };
      total.weight += counted * meanSaturation;
      total.pixels += bucket.pixels;
      total.frames += 1;
      total.r += bucket.r;
      total.g += bucket.g;
      total.b += bucket.b;
      total.saturation += bucket.saturation;
      buckets.set(key, total);
    }
  }
  const frames = imagePaths.length;
  const theme: UiTheme = frames > 0 && darkVotes * 2 > frames ? 'dark' : 'light';
  const ranked = [...buckets.values()].sort((a, b) => b.weight - a.weight || b.pixels - a.pixels);
  const picked: Bucket[] = [];
  for (const bucket of ranked) {
    if (picked.length >= 3) {
      break;
    }
    if (bucket.pixels / Math.max(1, totalPixels) < MIN_PIXEL_SHARE / 3) {
      break;
    }
    const color = (x: Bucket): [number, number, number] => [
      x.r / x.pixels,
      x.g / x.pixels,
      x.b / x.pixels,
    ];
    const [r, g, b] = color(bucket);
    // A second brand color differs in hue, or is a real shade with substantial coverage; the lighter tints that
    // anti-aliasing leaves around an accent are neither.
    const mine = hsl(r, g, b);
    const distinct = picked.every((other) => {
      const theirs = hsl(...color(other));
      const hueGap = Math.min(Math.abs(mine.h - theirs.h), 360 - Math.abs(mine.h - theirs.h));
      const shade = Math.abs(mine.l - theirs.l) >= 0.2 && bucket.pixels >= other.pixels * 0.3;
      return hueGap >= 24 || shade;
    });
    if (distinct) {
      picked.push(bucket);
    }
  }
  const reasons: string[] = [];
  const top = picked[0];
  if (top === undefined) {
    reasons.push('no saturated accent color in the frames');
  } else {
    const share = top.pixels / Math.max(1, totalPixels);
    if (share < MIN_PIXEL_SHARE) {
      reasons.push(`the accent covers only ${(share * 100).toFixed(2)} % of the pixels`);
    }
    if (frames >= 3 && top.frames / frames < MIN_FRAME_SHARE) {
      reasons.push(`the accent appears in only ${String(top.frames)} of ${String(frames)} frames`);
    }
  }
  if (
    frames >= 3 &&
    darkVotes > 0 &&
    darkVotes < frames &&
    Math.min(darkVotes, frames - darkVotes) / frames > 0.2
  ) {
    reasons.push(
      `light and dark frames are mixed (${String(darkVotes)} of ${String(frames)} dark)`,
    );
  }
  return {
    colors: picked.map((bucket) =>
      toHex(bucket.r / bucket.pixels, bucket.g / bucket.pixels, bucket.b / bucket.pixels),
    ),
    theme,
    confidence: reasons.length === 0 ? 'high' : 'low',
    reasons,
  };
}

/** BrandKit candidate from frames or screenshots (origin 'screenshot'); font falls back to Inter. */
export async function brandCandidateFromImages(
  imagePaths: readonly string[],
  analysis?: BrandAnalysis,
): Promise<BrandKitCandidate> {
  const { colors } = analysis ?? (await analyzeBrandColors(imagePaths));
  return {
    colors: colors.length > 0 ? [...colors] : [NEUTRAL_BRAND_COLOR],
    font: { family: 'Inter', source: 'fallback' },
    origin: 'screenshot',
  };
}
