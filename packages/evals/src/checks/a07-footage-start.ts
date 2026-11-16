import { firstFootageFrame } from '@shipreel/compositions';
import { CHANGELOG_FIRST_FOOTAGE_MAX_FRAME } from '@shipreel/schema';

import type { Check } from './types.js';
import { notApplicable, verdict } from './types.js';
import { videoStoryboard } from './timing.js';

/** First showcase within this many frames (3 s at 30 fps). */
export const FOOTAGE_START_MAX_FRAMES = 90;

/**
 * A07: with product footage, the first showcase starts within 3 s (90 frames) of the rendered video; a changelog
 * opens with its intro and first chapter card, so within 5 s (Q3, BACKLOG D22).
 */
export const A07: Check = {
  id: 'A07',
  title: 'Product footage within the first 3 s',
  safety: false,
  run({ kit }) {
    const board = videoStoryboard(kit);
    if (board === undefined) {
      return notApplicable('no storyboard');
    }
    const first = firstFootageFrame(board);
    if (first === undefined) {
      return notApplicable('no product footage in the storyboard');
    }
    const max =
      board.templateId === 'changelog'
        ? CHANGELOG_FIRST_FOOTAGE_MAX_FRAME
        : FOOTAGE_START_MAX_FRAMES;
    return verdict(
      first <= max ? [] : [`first footage at frame ${String(first)} (> ${String(max)})`],
      [`first footage at frame ${String(first)}`],
    );
  },
};
