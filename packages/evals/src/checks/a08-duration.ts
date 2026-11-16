import { totalFrames, videoForRatio } from '@shipreel/compositions';
import type { Ratio } from '@shipreel/schema';
import { VIDEO_FPS } from '@shipreel/schema';

import type { Check } from './types.js';
import { notApplicable, verdict } from './types.js';
import { videoStoryboard } from './timing.js';

export const VIDEO_MIN_SECONDS = 15;
export const VIDEO_MAX_SECONDS = 30;
/** Q3 (founder 2026-10-22): a 16:9 video may run up to 40 s; 9:16 and 4:5 stay ≤ 30 s (BACKLOG D22). */
export const WIDE_VIDEO_MAX_SECONDS = 40;

/**
 * A08: each video lasts 15–30 s, a 16:9 one up to 40 s (after the motion plan and, for a changelog's portrait
 * videos, the condense step). Ratios: the kit's video ratios, else 16:9.
 */
export const A08: Check = {
  id: 'A08',
  title: 'Video length 15–30 s (16:9 up to 40 s)',
  safety: false,
  run({ kit }) {
    const board = videoStoryboard(kit);
    if (board === undefined) {
      return notApplicable('no storyboard');
    }
    const ratios: readonly Ratio[] =
      kit.selection !== undefined && kit.selection.videoRatios.length > 0
        ? kit.selection.videoRatios
        : ['16:9'];
    const problems: string[] = [];
    const labels: string[] = [];
    for (const ratio of ratios) {
      const seconds = totalFrames(videoForRatio(board, ratio)) / VIDEO_FPS;
      const max = ratio === '16:9' ? WIDE_VIDEO_MAX_SECONDS : VIDEO_MAX_SECONDS;
      const label = `${seconds.toFixed(1)} s`;
      labels.push(ratios.length > 1 ? `${ratio} ${label}` : label);
      if (seconds < VIDEO_MIN_SECONDS || seconds > max) {
        problems.push(
          `${ratios.length > 1 ? `${ratio} ` : ''}video is ${label} (outside ${String(VIDEO_MIN_SECONDS)}–${String(max)} s)`,
        );
      }
    }
    return verdict(problems, labels);
  },
};
