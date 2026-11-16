import { z } from 'zod';

import type { Box } from './primitives.js';
import { IdSchema } from './primitives.js';

// Footage timeline (ARCHITECTURE §5 `ingest.upload`, §8 stable frames): a recording sampled at 10 fps on a small
// grayscale copy. `packages/media` writes it; the storyboard step and the CLI read it through the pure helpers below
// to pick settled frames (stills, covers, GIF start, clip starts), notice when a key moment ends, and keep captions
// off dense UI.

export const TIMELINE_STEP_MS = 100;
export const DENSITY_STEP_MS = 500;
export const DENSITY_COLS = 12;
export const DENSITY_ROWS = 8;

export const FootageTimelineSchema = z.object({
  assetId: IdSchema,
  /** 0 for screenshots (one sample). */
  durationMs: z.int().min(0),
  stepMs: z.literal(TIMELINE_STEP_MS),
  /** Mean absolute luminance change from the previous sample, 0–1. The first sample is 0. */
  diffs: z.array(z.number().min(0).max(1)).min(1),
  /** Loading-skeleton score per sample, 0–1: share of the frame covered by flat, low-contrast bars and cards. */
  skeleton: z.array(z.number().min(0).max(1)).min(1),
  /** Edge density per cell (share of strong-gradient pixels), sampled every DENSITY_STEP_MS, row-major. */
  density: z.object({
    stepMs: z.literal(DENSITY_STEP_MS),
    cols: z.literal(DENSITY_COLS),
    rows: z.literal(DENSITY_ROWS),
    grids: z.array(z.array(z.number().min(0).max(1)).length(DENSITY_COLS * DENSITY_ROWS)).min(1),
  }),
});
export type FootageTimeline = z.infer<typeof FootageTimelineSchema>;

/**
 * Thresholds for "visually settled" (calibrated on the founder's Vela recording and synthetic fixtures; see the media
 * tests). A frame is settled when its change from the previous and to the next sample stays under `maxDiff` and no
 * loading skeleton is visible.
 */
export const STABLE_FRAME = {
  maxDiff: 0.006,
  maxSkeleton: 0.035,
  /** A change this large (page navigation, a panel replaced) ends a key moment. */
  majorChange: 0.035,
  /** How far after the nominal time the picker looks for a settled frame. */
  searchMs: 3000,
  /** Key-moment stills may look further ahead, up to the next key moment (a long load settles late). */
  stillSearchMs: 8000,
} as const;

/** Edge density above which a caption band over full-bleed footage would sit on dense UI. */
export const DENSE_UI = 0.09;

export interface FramePick {
  readonly atMs: number;
  /** False when no settled frame was found in the window and the nominal time was kept. */
  readonly settled: boolean;
}

const clampIndex = (timeline: FootageTimeline, index: number): number =>
  Math.min(timeline.diffs.length - 1, Math.max(0, index));

function isSettled(timeline: FootageTimeline, index: number): boolean {
  const here = timeline.diffs[index] ?? 1;
  const next = timeline.diffs[index + 1] ?? here;
  const skeleton = timeline.skeleton[index] ?? 1;
  return (
    here <= STABLE_FRAME.maxDiff &&
    next <= STABLE_FRAME.maxDiff &&
    skeleton < STABLE_FRAME.maxSkeleton
  );
}

/**
 * The first settled sample at or after `fromMs` and no later than `untilMs` (default `fromMs + searchMs`, and never
 * past the footage). Without one, the sample nearest `fromMs` (`settled: false`).
 */
export function settledFrameAt(
  timeline: FootageTimeline,
  fromMs: number,
  untilMs: number = fromMs + STABLE_FRAME.searchMs,
): FramePick {
  const step = timeline.stepMs;
  const first = clampIndex(timeline, Math.ceil(fromMs / step));
  const last = clampIndex(timeline, Math.floor(Math.min(untilMs, timeline.durationMs) / step));
  for (let index = first; index <= last; index += 1) {
    if (isSettled(timeline, index)) {
      return { atMs: index * step, settled: true };
    }
  }
  return { atMs: clampIndex(timeline, Math.round(fromMs / step)) * step, settled: false };
}

/**
 * When the view around `fromMs` stops holding: the first later sample whose change is a major one (page or panel
 * replaced). The footage duration when nothing major happens.
 */
export function holdUntilMs(timeline: FootageTimeline, fromMs: number): number {
  const step = timeline.stepMs;
  for (let index = Math.floor(fromMs / step) + 1; index < timeline.diffs.length; index += 1) {
    if ((timeline.diffs[index] ?? 0) >= STABLE_FRAME.majorChange) {
      return index * step;
    }
  }
  return timeline.durationMs;
}

/** Mean edge density inside `box` (0–1 coordinates of the source frame) at the grid sampled nearest `atMs`. */
export function densityIn(timeline: FootageTimeline, atMs: number, box: Box): number {
  const { grids, cols, rows, stepMs } = timeline.density;
  const grid = grids[Math.min(grids.length - 1, Math.max(0, Math.round(atMs / stepMs)))] ?? [];
  const [x, y, w, h] = box;
  let weighted = 0;
  let area = 0;
  for (let row = 0; row < rows; row += 1) {
    const top = row / rows;
    const overlapY = Math.max(0, Math.min(y + h, top + 1 / rows) - Math.max(y, top));
    if (overlapY === 0) {
      continue;
    }
    for (let col = 0; col < cols; col += 1) {
      const left = col / cols;
      const overlapX = Math.max(0, Math.min(x + w, left + 1 / cols) - Math.max(x, left));
      const overlap = overlapX * overlapY;
      if (overlap > 0) {
        weighted += overlap * (grid[row * cols + col] ?? 0);
        area += overlap;
      }
    }
  }
  return area === 0 ? 0 : weighted / area;
}

/** A density cell counts as still when its density moves less than this during a clip. */
const STILL_CELL_RANGE = 0.004;
/** …and it shows something (an empty background is not a band). */
const STILL_CELL_MIN = 0.02;

/**
 * Share of `box` covered by still content during [fromMs, toMs]: density cells that show something and do not change
 * across the clip (a page's own banner, a sticky bar). Full-bleed crops keep these out of the view when they can
 * (Q3 A4). 0 without at least two density samples in the clip.
 */
export function stillShareIn(
  timeline: FootageTimeline,
  fromMs: number,
  toMs: number,
  box: Box,
): number {
  const { grids, cols, rows, stepMs } = timeline.density;
  const first = Math.max(0, Math.round(fromMs / stepMs));
  const last = Math.min(grids.length - 1, Math.round(toMs / stepMs));
  if (last <= first) {
    return 0;
  }
  const clip = grids.slice(first, last + 1);
  const [x, y, w, h] = box;
  let still = 0;
  let area = 0;
  for (let row = 0; row < rows; row += 1) {
    const top = row / rows;
    const overlapY = Math.max(0, Math.min(y + h, top + 1 / rows) - Math.max(y, top));
    if (overlapY === 0) {
      continue;
    }
    for (let col = 0; col < cols; col += 1) {
      const left = col / cols;
      const overlap = Math.max(0, Math.min(x + w, left + 1 / cols) - Math.max(x, left)) * overlapY;
      if (overlap === 0) {
        continue;
      }
      const values = clip.map((grid) => grid[row * cols + col] ?? 0);
      const min = Math.min(...values);
      const max = Math.max(...values);
      if (max - min < STILL_CELL_RANGE && min >= STILL_CELL_MIN) {
        still += overlap;
      }
      area += overlap;
    }
  }
  return area === 0 ? 0 : still / area;
}
