import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

// S7-W4 U3: no emoji anywhere in UX4. The string files (en, zh-TW) and the UX4 components hold none: no pictographs and
// no emoji presentation selector. Monochrome line icons (lucide-react) mark the progress steps, tabs and upload instead.

const EMOJI = /[\p{Extended_Pictographic}\u{FE0F}]/u;

async function emojiLines(path: string): Promise<string[]> {
  return (await readFile(path, 'utf8'))
    .split('\n')
    .flatMap((line, index) =>
      EMOJI.test(line) ? [`${path}:${String(index + 1)}: ${line.trim()}`] : [],
    );
}

describe('UX4 has no emoji', () => {
  it('in the en and zh-TW string files', async () => {
    const dir = import.meta.dirname;
    expect([
      ...(await emojiLines(join(dir, 'en.ts'))),
      ...(await emojiLines(join(dir, 'zh-TW.ts'))),
    ]).toEqual([]);
  });

  it('in the UX4 components', async () => {
    const dir = join(import.meta.dirname, '..', 'components', 'ux4');
    const files = (await readdir(dir)).filter(
      (name) => name.endsWith('.tsx') && !name.includes('.test.'),
    );
    expect(files.length).toBeGreaterThan(5);
    const found = (await Promise.all(files.map((name) => emojiLines(join(dir, name))))).flat();
    expect(found).toEqual([]);
  });

  it('the scan finds one when there is one', () => {
    expect(EMOJI.test('🎬 16:9 video')).toBe(true);
    expect(EMOJI.test('✍️ Your turn')).toBe(true);
    expect(EMOJI.test('16:9 video · ✓ 9:16 video · × remove')).toBe(false);
  });
});
