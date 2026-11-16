import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// Renders are only deterministic with Chrome's partial raster off (BACKLOG B2). Remotion has no option for extra
// Chrome flags, so patches/@remotion__renderer@*.patch adds the flag to both builds; this fails if an upgrade
// drops the patch.

const FLAG = '--disable-partial-raster';

describe('Chrome flags for deterministic renders', () => {
  it('the patched @remotion/renderer launches Chrome with partial raster off (ESM and CJS builds)', async () => {
    const esm = fileURLToPath(import.meta.resolve('@remotion/renderer'));
    const cjs = join(
      dirname(createRequire(import.meta.url).resolve('@remotion/renderer')),
      'open-browser.js',
    );
    for (const file of [esm, cjs]) {
      expect(await readFile(file, 'utf8'), file).toMatch(new RegExp(`['"]${FLAG}['"],`));
    }
  });
});
