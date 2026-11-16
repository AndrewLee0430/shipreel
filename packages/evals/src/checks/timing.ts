import { resolveMusicTrack } from '@shipreel/audio';
import { planMotion } from '@shipreel/compositions';
import type { Storyboard } from '@shipreel/schema';

import type { KitArtifacts } from '../artifacts.js';

/** The storyboard the videos render: the motion plan (varied transitions re-time scenes onto the beat, Q2). */
export function videoStoryboard(kit: KitArtifacts): Storyboard | undefined {
  const storyboard = kit.storyboard;
  if (storyboard === undefined) {
    return undefined;
  }
  const proof = kit.brief?.proofMoment;
  return planMotion(storyboard, {
    track: resolveMusicTrack(storyboard.audio?.musicTrackId),
    ...(proof === undefined ? {} : { proof }),
  }).storyboard;
}
