import type {
  Box,
  Brief,
  FootageTimeline,
  MusicTrackInfo,
  ProductUnderstanding,
  Scene,
} from '@shipreel/schema';
import {
  alignMusic,
  belowSource,
  bleedFramingIssues,
  BOLD_SHOTS,
  CAMERA_SHOTS,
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
import {
  bleedWindow,
  cropWindow,
  keyStillAt,
  showcaseScenes,
  storyboard,
  zoomBoxFor,
} from './storyboard.js';

// Q1 storyboard behaviour (ARCHITECTURE §8 v1.6): no replay, settled stills and clip starts, continuous zooms, seeded
// shots, full-bleed crops, and the music pick. T46 (B11): each clip ends on its key still and holds it, and full-bleed
// views keep the key region in view and clear of the caption.

const FULL_BOX: Box = [0, 0, 1, 1];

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
    // B11: the first clip stops at the next moment (2 s); the second ends on its key still (9.3 s, the summary
    // settled), so it starts later than 2 s; the third moment (10 s) follows at once, so it continues the second.
    expect(clips[0]?.endMs).toBe(2000);
    expect(clips[1]?.endMs).toBe(9400);
    expect(clips[2]?.startMs).toBe(clips[1]?.endMs);
  });

  /** A 1.2:1 recording stays framed, so these show the camera plan before full-bleed views (Q3 A4). */
  const framed = {
    rec: { kind: 'recording' as const, durationMs: 13_800, width: 1200, height: 1000 },
  };

  it('continues the camera from the previous box instead of resetting the zoom', async () => {
    const board = await build({ assets: framed });
    const [first, second, third] = showcases(board.scenes);
    expect(third?.zoom?.keyframes[0]?.box).toEqual(second?.zoom?.keyframes.at(-1)?.box);
    expect(third?.zoom?.keyframes[0]?.box).not.toEqual([0, 0, 1, 1]);
    // The second clip starts well after the first one ends (it ends on its own key still), so it opens wide again.
    expect(second?.source?.startMs).toBeGreaterThan((first?.source?.endMs ?? 0) + 300);
    expect(second?.zoom?.keyframes[0]?.box).toEqual([0, 0, 1, 1]);
  });

  it('holds the key region instead of pulling back: the clip stops before the screen changes (B11)', async () => {
    const changing = timeline({ durationMs: 13_800, major: [1800] });
    const board = await build({ timelines: { rec: changing }, assets: framed });
    const first = showcases(board.scenes)[0];
    const keys = first?.zoom?.keyframes ?? [];
    // The camera lands on the key region and stays there; the footage freezes on the key still (0 s).
    expect(keys.at(-1)?.box).toEqual(zoomBoxFor(vela.keyMoments[0]?.box ?? box(0, 0, 1, 1)));
    expect(first?.source?.endMs).toBeLessThan(1800);
  });
});

/** The acme export recording of the T42–T44 live kits (B11): 1280×720, 15.5 s; the export dialog opens at 7.6 s
 * (the menu closes) and closes at 13 s, when the download toast appears at the bottom right. */
const acme: ProductUnderstanding = {
  summary: 'Saved reports export to CSV in one click.',
  audienceGuess: 'existing_users',
  keyMoments: [
    { assetId: 'rec', atMs: 6000, box: box(0.8, 0.12, 0.1999, 0.26), reason: 'The menu opens' },
    { assetId: 'rec', atMs: 8000, box: box(0.33, 0.35, 0.33, 0.3), reason: 'The export dialog' },
    { assetId: 'rec', atMs: 12_000, box: box(0.33, 0.33, 0.33, 0.33), reason: 'Ready to download' },
    { assetId: 'rec', atMs: 14_000, box: box(0.76, 0.88, 0.22, 0.12), reason: 'Downloaded' },
  ],
};
const acmeAsset = { kind: 'recording' as const, durationMs: 15_500, width: 1280, height: 720 };
const acmeInput: StoryboardInput = {
  ...input,
  kitId: 'acme',
  understanding: acme,
  brief: { ...brief, proofMoment: acme.keyMoments[3] },
  assets: { rec: acmeAsset },
  timelines: { rec: timeline({ durationMs: 15_500, major: [7600, 13_000] }) },
};
const acmeAnswer = {
  ...answer,
  showcases: [0, 2, 3].map((momentIndex) => ({
    momentIndex,
    captions: [{ locale: 'en', text: acme.keyMoments[momentIndex]?.reason ?? '' }],
  })),
};

/** A showcase of acme key moment `index` that lasts `frames`. */
function acmeShowcase(index: number, frames: number) {
  const moment = acme.keyMoments[index];
  if (moment === undefined) {
    throw new Error(`no acme moment ${String(index)}`);
  }
  return { id: `showcase-${String(index)}`, moment, asset: acmeAsset, frames, captions: {} };
}

describe('B11: a showcase holds the state its key moment captures', () => {
  it('ends each clip on its key still and freezes there: no footage after the moment (menu, ready, downloaded)', () => {
    const scenes = showcaseScenes(
      [acmeShowcase(0, 126), acmeShowcase(2, 105), acmeShowcase(3, 105)],
      acmeInput,
    );
    expect(scenes.map((scene) => scene.source)).toEqual([
      { assetId: 'rec', startMs: 4500, endMs: 6100 },
      { assetId: 'rec', startMs: 10_500, endMs: 12_100 },
      { assetId: 'rec', startMs: 12_500, endMs: 14_100 },
    ]);
    // Before T46 the menu clip ran to 8.7 s (the dialog had replaced the menu at 7.6 s) and the ready clip to 14 s
    // (the dialog closed at 13 s); each now stops on its own key still.
    for (const scene of scenes) {
      const { startMs, endMs } = scene.source ?? { startMs: 0, endMs: 0 };
      expect(scene.still?.atMs).toBeGreaterThanOrEqual(startMs);
      expect(scene.still?.atMs).toBeLessThan(endMs);
      expect(scene.zoom?.keyframes.at(-1)?.box).not.toEqual([0, 0, 1, 1]);
    }
  });

  it('a moment late in a long clip: the clip stops at the next moment, which then plays in its own scene (T43)', () => {
    // A 6 s "ready" scene used to run 10.5–15.5 s, so the "downloaded" clip started at 15 s, after its moment (14 s).
    const [ready, toast] = showcaseScenes([acmeShowcase(2, 180), acmeShowcase(3, 105)], acmeInput);
    expect(ready?.source?.endMs).toBeLessThanOrEqual(13_000);
    expect(toast?.source?.startMs).toBeLessThanOrEqual(14_000);
    expect(toast?.source?.endMs).toBeGreaterThan(14_000);
    // Without a timeline the clip still never runs into the next moment.
    const blind = showcaseScenes([acmeShowcase(2, 180), acmeShowcase(3, 105)], {
      ...acmeInput,
      timelines: {},
    });
    expect(blind[0]?.source?.endMs).toBeLessThanOrEqual(14_000);
    expect(blind[1]?.source?.startMs).toBeLessThanOrEqual(14_000);
  });

  it('a key still that settles late in the window ends the clip there, dropping the lead-in rather than the state', () => {
    // Vela's second moment (2 s) only settles at 9.3 s: the clip ends on the settled summary and starts as late as
    // the scene length needs.
    const moment = vela.keyMoments[1];
    const asset = input.assets.rec;
    if (moment === undefined || asset === undefined) {
      throw new Error('the Vela fixture changed');
    }
    const [summary] = showcaseScenes(
      [{ id: 'summary', moment, asset, frames: 105, captions: {} }],
      input,
    );
    expect(summary?.source).toEqual({ assetId: 'rec', startMs: 5900, endMs: 9400 });
    expect(summary?.still?.atMs).toBe(9300);
  });
});

describe('B11: full-bleed framing keeps the key region in view and clear of the caption', () => {
  const landingOf = (scene: Scene | undefined) => scene?.zoom?.keyframes.at(-1)?.box ?? FULL_BOX;
  const keyOf = (index: number) => acme.keyMoments[index]?.box ?? FULL_BOX;

  it('a small box against the bottom-right edge (the download toast): the view reaches below the recording and lifts it above the caption band', async () => {
    const board = await build(acmeInput, acmeAnswer);
    const toast = showcases(board.scenes).find((scene) => scene.still?.atMs === 14_000);
    expect(toast?.shot?.framing).toBe('bleed');
    const landing = landingOf(toast);
    expect(bleedFramingIssues(landing, keyOf(3), toast?.shot?.camera)).toEqual([]);
    expect(belowSource(landing)).toBeGreaterThan(0);
    // The scene opens on its own crop (it does not continue the previous clip), which frames the toast too.
    const opening = toast?.zoom?.keyframes[0]?.box ?? FULL_BOX;
    expect(bleedFramingIssues(opening, keyOf(3), toast?.shot?.camera)).toEqual([]);
  });

  it('a box whose bottom fell under the caption band (the export dialog at 72 % of the view) is lifted above it', () => {
    const dialog = keyOf(1);
    const aspect = 1280 / 720;
    // The old view kept only the zoom box above the band: the dialog's bottom landed at 72.4 % of the frame.
    const old: Box = [0.32, 0.325, 0.35 / 0.78, 0.35 / 0.78];
    expect(bleedFramingIssues(old, dialog)).toContain('the key region reaches the caption band');
    expect(bleedFramingIssues(bleedWindow(zoomBoxFor(dialog), aspect, dialog), dialog)).toEqual([]);
  });

  it('every view it picks meets the framing contract: boxes across the frame, four recording shapes, every camera', () => {
    const sizes: [number, number][] = [
      [0.12, 0.08],
      [0.22, 0.12],
      [0.33, 0.3],
      [0.5, 0.4],
    ];
    for (const aspect of [1.3, 1.6, 16 / 9, 2.05]) {
      for (const camera of CAMERA_SHOTS) {
        for (const [w, h] of sizes) {
          for (const x of [0, 0.1, 0.4, 0.7, 1 - w].filter((left) => left + w <= 1)) {
            for (const y of [0, 0.1, 0.45, 0.8, 1 - h].filter((top) => top + h <= 1)) {
              const key: Box = [x, y, w, h];
              const zoom = zoomBoxFor(key);
              const where = `${String(aspect)} ${camera} ${key.join()}`;
              expect(
                bleedFramingIssues(bleedWindow(zoom, aspect, key, camera), key, camera),
                where,
              ).toEqual([]);
              expect(
                bleedFramingIssues(cropWindow(aspect, zoom, undefined, key, camera), key, camera),
                where,
              ).toEqual([]);
            }
          }
        }
      }
    }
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
    const [one, two, three] = showcases(board.scenes);
    // The third clip continues the second: it opens on the view the second ended on.
    expect(three?.zoom?.keyframes[0]?.box).toEqual(two?.zoom?.keyframes.at(-1)?.box);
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
