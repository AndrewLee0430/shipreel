import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { contactSheet } from './contact-sheet.js';
import { MediaError } from './exec.js';
import { pixelAt, tempDir } from './test-helpers.js';

let dir: string;
beforeAll(async () => {
  dir = await tempDir('sheet');
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const still = async (name: string, width: number, height: number, color: string) => {
  const path = join(dir, name);
  await sharp({ create: { width, height, channels: 3, background: color } })
    .png()
    .toFile(path);
  return path;
};

describe('contactSheet (T42)', () => {
  it('tiles the stills in reading order, each fitted into its cell', async () => {
    const images = [
      await still('a.png', 1920, 1080, '#ff0000'),
      await still('b.png', 1920, 1080, '#00ff00'),
      await still('c.png', 1080, 1920, '#0000ff'),
    ];
    const out = await contactSheet(images, join(dir, 'sheet.png'), {
      columns: 2,
      cellWidth: 200,
    });
    const meta = await sharp(out).metadata();
    // 2 columns × 2 rows of 200 × 112 cells, 8 px margin and gaps.
    expect([meta.width, meta.height]).toEqual([8 + 200 + 8 + 200 + 8, 8 + 112 + 8 + 112 + 8]);
    const at = (x: number, y: number) =>
      pixelAt(out, (x + 0.5) / meta.width, (y + 0.5) / meta.height);
    expect(await at(8 + 100, 8 + 56)).toEqual([255, 0, 0]);
    expect(await at(8 + 200 + 8 + 100, 8 + 56)).toEqual([0, 255, 0]);
    // The portrait still sits in the middle of its cell; the cell's sides stay dark.
    expect(await at(8 + 100, 8 + 112 + 8 + 56)).toEqual([0, 0, 255]);
    expect((await at(8 + 5, 8 + 112 + 8 + 56)).every((channel) => channel < 40)).toBe(true);
  });

  it('refuses an empty list', async () => {
    await expect(contactSheet([], join(dir, 'none.png'))).rejects.toBeInstanceOf(MediaError);
  });
});
