import { z } from 'zod';

// Music alignment (PRD F-9 v1.7, ARCHITECTURE §8 audio): the track starts at an offset chosen so its energy drop
// lands on the first frame of the claim scene. Pure and shared: the storyboard step uses it to pick a track that can
// be aligned, the render step uses it to cut the same offset, so both always agree.

/** What the storyboard and render steps need to know about a library track (from packages/audio library.json). */
/** The composer's music chip (UX3): which tracks the storyboard may pick; `none` means no music. */
export const MusicMoodSchema = z.enum(['upbeat', 'calm', 'none']);
export type MusicMood = z.infer<typeof MusicMoodSchema>;

/** Energy class of a library track; the mood chip selects the pool. */
export const TrackEnergySchema = z.enum(['upbeat', 'calm']);
export type TrackEnergy = z.infer<typeof TrackEnergySchema>;

export interface MusicTrackInfo {
  readonly id: string;
  readonly durationMs: number;
  /** Energy drops (sustained loudness rise), strongest first or in any order. */
  readonly drops: readonly { readonly atMs: number; readonly strengthDb: number }[];
  /** Tempo from the library analysis; varied transitions cut on its beat (absent or null: no beat grid). */
  readonly bpm?: number | null;
}

export interface MusicAlignment {
  /** Where in the track the video starts. */
  readonly offsetMs: number;
  /** The drop that lands on the claim scene, or undefined when the track only fits from its start. */
  readonly dropMs?: number;
}

/** Room left after the video ends (the mix fades out over the last second of the video). */
const TAIL_MS = 250;

/**
 * The offset that puts the strongest usable drop on `claimStartMs`. A drop is usable when it comes after the claim
 * start (so the offset is not negative) and the rest of the track still covers the video. Undefined when none is.
 */
export function alignMusic(
  track: MusicTrackInfo,
  claimStartMs: number,
  videoMs: number,
): MusicAlignment | undefined {
  const usable = track.drops
    .filter(
      (drop) =>
        drop.atMs >= claimStartMs &&
        drop.atMs - claimStartMs + videoMs <= track.durationMs - TAIL_MS,
    )
    .sort((a, b) => b.strengthDb - a.strengthDb || a.atMs - b.atMs);
  const best = usable[0];
  return best === undefined ? undefined : { offsetMs: best.atMs - claimStartMs, dropMs: best.atMs };
}

/** Alignment, or the track from its start when no drop fits and the track is long enough; undefined otherwise. */
export function musicPlacement(
  track: MusicTrackInfo,
  claimStartMs: number,
  videoMs: number,
): MusicAlignment | undefined {
  const aligned = alignMusic(track, claimStartMs, videoMs);
  if (aligned !== undefined) {
    return aligned;
  }
  return track.durationMs >= videoMs + TAIL_MS ? { offsetMs: 0 } : undefined;
}
