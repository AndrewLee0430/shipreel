import { readingLength } from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import { createReplayClient, DEFAULT_FIXTURES_DIR } from '../replay.js';
import { fixtureInput, storyboardFixtures } from '../testing/storyboard-fixtures.js';
import { sceneText } from './storyboard.js';

// S7-W1.2: every line the 20 s preview shows fits the limit it shows, or carries a `length` flag (guardrail 3 could
// not shorten it), for every recorded storyboard fixture.

describe('scene text limits (S7-W1.2)', () => {
  it('every line the preview shows fits its limit, or is flagged over-limit', async () => {
    const client = createReplayClient({ fixturesDir: DEFAULT_FIXTURES_DIR });
    const over: string[] = [];
    for (const { name, version, fingerprint } of await storyboardFixtures()) {
      const { data } = await sceneText(fixtureInput(version, fingerprint), { client });
      for (const scene of data.scenes) {
        for (const [field, limits] of Object.entries(scene.limits)) {
          for (const [locale, limit] of Object.entries(limits)) {
            const text = scene[field as 'captions' | 'subtitle' | 'eyebrow']?.[locale as 'en'];
            const key = `scenes.${scene.id}.${field}.${locale}`;
            const flagged = data.flags.some(
              (flag) => flag.reason === 'length' && flag.field === key,
            );
            if (text !== undefined && readingLength(text) > limit && !flagged) {
              over.push(
                `${name} ${key} ${String(scene.durationFrames)}f: ${String(readingLength(text))} > ${String(limit)} "${text}"`,
              );
            }
          }
        }
      }
    }
    expect(over).toEqual([]);
  });

  it('fits the acme-export-demo opening line (founder test 2026-11-09: 38 / 34 before any edit)', async () => {
    const client = createReplayClient({ fixturesDir: DEFAULT_FIXTURES_DIR });
    const fixtures = (await storyboardFixtures()).filter(
      ({ name }) => name === 'v3/writer-51319b380856417e.json',
    );
    expect(fixtures).toHaveLength(1);
    for (const { version, fingerprint } of fixtures) {
      const { data, calls } = await sceneText(fixtureInput(version, fingerprint), { client });
      const intro = data.scenes[0];
      expect([intro?.id, intro?.durationFrames, intro?.limits.subtitle?.en]).toEqual([
        'intro',
        60,
        34,
      ]);
      // Written as "Export saved reports to CSV, filters intact." (38); one LLM_MODEL_CHEAP pass.
      expect(intro?.subtitle?.en).toBe('Export reports CSV, filters kept');
      expect(readingLength(intro?.subtitle?.en ?? '')).toBeLessThanOrEqual(34);
      expect(data.flags.filter((flag) => flag.reason === 'length')).toEqual([]);
      expect(calls.map((call) => [call.task, call.role])).toEqual([
        ['storyboard', 'writer'],
        ['shorten', 'cheap'],
      ]);
    }
  });
});
