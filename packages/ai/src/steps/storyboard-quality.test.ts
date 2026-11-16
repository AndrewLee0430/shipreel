import type {
  Brief,
  FootageTimeline,
  MusicTrackInfo,
  ProductUnderstanding,
  Scene,
} from '@shipreel/schema';
import {
  alignMusic,
  BOLD_SHOTS,
  DENSITY_COLS,
  DENSITY_ROWS,
  FootageTimelineSchema,
  stillShareIn,
  StoryboardSchema,
  VIDEO_FPS,
} from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import { createFakeClient } from '../testing/fake-client.js';
import { planShots, seededRandom } from './shots.js';
import type { StoryboardInput } from './storyboard.js';
import { cropWindow, keyStillAt, storyboard, zoomBoxFor } from './storyboard.js';

// Q1 storyboard behaviour (ARCHITECTURE §8 v1.6): no replay, settled stills and clip starts, continuous zooms with a
// pull-back, seeded shots, caption bands off dense UI, and the music pick.

type Span = readonly [number, number];

/** A 10 fps timeline: `moving` spans change every frame, `skeleton` spans show placeholders, `major` are page changes. */
function timeline(options: {
  durationMs: number;
  moving?: readonly Span[];
  skeleton?: readonly Span[];
  major?: readonly number[];
  /** Edge density per (row, col); default empty. */
  density?: (row: number, col: number) => number;
}): FootageTimeline {
  const samples = Math.floor(options.durationMs / 100) + 1;
  const inside = (spans: readonly Span[] | undefined, ms: number): boolean =>
    (spans ?? []).some(([from, to]) => ms >= from && ms < to);
  const grid = Array.from({ length: DENSITY_COLS * DENSITY_ROWS }, (_, cell) =>
    options.density === undefined
      ? 0
      : options.density(Math.floor(cell / DENSITY_COLS), cell % DENSITY_COLS),
  );
  return FootageTimelineSchema.parse({
    assetId: 'rec',
    durationMs: options.durationMs,
    stepMs: 100,
    diffs: Array.from({ length: samples }, (_, i) => {
      const ms = i * 100;
      if (i === 0) return 0;
      if ((options.major ?? []).includes(ms)) return 0.2;
      return inside(options.moving, ms) ? 0.02 : 0.001;
    }),
    skeleton: Array.from({ length: samples }, (_, i) =>
      inside(options.skeleton, i * 100) ? 0.2 : 0,
    ),
    density: {
      stepMs: 500,
      cols: DENSITY_COLS,
      rows: DENSITY_ROWS,
      grids: Array.from({ length: Math.floor(options.durationMs / 500) + 1 }, () => grid),
    },
  });
}

const box = (x: number, y: number, w: number, h: number): [number, number, number, number] => [
  x,
  y,
  w,
  h,
];

/** The founder's Vela recording, in short: moments at 0, 2 and 10 s; a skeleton loads until 8.8 s. */
const vela: ProductUnderstanding = {
  summary: 'Ask medical questions in plain language and get sourced answers.',
  audienceGuess: 'new_users',
  keyMoments: [
    {
      assetId: 'rec',
      atMs: 0,
      box: box(0.05, 0.34, 0.52, 0.53),
      reason: 'A question is submitted',
    },
    { assetId: 'rec', atMs: 2000, box: box(0.04, 0.27, 0.53, 0.45), reason: 'A summary appears' },
    { assetId: 'rec', atMs: 10_000, box: box(0.62, 0.28, 0.33, 0.58), reason: 'References show' },
  ],
};
const velaTimeline = timeline({
  durationMs: 13_800,
  moving: [[0, 9300]],
  skeleton: [[0, 8800]],
});

const brief: Brief = {
  audience: 'new_users',
  claim: 'Ask in plain language, get sourced answers',
  proofMoment: vela.keyMoments[1],
  cta: { label: 'Try Vela', url: 'https://vela.example' },
  hooks: {},
  userProvidedFacts: [],
  flags: [],
};

const answer = {
  hook: [{ locale: 'en', text: 'Ask Vela in plain language' }],
  showcases: [
    // The model lists them out of time order; the storyboard plays them forward.
    { momentIndex: 1, captions: [{ locale: 'en', text: 'A summary appears with citations' }] },
    { momentIndex: 0, captions: [{ locale: 'en', text: 'Submit a medical question' }] },
    { momentIndex: 2, captions: [{ locale: 'en', text: 'References show in the sidebar' }] },
  ],
  claim: [{ locale: 'en', text: 'ignored' }],
  cta: [{ locale: 'en', text: 'ignored' }],
};

const input: StoryboardInput = {
  kitId: 'real-en',
  brandKitId: 'brand-1',
  brief,
  understanding: vela,
  updateText: 'Ask medical questions in natural language and get answers with sources.',
  templateId: 'feature-drop',
  templateVersion: '2.0.0',
  locales: ['en'],
  assets: { rec: { kind: 'recording', durationMs: 13_800, width: 1440, height: 828 } },
  timelines: { rec: velaTimeline },
};

async function build(overrides: Partial<StoryboardInput> = {}, reply: unknown = answer) {
  const client = createFakeClient({ storyboard: reply });
  return (await storyboard({ ...input, ...overrides }, { client })).data.storyboard;
}

const showcases = (scenes: readonly Scene[]): Scene[] =>
  scenes.filter((scene) => scene.kind === 'showcase');

describe('clips: no replay, time order, continuous camera', () => {
  it('plays showcases in time order and never replays footage (real-en scenes 2–3)', async () => {
    const board = await build();
    const clips = showcases(board.scenes).map((scene) => scene.source);
    expect(showcases(board.scenes).map((scene) => scene.captions.en)).toEqual([
      'Submit a medical question',
      'A summary appears with citations',
      'References show in the sidebar',
    ]);
    for (let i = 1; i < clips.length; i += 1) {
      expect(clips[i]?.startMs ?? 0).toBeGreaterThanOrEqual(clips[i - 1]?.endMs ?? 0);
    }
    // The second moment (2 s) was already inside the first clip, so the second clip continues it.
    expect(clips[1]?.startMs).toBe(clips[0]?.endMs);
  });

  /** A 1.2:1 recording stays framed, so these show the camera plan before full-bleed views (Q3 A4). */
  const framed = {
    rec: { kind: 'recording' as const, durationMs: 13_800, width: 1200, height: 1000 },
  };

  it('continues the camera from the previous box instead of resetting the zoom', async () => {
    const board = await build({ assets: framed });
    const [first, second, third] = showcases(board.scenes);
    expect(second?.zoom?.keyframes[0]?.box).toEqual(first?.zoom?.keyframes.at(-1)?.box);
    expect(second?.zoom?.keyframes[0]?.box).not.toEqual([0, 0, 1, 1]);
    // The third clip jumps ahead in time, so it opens wide again.
    expect(third?.zoom?.keyframes[0]?.box).toEqual([0, 0, 1, 1]);
  });

  it('pulls back when the key moment ends early', async () => {
    const changing = timeline({ durationMs: 13_800, major: [1800] });
    const board = await build({ timelines: { rec: changing }, assets: framed });
    const first = showcases(board.scenes)[0];
    const keys = first?.zoom?.keyframes ?? [];
    expect(keys.at(-1)?.box).toEqual([0, 0, 1, 1]);
    expect(
      keys.some(
        (key) => key.box.join() === zoomBoxFor(vela.keyMoments[0]?.box ?? box(0, 0, 1, 1)).join(),
      ),
    ).toBe(true);
    const lastMs = keys.at(-1)?.atMs ?? 0;
    expect(lastMs).toBeLessThan(((first?.durationFrames ?? 0) / VIDEO_FPS) * 1000);
  });
});

describe('stills and clip starts', () => {
  it('takes the first settled frame after each moment; a moment that only shows a loading skeleton borrows the next still (B1)', async () => {
    const board = await build();
    const stills = showcases(board.scenes).map((scene) => scene.still?.atMs);
    // 0 s: the 3 s window is all skeleton and nothing settles before the 2 s moment, so it takes the 2 s moment's
    // still. 2 s: nothing within 3 s; the long window finds 9.3 s (before the 10 s moment). 10 s: already settled.
    expect(stills).toEqual([9300, 9300, 10_000]);
  });

  it('keyStillAt: short window first, even past the next moment; long window next; next moment only when loading', () => {
    const quick = timeline({ durationMs: 13_800, moving: [[0, 1500]] });
    // Settles at 1.5 s, which is past the 1 s moment: the short window ignores the next moment.
    expect(keyStillAt(quick, 0, [1000, 10_000])).toBe(1500);
    const slow = timeline({ durationMs: 13_800, moving: [[0, 5000]] });
    // Moving (not loading) for 5 s: the long window finds 5 s; no borrowing from the next moment.
    expect(keyStillAt(slow, 0, [10_000])).toBe(5000);
    expect(keyStillAt(slow, 0, [4000])).toBe(0);
    const loading = timeline({ durationMs: 13_800, moving: [[0, 9300]], skeleton: [[0, 8800]] });
    expect(keyStillAt(loading, 0, [2000, 10_000])).toBe(9300);
    expect(keyStillAt(loading, 0, [])).toBe(0);
    // Every moment inside the skeleton: the chain ends at the first one that settles.
    expect(keyStillAt(loading, 0, [2000, 4000, 10_000])).toBe(9300);
  });

  it('opens a clip on a settled frame when one is near', async () => {
    const opening = timeline({ durationMs: 13_800, moving: [[8000, 8800]] });
    const board = await build({ timelines: { rec: opening } });
    const third = showcases(board.scenes)[2];
    // Nominal start 8.5 s is mid-motion; the first settled frame is 8.8 s (within the 0.7 s nudge).
    expect(third?.source?.startMs).toBe(8800);
  });

  it('keeps the moment as still without a timeline', async () => {
    const board = await build({ timelines: {} });
    expect(showcases(board.scenes).map((scene) => scene.still?.atMs)).toEqual([0, 2000, 10_000]);
  });
});

describe('shots', () => {
  it('picks the same shots for the same kit and template, and different ones for another kit', async () => {
    const a = await build();
    const b = await build();
    const other = await build({ kitId: 'another-kit' });
    const picks = (scenes: readonly Scene[]) => scenes.map((scene) => scene.shot);
    expect(picks(a.scenes)).toEqual(picks(b.scenes));
    expect(picks(a.scenes)).not.toEqual(picks(other.scenes));
    expect(StoryboardSchema.safeParse(a).success).toBe(true);
    expect(a.scenes[0]?.shot?.transition).toBe('cut');
    for (const scene of a.scenes) {
      expect(scene.shot === undefined).toBe(false);
      expect(scene.shot?.camera === undefined).toBe(scene.source === undefined);
    }
  });

  it('uses only calm recipes for close storyboards and limits accents to once per video', () => {
    const scenes = Array.from({ length: 40 }, (_, i) => ({
      kind: i % 4 === 0 ? ('hook' as const) : ('showcase' as const),
      footage: 'recording' as const,
    }));
    for (const key of ['a', 'b', 'c', 'd']) {
      const close = planShots(scenes, seededRandom(key), {
        mode: 'close',
        bleedAllowed: scenes.map(() => true),
      });
      for (const shot of close) {
        for (const id of [shot.entrance, shot.text, shot.transition, shot.camera]) {
          expect(BOLD_SHOTS.has(id ?? '')).toBe(false);
        }
      }
      const creative = planShots(scenes, seededRandom(key), {
        mode: 'creative',
        bleedAllowed: scenes.map(() => true),
      });
      const count = (id: string) =>
        creative.filter((shot) => shot.transition === id || shot.camera === id).length;
      expect(count('flash')).toBeLessThanOrEqual(1);
      expect(count('punch')).toBeLessThanOrEqual(1);
      expect(count('freeze-annotate')).toBeLessThanOrEqual(1);
      creative.forEach((shot, i) => {
        if (i > 0) {
          expect(shot.text).not.toBe(creative[i - 1]?.text);
        }
      });
    }
  });

  // Q3 A4 (founder kit 2026-10-22): the 1766×1232 Plausible recording sat small in a framed card with the page's
  // own banner under it. Landscape recordings from 1.3:1 go full-bleed, cropped to 16:9 around the key region.
  it('crops every showcase of a 1.3–2.05:1 recording to a full-bleed 16:9 window with the caption at the bottom', async () => {
    const plausible = { kind: 'recording' as const, durationMs: 13_800, width: 1766, height: 1232 };
    const board = await build({ assets: { rec: plausible } });
    const aspect = 1766 / 1232;
    for (const scene of showcases(board.scenes)) {
      expect(scene.shot?.framing).toBe('bleed');
      expect(scene.shot?.captionBand).toBe('bottom');
      const opening = scene.zoom?.keyframes[0]?.box;
      expect(opening).toBeDefined();
      if (opening === undefined) continue;
      // Not the whole frame, and 16:9 in pixels unless it continues the previous clip's view.
      expect(opening).not.toEqual([0, 0, 1, 1]);
    }
    const [one, two] = showcases(board.scenes);
    // The second clip continues the first: it opens on the view the first ended on.
    expect(two?.zoom?.keyframes[0]?.box).toEqual(one?.zoom?.keyframes.at(-1)?.box);
    const first = one?.zoom?.keyframes[0]?.box ?? [0, 0, 0, 0];
    expect((first[2] * aspect) / first[3]).toBeCloseTo(16 / 9, 2);
  });

  it('cropWindow: holds the key region above the caption band and avoids still bands outside it', () => {
    const aspect = 1766 / 1232;
    // The founder kit's funnel moment: full width, so the window is the full width, at the top.
    const funnel = cropWindow(aspect, [0.04, 0.08, 0.92, 0.41]);
    expect(funnel[2]).toBe(1);
    expect(funnel[1]).toBeLessThanOrEqual(0.04);
    expect((funnel[2] * aspect) / funnel[3]).toBeCloseTo(16 / 9, 2);
    // The hover moment: a small box, so a window at least 0.6 wide around it, inside the source.
    const hover = cropWindow(aspect, [0.72, 0.34, 0.22, 0.19]);
    expect(hover[2]).toBeCloseTo(0.6, 4);
    expect(hover[0] + hover[2]).toBeLessThanOrEqual(1);
    expect(hover[0]).toBeLessThanOrEqual(0.68);
    const bottom = 0.34 + 0.19 + 0.04;
    expect(bottom).toBeLessThanOrEqual(hover[1] + hover[3] * 0.78 + 1e-4);
    // A still band below the region (a page banner): the window moves up to show less of it.
    const banner = (region: [number, number, number, number]): number =>
      region[1] + region[3] > 0.62 ? 1 : 0;
    const avoided = cropWindow(aspect, [0.72, 0.34, 0.22, 0.19], banner);
    expect(avoided[1]).toBeLessThan(hover[1]);
  });

  it('stillShareIn: counts cells that show something and do not change during the clip', () => {
    const banner = timeline({ durationMs: 4000, density: (row) => (row === 6 ? 0.2 : 0) });
    expect(stillShareIn(banner, 0, 4000, [0, 0.75, 1, 0.125])).toBe(1);
    expect(stillShareIn(banner, 0, 4000, [0, 0, 1, 0.5])).toBe(0);
  });

  it('never goes full-bleed on portrait footage', async () => {
    for (let i = 0; i < 10; i += 1) {
      const board = await build({
        kitId: `kit-${String(i)}`,
        assets: { rec: { kind: 'recording', durationMs: 13_800, width: 828, height: 1440 } },
      });
      expect(showcases(board.scenes).every((scene) => scene.shot?.framing === 'framed')).toBe(true);
    }
  });
});

describe('music', () => {
  const tracks: MusicTrackInfo[] = [
    { id: 'short', durationMs: 10_000, drops: [] },
    { id: 'early-drop', durationMs: 120_000, drops: [{ atMs: 3000, strengthDb: 9 }] },
    { id: 'late-drop', durationMs: 120_000, drops: [{ atMs: 40_000, strengthDb: 8 }] },
  ];

  it('picks a track whose drop lands on the claim scene', async () => {
    const board = await build({ music: tracks });
    expect(board.audio).toEqual({ musicTrackId: 'late-drop', sfx: true });
    const claimStart = board.scenes
      .slice(
        0,
        board.scenes.findIndex((scene) => scene.kind === 'claim'),
      )
      .reduce((sum, scene) => sum + scene.durationFrames, 0);
    const total = board.scenes.reduce((sum, scene) => sum + scene.durationFrames, 0);
    const late: MusicTrackInfo = {
      id: 'late-drop',
      durationMs: 120_000,
      drops: [{ atMs: 40_000, strengthDb: 8 }],
    };
    const aligned = alignMusic(
      late,
      Math.round((claimStart / VIDEO_FPS) * 1000),
      Math.round((total / VIDEO_FPS) * 1000),
    );
    expect(aligned?.dropMs).toBe(40_000);
  });

  it('falls back to a track that fits from its start, and stays silent without one', async () => {
    const board = await build({ music: tracks.slice(0, 2) });
    expect(board.audio?.musicTrackId).toBe('early-drop');
    expect((await build({ music: tracks.slice(0, 1) })).audio).toBeUndefined();
    expect((await build()).audio).toBeUndefined();
  });
});
