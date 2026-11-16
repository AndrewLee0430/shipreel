import { describe, expect, it } from 'vitest';

import { alignMusic, musicPlacement } from './music.js';
import { SceneSchema } from './storyboard.js';
import { SHOT_RECIPE_COUNT, ShotChoiceSchema } from './shots.js';
import type { FootageTimeline } from './timeline.js';
import {
  DENSITY_COLS,
  DENSITY_ROWS,
  densityIn,
  FootageTimelineSchema,
  holdUntilMs,
  settledFrameAt,
  STABLE_FRAME,
} from './timeline.js';

const CELLS = DENSITY_COLS * DENSITY_ROWS;

/** 4 s timeline: motion until 1.2 s, a skeleton until 2.0 s, a page change at 3.0 s. */
function timeline(): FootageTimeline {
  const diffs = Array.from({ length: 41 }, (_, i) => {
    if (i === 0) return 0;
    if (i <= 12) return 0.03;
    if (i === 30) return 0.2;
    return 0.001;
  });
  const skeleton = Array.from({ length: 41 }, (_, i) => (i < 20 ? 0.3 : 0));
  const dense = Array.from({ length: CELLS }, (_, cell) => (cell < CELLS / 2 ? 0.3 : 0.01));
  return FootageTimelineSchema.parse({
    assetId: 'rec-1',
    durationMs: 4000,
    stepMs: 100,
    diffs,
    skeleton,
    density: {
      stepMs: 500,
      cols: DENSITY_COLS,
      rows: DENSITY_ROWS,
      grids: Array.from({ length: 9 }, () => dense),
    },
  });
}

describe('settledFrameAt', () => {
  it('skips moving and skeleton frames and returns the first settled one', () => {
    expect(settledFrameAt(timeline(), 0)).toEqual({ atMs: 2000, settled: true });
  });

  it('keeps a frame that is already settled', () => {
    expect(settledFrameAt(timeline(), 2500)).toEqual({ atMs: 2500, settled: true });
  });

  it('falls back to the nearest frame when the window has no settled frame', () => {
    expect(settledFrameAt(timeline(), 340, 1500)).toEqual({ atMs: 300, settled: false });
  });

  it('never looks past the footage', () => {
    expect(settledFrameAt(timeline(), 3990).atMs).toBeLessThanOrEqual(4000);
  });

  it('treats the change into a frame and out of it alike', () => {
    const t = timeline();
    // Sample 29 is calm but sample 30 is a page change, so 29 is not settled.
    expect(settledFrameAt(t, 2900, 2900).settled).toBe(false);
    expect(STABLE_FRAME.maxDiff).toBeLessThan(STABLE_FRAME.majorChange);
  });
});

describe('holdUntilMs', () => {
  it('ends the hold at the next major change, else at the end of the footage', () => {
    expect(holdUntilMs(timeline(), 2000)).toBe(3000);
    expect(holdUntilMs(timeline(), 3100)).toBe(4000);
  });
});

describe('densityIn', () => {
  it('averages the cells under the box', () => {
    expect(densityIn(timeline(), 2000, [0, 0, 1, 0.5])).toBeCloseTo(0.3);
    expect(densityIn(timeline(), 2000, [0, 0.5, 1, 0.5])).toBeCloseTo(0.01);
    expect(densityIn(timeline(), 2000, [0, 0.25, 1, 0.5])).toBeCloseTo(0.155);
  });
});

describe('scene still and shot', () => {
  const base = {
    id: 'showcase-1',
    kind: 'showcase' as const,
    durationFrames: 105,
    source: { assetId: 'rec-1', startMs: 0, endMs: 3500 },
    captions: { en: 'Open the report' },
  };

  it('accepts a still inside the scene and a full shot choice', () => {
    const scene = SceneSchema.parse({
      ...base,
      still: { atMs: 2000 },
      shot: {
        entrance: 'settle',
        camera: 'glide',
        text: 'blur-rise',
        transition: 'cut',
        framing: 'bleed',
        captionBand: 'top',
      },
    });
    expect(scene.still?.atMs).toBe(2000);
  });

  it('takes a still anywhere in the source asset, only with footage; a camera needs footage too', () => {
    expect(SceneSchema.safeParse({ ...base, still: { atMs: 9400 } }).success).toBe(true);
    const noSource = { id: base.id, kind: base.kind, durationFrames: 105, captions: base.captions };
    expect(SceneSchema.safeParse({ ...noSource, still: { atMs: 100 } }).success).toBe(false);
    expect(
      SceneSchema.safeParse({
        ...noSource,
        shot: { entrance: 'settle', camera: 'glide', text: 'drop', transition: 'cut' },
      }).success,
    ).toBe(false);
  });

  it('allows a caption band only on full-bleed footage, and ports 20–30 recipes', () => {
    expect(
      ShotChoiceSchema.safeParse({
        entrance: 'settle',
        text: 'drop',
        transition: 'cut',
        captionBand: 'top',
      }).success,
    ).toBe(false);
    // PRD F-6 asks for 20–30; Q2 added ten transitions for the render-time levels (BACKLOG Doc sync).
    expect(SHOT_RECIPE_COUNT).toBe(39);
  });
});

describe('music alignment', () => {
  const track = {
    id: 't',
    durationMs: 55_000,
    drops: [
      { atMs: 8_000, strengthDb: 6 },
      { atMs: 30_000, strengthDb: 9 },
      { atMs: 50_000, strengthDb: 12 },
    ],
  };

  it('lands the strongest usable drop on the claim scene', () => {
    // A 20 s video whose claim starts at 14 s: the 50 s drop would run past the end, so 30 s is used.
    expect(alignMusic(track, 14_000, 20_000)).toEqual({ offsetMs: 16_000, dropMs: 30_000 });
  });

  it('never starts before the track and falls back to the start without a usable drop', () => {
    expect(alignMusic({ ...track, drops: [{ atMs: 5_000, strengthDb: 9 }] }, 14_000, 20_000)).toBe(
      undefined,
    );
    expect(musicPlacement({ ...track, drops: [] }, 14_000, 20_000)).toEqual({ offsetMs: 0 });
    expect(musicPlacement({ ...track, durationMs: 15_000, drops: [] }, 14_000, 20_000)).toBe(
      undefined,
    );
  });
});
