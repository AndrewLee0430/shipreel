import { join } from 'node:path';

import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';

import { analyzeBrandColors, brandCandidateFromImages } from './brand.js';
import { NEUTRAL_BRAND_COLOR } from './palette.js';
import { tempDir } from './test-helpers.js';

// Synthetic UI frames: a page background, gray panels and text, and a small saturated accent (a button and a link).

let dir: string;

beforeAll(async () => {
  dir = await tempDir('brand');
});

async function ui(
  name: string,
  options: { background: string; panel: string; ink: string; accent?: string; photo?: string },
): Promise<string> {
  const accent =
    options.accent === undefined
      ? ''
      : `<rect x="1180" y="40" width="160" height="56" rx="12" fill="${options.accent}"/><rect x="120" y="700" width="220" height="10" fill="${options.accent}"/>`;
  const photo =
    options.photo === undefined
      ? ''
      : `<rect x="760" y="160" width="600" height="420" fill="${options.photo}"/>`;
  const lines = Array.from(
    { length: 10 },
    (_, i) =>
      `<rect x="120" y="${String(180 + i * 36)}" width="${String(400 + (i % 3) * 80)}" height="12" fill="${options.ink}"/>`,
  ).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="828"><rect width="100%" height="100%" fill="${options.background}"/><rect x="80" y="140" width="620" height="520" rx="16" fill="${options.panel}"/>${lines}${photo}${accent}</svg>`;
  const path = join(dir, `${name}.png`);
  await sharp(Buffer.from(svg)).png().toFile(path);
  return path;
}

function hue(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [
    number,
    number,
    number,
  ];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return 0;
  if (max === r) return (((g - b) / d + 6) % 6) * 60;
  if (max === g) return ((b - r) / d + 2) * 60;
  return ((r - g) / d + 4) * 60;
}

describe('analyzeBrandColors', () => {
  it('finds a small saturated accent on a light UI and ignores the grays', async () => {
    const frame = await ui('light', {
      background: '#fafafa',
      panel: '#ececec',
      ink: '#333333',
      accent: '#e5484d',
    });
    const result = await analyzeBrandColors([frame, frame, frame]);
    expect(result.theme).toBe('light');
    expect(result.confidence).toBe('high');
    expect(result.colors).toHaveLength(1);
    expect(Math.abs(hue(result.colors[0] ?? '#000000') - hue('#e5484d'))).toBeLessThan(12);
  });

  it('detects a dark UI', async () => {
    const frame = await ui('dark', {
      background: '#0f1117',
      panel: '#1c1f26',
      ink: '#d0d0d0',
      accent: '#3e63dd',
    });
    const result = await analyzeBrandColors([frame]);
    expect(result.theme).toBe('dark');
    expect(Math.abs(hue(result.colors[0] ?? '#000000') - hue('#3e63dd'))).toBeLessThan(12);
  });

  it('keeps a large saturated photo from outranking the accent', async () => {
    const frame = await ui('photo', {
      background: '#fafafa',
      panel: '#ececec',
      ink: '#333333',
      accent: '#e5484d',
      photo: '#2f9e44',
    });
    const result = await analyzeBrandColors([frame]);
    expect(result.colors.length).toBeGreaterThanOrEqual(2);
    expect(result.colors.some((color) => Math.abs(hue(color) - hue('#e5484d')) < 12)).toBe(true);
  });

  it('reports low confidence when there is no accent, and the candidate falls back to neutral', async () => {
    const frame = await ui('gray', { background: '#fafafa', panel: '#ececec', ink: '#333333' });
    const result = await analyzeBrandColors([frame]);
    expect(result.colors).toEqual([]);
    expect(result.confidence).toBe('low');
    expect(result.reasons[0]).toMatch(/no saturated accent/);
    expect((await brandCandidateFromImages([frame])).colors).toEqual([NEUTRAL_BRAND_COLOR]);
  });

  it('reports low confidence for a faint accent and for mixed light and dark frames', async () => {
    const faint = await ui('faint', {
      background: '#fafafa',
      panel: '#ececec',
      ink: '#333333',
    });
    const tiny = join(dir, 'tiny.png');
    await sharp(faint)
      .composite([
        {
          input: { create: { width: 6, height: 6, channels: 3, background: '#e5484d' } },
          left: 10,
          top: 10,
        },
      ])
      .toFile(tiny);
    expect((await analyzeBrandColors([tiny])).confidence).toBe('low');
    const light = await ui('l2', {
      background: '#fafafa',
      panel: '#ececec',
      ink: '#333',
      accent: '#e5484d',
    });
    const dark = await ui('d2', {
      background: '#0f1117',
      panel: '#1c1f26',
      ink: '#ddd',
      accent: '#e5484d',
    });
    const mixed = await analyzeBrandColors([light, dark, dark]);
    expect(mixed.theme).toBe('dark');
    expect(mixed.confidence).toBe('low');
  });
});
