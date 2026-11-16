import { join } from 'node:path';

import { BrandKitCandidateSchema } from '@shipreel/schema';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';

import { brandCandidateFromImages } from './brand.js';
import { extractPalette, NEUTRAL_BRAND_COLOR } from './palette.js';
import { tempDir } from './test-helpers.js';

let dir: string;

function channels(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

function close(a: string, b: string, tolerance = 24): boolean {
  const [ar, ag, ab] = channels(a);
  const [br, bg, bb] = channels(b);
  return (
    Math.abs(ar - br) <= tolerance &&
    Math.abs(ag - bg) <= tolerance &&
    Math.abs(ab - bb) <= tolerance
  );
}

beforeAll(async () => {
  dir = await tempDir('palette');
});

async function blocks(path: string, parts: { color: string; width: number }[]): Promise<string> {
  const total = parts.reduce((sum, part) => sum + part.width, 0);
  let left = 0;
  const composites = [];
  for (const part of parts) {
    composites.push({
      input: {
        create: { width: part.width, height: 200, channels: 3 as const, background: part.color },
      },
      left,
      top: 0,
    });
    left += part.width;
  }
  await sharp({ create: { width: total, height: 200, channels: 3, background: '#ffffff' } })
    .composite(composites)
    .png()
    .toFile(path);
  return path;
}

describe('extractPalette', () => {
  it('returns the dominant brand colors, most frequent first, ignoring white and gray', async () => {
    const image = await blocks(join(dir, 'brand.png'), [
      { color: '#4f46e5', width: 500 },
      { color: '#f59e0b', width: 250 },
      { color: '#ffffff', width: 150 },
      { color: '#808080', width: 100 },
    ]);
    const palette = await extractPalette([image]);
    expect(palette).toHaveLength(2);
    expect(close(palette[0] ?? '', '#4f46e5')).toBe(true);
    expect(close(palette[1] ?? '', '#f59e0b')).toBe(true);
  });

  it('returns no colors for a grayscale image', async () => {
    const image = await blocks(join(dir, 'gray.png'), [
      { color: '#202020', width: 300 },
      { color: '#d0d0d0', width: 300 },
    ]);
    expect(await extractPalette([image])).toEqual([]);
  });
});

describe('brandCandidateFromImages', () => {
  it('builds a valid candidate, falling back to a neutral color', async () => {
    const gray = join(dir, 'gray.png');
    const candidate = await brandCandidateFromImages([gray]);
    expect(BrandKitCandidateSchema.safeParse(candidate).success).toBe(true);
    expect(candidate).toEqual({
      colors: [NEUTRAL_BRAND_COLOR],
      font: { family: 'Inter', source: 'fallback' },
      origin: 'screenshot',
    });
  });
});
