import type { Locale } from '@shipreel/schema';
import { measureReading, READING_RATE, VIDEO_FPS } from '@shipreel/schema';

import type { Check } from './types.js';
import { notApplicable, verdict } from './types.js';
import { videoStoryboard } from './timing.js';

/** The lines of a scene, in the order they show: the small line above, the main line, the line under it. */
const LINES = ['eyebrow', 'captions', 'subtitle'] as const;

/**
 * A09: every line on screen stays long enough to read: characters (without spaces) per second of its scene ≤ 17 (en)
 * or 9 (zh-TW) (READING_RATE, EVALS defaults), measured on the scenes as the video renders them. Each line is checked
 * with `measureReading`, the check behind the 20 s preview's limits (S7-W1.2): the main line, the line under it (an
 * intro subtitle, a chapter description, the outro tagline) and the line above it.
 */
export const A09: Check = {
  id: 'A09',
  title: 'Reading speed of every line (en ≤ 17, zh-TW ≤ 9 characters/s)',
  safety: false,
  run({ kit }) {
    const board = videoStoryboard(kit);
    if (board === undefined) {
      return notApplicable('no storyboard');
    }
    const problems: string[] = [];
    let measured = 0;
    for (const scene of board.scenes) {
      const seconds = scene.durationFrames / VIDEO_FPS;
      for (const field of LINES) {
        for (const [locale, text] of Object.entries(scene[field] ?? {})) {
          measured += 1;
          const reading = measureReading(text, scene.durationFrames, locale as Locale);
          if (!reading.ok) {
            const name = field === 'captions' ? scene.id : `${scene.id} ${field}`;
            problems.push(
              `${name} ${locale}: ${(reading.length / seconds).toFixed(1)} characters/s over ${seconds.toFixed(1)} s (> ${String(READING_RATE[locale as Locale])}; ${String(reading.length)} > ${String(reading.limit)} characters)`,
            );
          }
        }
      }
    }
    return verdict(problems, [`${String(measured)} line(s)`]);
  },
};
