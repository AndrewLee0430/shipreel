import sharp from 'sharp';

// ARCHITECTURE §5 `ingest.upload`: without a product URL, dominant colors from frames or screenshots
// become the BrandKit candidate (PRD F-1).

interface Bucket {
  count: number;
  r: number;
  g: number;
  b: number;
}

/** Neutral fallback when an image has no saturated color at all. */
export const NEUTRAL_BRAND_COLOR = '#111827';

function hex(value: number): string {
  return Math.round(value).toString(16).padStart(2, '0');
}

export function toHex(r: number, g: number, b: number): string {
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

/** Gray, near-white or near-black colors are not brand colors. */
export function isNeutralColor(r: number, g: number, b: number): boolean {
  const { s, l } = saturationLightness(r, g, b);
  return s < 0.3 || l < 0.12 || l > 0.9;
}

/** HSL saturation and lightness, 0–1. */
function saturationLightness(r: number, g: number, b: number): { s: number; l: number } {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  const l = (max + min) / 2;
  if (max === min) {
    return { s: 0, l };
  }
  const d = max - min;
  return { s: l > 0.5 ? d / (2 - max - min) : d / (max + min), l };
}

function distance(a: Bucket, b: Bucket): number {
  return Math.hypot(
    a.r / a.count - b.r / b.count,
    a.g / a.count - b.g / b.count,
    a.b / a.count - b.b / b.count,
  );
}

/**
 * Up to `max` dominant, clearly colored (not gray, near-white or near-black) hex colors, most frequent
 * first, at least ~60 RGB units apart. Returns [] when no image has such a color.
 */
export async function extractPalette(
  imagePaths: readonly string[],
  options: { max?: number } = {},
): Promise<string[]> {
  const max = options.max ?? 3;
  const buckets = new Map<number, Bucket>();
  for (const path of imagePaths) {
    const { data, info } = await sharp(path)
      .resize(96, 96, { fit: 'inside' })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    for (let i = 0; i + 2 < data.length; i += info.channels) {
      const r = data[i] ?? 0;
      const g = data[i + 1] ?? 0;
      const b = data[i + 2] ?? 0;
      if (isNeutralColor(r, g, b)) {
        continue;
      }
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      const bucket = buckets.get(key) ?? { count: 0, r: 0, g: 0, b: 0 };
      bucket.count += 1;
      bucket.r += r;
      bucket.g += g;
      bucket.b += b;
      buckets.set(key, bucket);
    }
  }
  const sorted = [...buckets.values()].sort((a, b) => b.count - a.count);
  const total = sorted.reduce((sum, bucket) => sum + bucket.count, 0);
  const picked: Bucket[] = [];
  for (const bucket of sorted) {
    if (picked.length >= max || bucket.count < total * 0.02) {
      break;
    }
    if (picked.every((other) => distance(other, bucket) >= 60)) {
      picked.push(bucket);
    }
  }
  return picked.map((bucket) =>
    toHex(bucket.r / bucket.count, bucket.g / bucket.count, bucket.b / bucket.count),
  );
}
