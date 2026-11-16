import { copyFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { baselineDir, comparePng, GOLDEN_CASES, runGolden } from './node/golden.js';

// Golden stills (BACKLOG T6): real renders compared with fixtures/baselines/<platform>/. Platforms without baselines
// skip (text rasterizes differently per OS); `pnpm baselines --update-baselines` writes them on purpose.

const golden = await runGolden({ outDir: await mkdtemp(join(tmpdir(), 'shipreel-golden-test-')) });

describe.skipIf(!golden.compared)(`golden stills (${process.platform})`, () => {
  it.each(golden.results.map((result) => [result.golden.file, result] as const))(
    '%s matches its baseline',
    (_file, result) => {
      expect(result.compare?.pass, result.compare?.diffPath ?? 'size differs').toBe(true);
    },
  );

  it('fails when one pixel of a baseline changes', async () => {
    const [first] = GOLDEN_CASES;
    const result = golden.results[0];
    if (first === undefined || result === undefined) {
      throw new Error('no golden cases');
    }
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-golden-px-'));
    const changed = join(dir, first.file);
    await copyFile(join(baselineDir(), first.file), join(dir, 'original.png'));
    const { data, info } = await sharp(join(dir, 'original.png'))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const i = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * 4;
    data[i] = (data[i] ?? 0) > 127 ? 0 : 255;
    await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
      .png()
      .toFile(changed);
    const compare = await comparePng(changed, result.actual, {
      diffPath: join(dir, 'px.diff.png'),
    });
    expect(compare).toMatchObject({ pass: false, diffPixels: 1 });
  });
});
