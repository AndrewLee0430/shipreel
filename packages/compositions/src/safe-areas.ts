import type { Ratio } from '@shipreel/schema';

import type { Rect } from './geometry.js';
import { BASE_SIZE, rect } from './geometry.js';

// The only source of safe areas (ARCHITECTURE §8, frontend rules). EVALS A04 imports the same file.
// Insets are fractions of the frame. No doc gives numbers yet, so these are conservative defaults:
// 9:16 takes the strictest of Reels, Shorts and TikTok (top bar, right action rail, bottom caption and
// buttons); 16:9 and 4:5 feeds have no overlays, so a title-safe margin is enough. BACKLOG D7.

export interface Insets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export const SAFE_AREAS: Readonly<Record<Ratio, Insets>> = {
  '16:9': { top: 0.05, right: 0.05, bottom: 0.07, left: 0.05 },
  '9:16': { top: 0.12, right: 0.14, bottom: 0.22, left: 0.06 },
  '4:5': { top: 0.06, right: 0.06, bottom: 0.08, left: 0.06 },
};

/** Safe area in base (1080p) pixels. */
export function safeRect(ratio: Ratio): Rect {
  const { width, height } = BASE_SIZE[ratio];
  const inset = SAFE_AREAS[ratio];
  return rect(
    width * inset.left,
    height * inset.top,
    width * (1 - inset.left - inset.right),
    height * (1 - inset.top - inset.bottom),
  );
}

/** Smallest text size allowed at 1080p (EVALS A05; 24 px once scaled to 720p). */
export const MIN_FONT_PX = 36;
