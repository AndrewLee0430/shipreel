import type { Ratio, SceneKind, Storyboard } from '@shipreel/schema';

import { videoForRatio } from './changelog.js';
import { transitionFramesInto } from './motion.js';
import type { SceneTiming } from './timeline.js';
import { ENTRANCE_FRAMES, sceneTimings, SETTLE_FRAMES } from './timeline.js';

// Where each scene sits in a rendered video (S7-W5 C5): its first and last frame, and the frame at which its lines
// are fully on screen. The results page shows the ranges and seeks to that frame, so both must describe the video as
// it was rendered: the transition plan's storyboard (`planMotion`: varied transitions re-time the cuts) as the given
// ratio renders it (`videoForRatio`: a changelog's portrait videos shorten and may drop scenes). Pure.

export interface SceneTime {
  readonly sceneId: string;
  readonly kind: SceneKind;
  /** The scene's first frame in the video. */
  readonly from: number;
  readonly durationInFrames: number;
  /**
   * The first frame (of the video) at which the scene's lines are fully shown: after the transition into it and its
   * own entrance and text reveal, and still inside the scene.
   */
  readonly shownFrame: number;
}

/**
 * Frames into a scene before its lines are fully shown. The transition into it plays over its first frames while its
 * entrance and text reveal run, so the later of the two decides: a shot-library scene settles within `SETTLE_FRAMES`
 * (the same wait a still uses), a legacy scene within `ENTRANCE_FRAMES`. A scene shorter than that is shown on its
 * last frame.
 */
export function shownAfter(timing: SceneTiming): number {
  const entrance = timing.scene.shot === undefined ? ENTRANCE_FRAMES : SETTLE_FRAMES;
  return Math.min(
    timing.durationInFrames - 1,
    Math.max(transitionFramesInto(timing.scene), entrance),
  );
}

/** The scene times of a storyboard exactly as a video renders it (already planned and condensed for its ratio). */
export function sceneTimes(videoStoryboard: Storyboard): SceneTime[] {
  return sceneTimings(videoStoryboard).map((timing) => ({
    sceneId: timing.scene.id,
    kind: timing.scene.kind,
    from: timing.from,
    durationInFrames: timing.durationInFrames,
    shownFrame: timing.from + shownAfter(timing),
  }));
}

/**
 * The scene times of each video ratio, from the storyboard the videos render (`planMotion(...).storyboard`, or the
 * saved storyboard at the default level).
 */
export function videoSceneTimes(
  videoStoryboard: Storyboard,
  ratios: readonly Ratio[],
): Partial<Record<Ratio, SceneTime[]>> {
  return Object.fromEntries(
    ratios.map((ratio) => [ratio, sceneTimes(videoForRatio(videoStoryboard, ratio))]),
  );
}
