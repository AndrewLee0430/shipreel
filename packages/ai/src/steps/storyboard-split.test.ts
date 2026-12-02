import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { createReplayClient, DEFAULT_FIXTURES_DIR } from '../replay.js';
import { fixtureInput, storyboardFixtures } from '../testing/storyboard-fixtures.js';
import { storyboard } from './storyboard.js';

// T16: `storyboard()` (now `sceneText` + `storyboardFromText`) gives the same storyboard and flags as before the
// split for every recorded storyboard fixture. The snapshot holds one hash per fixture, written by the code before
// the split (packages/ai at 5e077ad), so any change to the output shows here. The 3 storyboard/v3 fixtures of kits
// started from an angle (S7-W1.1, T31) came after the split; their hashes were written by the split code.
// S7-W1.2: the 16 changelog fixtures (6 of v2, 10 of v3) with an intro subtitle or chapter-1 description over its
// limit now carry the shortened line (guardrail 3, recorded `shorten` fixtures); their hashes were re-written then,
// the other 23 are unchanged. T46 (B11) re-wrote all 39: every fixture shows footage, and its clips now end on their
// key stills and its full-bleed views keep the key region clear of the caption (no scene text changed).

const hash = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);

describe('storyboard() across the split (T16)', () => {
  it('gives the same storyboard and flags for every recorded storyboard fixture', async () => {
    const client = createReplayClient({ fixturesDir: DEFAULT_FIXTURES_DIR });
    const hashes: Record<string, string> = {};
    for (const { name, version, fingerprint } of await storyboardFixtures()) {
      const result = await storyboard(fixtureInput(version, fingerprint), { client });
      hashes[name] = hash(result.data);
    }
    expect(Object.keys(hashes)).toHaveLength(39);
    expect(hashes).toMatchSnapshot();
  });
});
