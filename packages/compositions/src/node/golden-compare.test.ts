import { mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';

import { comparePng, GOLDEN_CASES } from './golden.js';

// The pixel compare behind the golden stills (T6), on small generated PNGs (no Remotion).

let dir: string;

async function png(name: string, edit?: (data: Buffer) => void, size = 8): Promise<string> {
  const data = Buffer.alloc(size * size * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 40;
    data[i + 1] = 120;
    data[i + 2] = 200;
    data[i + 3] = 255;
  }
  edit?.(data);
  const path = join(dir, `${name}.png`);
  await sharp(data, { raw: { width: size, height: size, channels: 4 } })
    .png()
    .toFile(path);
  return path;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'shipreel-compare-'));
});

describe('comparePng', () => {
  it('passes identical images', async () => {
    const a = await png('same-a');
    const b = await png('same-b');
    const result = await comparePng(a, b, { diffPath: join(dir, 'same.diff.png') });
    expect(result).toMatchObject({ pass: true, diffPixels: 0, sameSize: true });
    expect(result.diffPath).toBeUndefined();
  });

  it('fails a single changed pixel and writes a diff image', async () => {
    const expected = await png('one-expected');
    const actual = await png('one-actual', (data) => {
      data[(3 * 8 + 5) * 4] = 255;
    });
    const diffPath = join(dir, 'one.diff.png');
    const result = await comparePng(actual, expected, { diffPath });
    expect(result).toMatchObject({ pass: false, diffPixels: 1, maxChannelDelta: 215 });
    expect((await stat(diffPath)).size).toBeGreaterThan(0);
  });

  it('accepts a difference within the channel tolerance', async () => {
    const expected = await png('tol-expected');
    const actual = await png('tol-actual', (data) => {
      data[0] = 42;
    });
    expect((await comparePng(actual, expected)).pass).toBe(true);
  });

  it('fails images of different sizes', async () => {
    const result = await comparePng(await png('small'), await png('large', undefined, 9));
    expect(result).toMatchObject({ pass: false, sameSize: false });
  });
});

describe('GOLDEN_CASES', () => {
  it('covers 4 templates (changelog since Q3) × 3 ratios with distinct files', () => {
    expect(GOLDEN_CASES).toHaveLength(12);
    expect(new Set(GOLDEN_CASES.map((golden) => golden.file)).size).toBe(12);
  });
});
