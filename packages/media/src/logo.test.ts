import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';

import type { LogoPixels } from './logo.js';
import { cutOutLogo, prepareLogo } from './logo.js';

// Q3 A3 (closes I2): logos captured from a site header came with the header's opaque background baked in (a white
// box behind a wordmark, a grey square behind Vela).

const fixture = (name: string): string =>
  fileURLToPath(new URL(`../../../fixtures/media/logos/${name}`, import.meta.url));

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'shipreel-logo-'));
});

async function pixels(path: string): Promise<LogoPixels> {
  const { data, info } = await sharp(path)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data: new Uint8Array(data) };
}

const alphaAt = (image: LogoPixels, x: number, y: number): number =>
  image.data[(y * image.width + x) * 4 + 3] ?? -1;

/** Opaque image of `width`×`height` filled with `background`, plus rectangles in other colours. */
function paint(
  width: number,
  height: number,
  background: readonly [number, number, number],
  rects: readonly {
    x: number;
    y: number;
    w: number;
    h: number;
    color: readonly [number, number, number];
  }[],
): LogoPixels {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const rect = rects.find((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h);
      const [r, g, b] = rect?.color ?? background;
      data.set([r, g, b, 255], (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

/**
 * A made-up header logo: a near-white header box behind an indigo mark and a dark navy wordmark (bars for letters).
 * It stands in for a logo screenshot taken from a site header.
 */
function headerLogo(): LogoPixels {
  return paint(
    200,
    40,
    [251, 251, 253],
    [
      { x: 4, y: 6, w: 26, h: 28, color: [91, 33, 182] },
      { x: 40, y: 10, w: 34, h: 20, color: [15, 23, 42] },
      { x: 80, y: 10, w: 34, h: 20, color: [15, 23, 42] },
      { x: 120, y: 10, w: 34, h: 20, color: [15, 23, 42] },
      { x: 160, y: 10, w: 34, h: 20, color: [15, 23, 42] },
    ],
  );
}

describe('cutOutLogo', () => {
  it('a header logo: cuts the near-white header background out and keeps the mark and the wordmark', () => {
    const result = cutOutLogo(headerLogo());
    expect(result.style.plate).toBe(false);
    expect(result.treatment).toBe('cut-out');
    expect(result.style.tone).toBe('dark');
    const { image } = result;
    // Background corner gone; the first wordmark bar (dark navy) and the mark stay opaque.
    expect(alphaAt(image, image.width - 1, 0)).toBe(0);
    expect(alphaAt(image, 50, 20)).toBe(255);
    expect(alphaAt(image, 10, 20)).toBe(255);
    expect(result.style.aspect).toBeGreaterThan(3);
  });

  it('Vela: cuts the grey square out and keeps the tree', async () => {
    const result = cutOutLogo(await pixels(fixture('vela-header.png')));
    expect(result.treatment).toBe('cut-out');
    expect(result.style.plate).toBe(false);
    const { image } = result;
    expect(alphaAt(image, 0, 0)).toBe(0);
    expect(alphaAt(image, 1, 26)).toBe(0);
    // The trunk, low in the middle.
    expect(alphaAt(image, 13, 23)).toBeGreaterThan(200);
  });

  it('leaves a logo that is already transparent alone', () => {
    const image = paint(40, 20, [0, 0, 0], [{ x: 10, y: 5, w: 20, h: 10, color: [240, 240, 240] }]);
    for (let i = 0; i < image.data.length; i += 4) {
      if (image.data[i] === 0) image.data[i + 3] = 0;
    }
    const result = cutOutLogo(image);
    expect(result.treatment).toBe('transparent');
    expect(result.style).toEqual({ tone: 'light', plate: false, aspect: 2 });
  });

  it('keeps a logo whose own pixels would not survive on a plate (faint mark on a flat background)', () => {
    const image = paint(
      60,
      30,
      [250, 250, 250],
      [{ x: 10, y: 10, w: 40, h: 10, color: [238, 238, 238] }],
    );
    const result = cutOutLogo(image);
    expect(result.treatment).toBe('plate');
    expect(result.style.plate).toBe(true);
    expect(alphaAt(result.image, 0, 0)).toBe(255);
  });

  it('keeps a logo on a busy (non-flat) background on a plate', () => {
    const image = paint(
      60,
      30,
      [250, 250, 250],
      [
        { x: 0, y: 0, w: 30, h: 30, color: [200, 40, 40] },
        { x: 30, y: 0, w: 30, h: 30, color: [40, 40, 200] },
      ],
    );
    expect(cutOutLogo(image).treatment).toBe('plate');
  });

  it('does not cut a saturated badge that fills the whole file (the badge is the logo)', () => {
    const image = paint(
      40,
      40,
      [79, 70, 229],
      [{ x: 12, y: 12, w: 16, h: 16, color: [255, 255, 255] }],
    );
    expect(cutOutLogo(image).treatment).toBe('plate');
  });
});

describe('prepareLogo', () => {
  it('writes the cut-out PNG and returns its style', async () => {
    const input = join(dir, 'header-logo.png');
    const logo = headerLogo();
    await sharp(Buffer.from(logo.data), {
      raw: { width: logo.width, height: logo.height, channels: 4 },
    })
      .png()
      .toFile(input);
    const output = join(dir, 'header-logo-cut.png');
    const result = await prepareLogo(input, output);
    expect(result.path).toBe(output);
    expect(result.style.plate).toBe(false);
    const meta = await sharp(output).metadata();
    expect(meta.hasAlpha).toBe(true);
  });

  it('measures an SVG logo without rewriting it', async () => {
    const svg = join(dir, 'mark.svg');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(
      svg,
      '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="32"><rect x="4" y="4" width="56" height="24" fill="#111827"/></svg>',
    );
    const result = await prepareLogo(svg, join(dir, 'unused.png'));
    expect(result.path).toBe(svg);
    expect(result.style).toMatchObject({ tone: 'dark', plate: false });
    // The SVG is drawn whole, so its aspect is its canvas.
    expect(result.style.aspect).toBe(2);
  });
});
