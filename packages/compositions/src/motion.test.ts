import { musicTracks } from '@shipreel/audio';
import type { MusicTrackInfo, Storyboard } from '@shipreel/schema';
import {
  CHANGELOG_FIRST_FOOTAGE_MAX_FRAME,
  musicPlacement,
  StoryboardSchema,
  VIDEO_FPS,
} from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import { videoForRatio } from './changelog.js';
import {
  beatDurations,
  coverSceneId,
  holdFootageStart,
  musicTimesOf,
  planMotion,
  pushZoom,
  transitionLength,
  transitionsOf,
  VARIED_TRANSITIONS,
  withTransitions,
} from './motion.js';
import {
  coverFrame,
  firstFootageFrame,
  musicFadeOutMs,
  sceneTimings,
  stillFrame,
} from './timeline.js';
import { zoomTransform } from './zoom.js';

// Transition levels (Q2; 'varied' is the UX3.1 bold motion with the Q2 transitions): pure plans over the saved
// storyboard. 'default' is the storyboard itself; 'varied' re-times cuts onto the beat (scenes only grow), swaps in
// bolder recipes and never repeats a transition back to back; 'fewer' keeps cuts and short crossfades with gentle
// camera moves. Both keep the cover frame as it is and are the same plan every time.

/** The shape of the founder's 2026-10-18 kit: hook, three showcases, claim, CTA, with shot-library picks. */
const board: Storyboard = StoryboardSchema.parse({
  kitId: '20261018-144059-kit',
  version: 1,
  templateId: 'feature-drop',
  templateVersion: '2.0.0',
  variant: 'close',
  brandKitId: 'brand-x',
  scenes: [
    {
      id: 'hook',
      kind: 'hook',
      durationFrames: 74,
      captions: { en: 'Sourced answers to clinical questions' },
      shot: { entrance: 'rise-unblur', text: 'letterpress', transition: 'cut' },
    },
    {
      id: 'showcase-1',
      kind: 'showcase',
      durationFrames: 105,
      source: { assetId: 'rec-1', startMs: 0, endMs: 3500 },
      zoom: {
        keyframes: [
          { atMs: 0, box: [0, 0, 1, 1] },
          { atMs: 300, box: [0.04, 0.25, 0.55, 0.64] },
        ],
      },
      captions: { en: 'Submit a medical question' },
      still: { atMs: 1200 },
      shot: {
        entrance: 'lift',
        camera: 'crane',
        text: 'mask-rise',
        transition: 'diagonal-wipe',
        framing: 'framed',
      },
    },
    {
      id: 'showcase-2',
      kind: 'showcase',
      durationFrames: 105,
      source: { assetId: 'rec-1', startMs: 3500, endMs: 7000 },
      captions: { en: 'Clinical notes with inline citation markers' },
      shot: {
        entrance: 'settle',
        camera: 'glide',
        text: 'type-on',
        transition: 'push-up',
        framing: 'framed',
      },
    },
    {
      id: 'showcase-3',
      kind: 'showcase',
      durationFrames: 105,
      source: { assetId: 'rec-1', startMs: 8500, endMs: 12000 },
      zoom: {
        keyframes: [
          { atMs: 0, box: [0, 0, 1, 1] },
          { atMs: 1200, box: [0.61, 0.0767, 0.35, 0.8333] },
        ],
      },
      captions: { en: 'Source cards from DailyMed and PubMed' },
      still: { atMs: 10000 },
      shot: {
        entrance: 'lift',
        camera: 'breath',
        text: 'read-along',
        transition: 'cut',
        framing: 'bleed',
        captionBand: 'top',
      },
    },
    {
      id: 'claim',
      kind: 'claim',
      durationFrames: 97,
      captions: { en: 'Get clinical answers backed by PubMed and FDA sources.' },
      shot: { entrance: 'settle', text: 'marker', transition: 'diagonal-wipe' },
    },
    {
      id: 'cta',
      kind: 'cta',
      durationFrames: 75,
      captions: { en: 'Try Medical Research' },
      shot: { entrance: 'lift', text: 'blur-rise', transition: 'iris' },
    },
  ],
  audio: { musicTrackId: 'holizna-advertisements', sfx: true },
});
const proof = { assetId: 'rec-1', atMs: 10000 };
/** "Advertisements": 92.3 BPM, drops the claim can land on. */
const track: MusicTrackInfo = {
  id: 'holizna-advertisements',
  durationMs: 183_204,
  bpm: 92.3,
  drops: [
    { atMs: 30_000, strengthDb: 6 },
    { atMs: 94_500, strengthDb: 9 },
  ],
};

/** Transitions into scenes 1… (the first scene has none). */
const transitionsIn = (storyboard: Storyboard): string[] =>
  storyboard.scenes.slice(1).map((scene) => scene.shot?.transition ?? 'cut');
const LIGHTS = ['flash', 'light-leak'];

describe('transition level', () => {
  it('default is the storyboard itself: no field, the same object, the same plan', () => {
    expect(transitionsOf(board)).toBe('default');
    expect(withTransitions(board, 'default')).toBe(board);
    const varied = withTransitions(board, 'varied');
    expect(varied.transitions).toBe('varied');
    expect(withTransitions(varied, 'varied')).toBe(varied);
    expect(withTransitions(varied, 'fewer').transitions).toBe('fewer');
    const back = withTransitions(varied, 'default');
    expect(back).not.toHaveProperty('transitions');
    expect(back).toEqual(board);
    expect(planMotion(board, { track, proof }).storyboard).toBe(board);
  });

  it('loads old kits that saved a motion level: bold → varied, standard → default', () => {
    const bold = StoryboardSchema.parse({ ...board, motion: 'bold' });
    expect(bold.transitions).toBe('varied');
    expect(bold).not.toHaveProperty('motion');
    const standard = StoryboardSchema.parse({ ...board, motion: 'standard' });
    expect(standard).toEqual(board);
    expect(standard).not.toHaveProperty('transitions');
    // A storyboard that already has a level keeps it.
    expect(
      StoryboardSchema.parse({ ...board, motion: 'bold', transitions: 'fewer' }).transitions,
    ).toBe('fewer');
  });

  it('varied swaps in bolder recipes everywhere but the cover scene, and keeps every text reveal', () => {
    const plan = planMotion(withTransitions(board, 'varied'), { track, proof });
    expect(plan.coverSceneId).toBe('showcase-3');
    const scenes = plan.storyboard.scenes;
    const cover = scenes.find((scene) => scene.id === 'showcase-3');
    expect(cover).toEqual(board.scenes[3]);
    for (const [i, scene] of scenes.entries()) {
      const before = board.scenes[i];
      expect(scene.shot?.text).toBe(before?.shot?.text);
      expect(scene.captions).toEqual(before?.captions);
      if (scene.id !== 'showcase-3') {
        expect(scene.shot?.level, scene.id).toBe('varied');
      }
    }
    const bold = new Set(['frame-drop', 'hinge-up', 'drop-in']);
    expect(
      scenes.filter((s) => s.id !== 'showcase-3').every((s) => bold.has(s.shot?.entrance ?? '')),
    ).toBe(true);
    const cameras = scenes.filter((s) => s.id !== 'showcase-3' && s.shot?.camera !== undefined);
    expect(
      cameras.every((s) => ['punch', 'jump-in', 'flyover'].includes(s.shot?.camera ?? '')),
    ).toBe(true);
    expect(cameras.filter((s) => s.shot?.camera === 'punch').length).toBeLessThanOrEqual(1);
    // Every transition but the cover scene's comes from the varied pool (cuts too), never twice in a row, with no
    // flash right after the cover scene.
    const into = transitionsIn(plan.storyboard);
    for (const [i, id] of into.entries()) {
      if (scenes[i + 1]?.id !== 'showcase-3') {
        expect(VARIED_TRANSITIONS).toContain(id);
      }
      expect(id, `scene ${String(i + 1)}`).not.toBe(into[i - 1]);
    }
    expect(scenes[4]?.shot?.transition).not.toBe('flash');
    expect(into.filter((id) => LIGHTS.includes(id)).length).toBeLessThanOrEqual(1);
    // Same input, same plan.
    expect(planMotion(withTransitions(board, 'varied'), { track, proof })).toEqual(plan);
    expect(StoryboardSchema.safeParse(plan.storyboard).success).toBe(true);
  });

  it('varied puts every cut on the beat anchored at the claim, only ever lengthening scenes', () => {
    const plan = planMotion(withTransitions(board, 'varied'), { track, proof });
    expect(plan.beat).toEqual({ bpm: 92.3, anchor: 'claim' });
    const beat = (VIDEO_FPS * 60) / 92.3;
    const timings = sceneTimings(plan.storyboard);
    const claim = timings.find((timing) => timing.scene.kind === 'claim')?.from ?? 0;
    for (const [i, timing] of timings.entries()) {
      const before = board.scenes[i];
      expect(timing.durationInFrames, timing.scene.id).toBeGreaterThanOrEqual(
        before?.durationFrames ?? 0,
      );
      expect(timing.durationInFrames - (before?.durationFrames ?? 0)).toBeLessThan(beat + 1);
    }
    // The cover scene keeps its length; every other cut is on the grid (within rounding).
    expect(timings[3]?.durationInFrames).toBe(105);
    const cuts = timings.slice(1).map((timing) => timing.from);
    const offGrid = cuts.filter((cut) => {
      const k = (cut - claim) / beat;
      return Math.abs(k - Math.round(k)) * beat > 0.51;
    });
    // Only the cut into the cover scene may miss the beat (the cover scene keeps its length).
    expect(offGrid).toEqual(offGrid.length === 0 ? [] : [timings[3]?.from]);
    // The drop still lands on the (new) claim start.
    const times = musicTimesOf(plan.storyboard);
    expect(musicPlacement(track, times.claimStartMs, times.videoMs)?.dropMs).toBeDefined();
  });

  it('keeps the cover frame on the same scene frame at every level, so the cover picture does not change', () => {
    const scene = (s: Storyboard) => sceneTimings(s).find((t) => t.scene.id === 'showcase-3');
    const standard = scene(board);
    for (const level of ['varied', 'fewer'] as const) {
      const planned = planMotion(withTransitions(board, level), { track, proof });
      const moved = scene(planned.storyboard);
      if (standard === undefined || moved === undefined) {
        throw new Error('no cover scene');
      }
      expect(planned.coverSceneId, level).toBe('showcase-3');
      expect(stillFrame(moved), level).toBe(stillFrame(standard));
      expect(coverFrame(planned.storyboard, proof) - moved.from, level).toBe(
        coverFrame(board, proof) - standard.from,
      );
      expect(moved.scene.shot?.camera, level).toBe(standard.scene.shot?.camera);
      expect(moved.scene.zoom, level).toEqual(standard.scene.zoom);
    }
    expect(coverSceneId(board, proof)).toBe('showcase-3');
  });

  it('fewer keeps only cuts and short crossfades, gentle camera moves, and every scene length', () => {
    const plan = planMotion(withTransitions(board, 'fewer'), { track, proof });
    expect(plan.beat).toBeUndefined();
    const scenes = plan.storyboard.scenes;
    expect(scenes.map((s) => s.durationFrames)).toEqual(board.scenes.map((s) => s.durationFrames));
    for (const [i, scene] of scenes.entries()) {
      const before = board.scenes[i];
      expect(scene.shot?.entrance).toBe(before?.shot?.entrance);
      expect(scene.shot?.text).toBe(before?.shot?.text);
      expect(scene.shot?.level).toBeUndefined();
    }
    // Cuts stay cuts (the cover scene's too), every other transition becomes a crossfade.
    expect(transitionsIn(plan.storyboard)).toEqual([
      'crossfade',
      'crossfade',
      'cut',
      'crossfade',
      'crossfade',
    ]);
    // A high-energy camera move becomes a gentle one.
    const punchy = StoryboardSchema.parse({
      ...board,
      transitions: 'fewer',
      scenes: board.scenes.map((s) =>
        s.id === 'showcase-2' && s.shot !== undefined
          ? { ...s, shot: { ...s.shot, camera: 'punch' } }
          : s,
      ),
    });
    const camera = planMotion(punchy, { track, proof }).storyboard.scenes[2]?.shot?.camera;
    expect(['glide', 'breath']).toContain(camera);
    expect(planMotion(withTransitions(board, 'fewer'), { track, proof })).toEqual(plan);
  });

  it('fewer swaps the transition into the cover scene only when it is over before the cover frame', () => {
    // Without a proof moment the first showcase with a still is the cover; its frame is 36 frames in, after the
    // 30-frame wipe, so the wipe becomes a crossfade.
    const plan = planMotion(withTransitions(board, 'fewer'), { track });
    expect(plan.coverSceneId).toBe('showcase-1');
    expect(plan.storyboard.scenes[1]?.shot?.transition).toBe('crossfade');
    expect(coverFrame(plan.storyboard)).toBe(coverFrame(board));
    // Without footage the claim is the cover, 20 frames in: inside the 30-frame wipe, so the wipe stays.
    const text = StoryboardSchema.parse({
      ...board,
      transitions: 'fewer',
      scenes: board.scenes.filter((s) => s.source === undefined),
    });
    const kept = planMotion(text, { track });
    expect(kept.coverSceneId).toBe('claim');
    expect(transitionsIn(kept.storyboard)).toEqual(['diagonal-wipe', 'crossfade']);
  });

  it('varied never repeats a transition back to back and plays at most one light effect, for any kit', () => {
    for (let i = 0; i < 300; i += 1) {
      const kit = StoryboardSchema.parse({
        ...board,
        kitId: `kit-${String(i)}`,
        transitions: 'varied',
      });
      for (const options of [{ track, proof }, { proof }, {}]) {
        const into = transitionsIn(planMotion(kit, options).storyboard);
        for (const [k, id] of into.entries()) {
          expect(id, `${kit.kitId} scene ${String(k + 1)}`).not.toBe(into[k - 1]);
        }
        expect(into.filter((id) => LIGHTS.includes(id)).length).toBeLessThanOrEqual(1);
      }
    }
  });

  it('without a tempo or a track, varied changes recipes but not timing', () => {
    const silent = planMotion(withTransitions(board, 'varied'), { proof });
    expect(silent.beat).toBeUndefined();
    expect(silent.storyboard.scenes.map((s) => s.durationFrames)).toEqual(
      board.scenes.map((s) => s.durationFrames),
    );
    const noTempo = planMotion(withTransitions(board, 'varied'), {
      track: { ...track, bpm: null },
      proof,
    });
    expect(noTempo.beat).toBeUndefined();
  });
});

describe('music fade-out (Q2)', () => {
  const withCta = (frames: number): Storyboard =>
    StoryboardSchema.parse({
      ...board,
      scenes: board.scenes.map((s) => (s.kind === 'cta' ? { ...s, durationFrames: frames } : s)),
    });

  it('lasts the CTA scene, kept within 2.5–4 s, and 3 s without a CTA', () => {
    expect(musicFadeOutMs(board)).toBe(2500);
    expect(musicFadeOutMs(withCta(90))).toBe(3000);
    expect(musicFadeOutMs(withCta(60))).toBe(2500);
    expect(musicFadeOutMs(withCta(150))).toBe(4000);
    const noCta = StoryboardSchema.parse({
      ...board,
      scenes: board.scenes.filter((s) => s.kind !== 'cta'),
    });
    expect(musicFadeOutMs(noCta)).toBe(3000);
    // The varied plan re-times scenes, so the mix reads the fade from the plan it renders.
    const plan = planMotion(withTransitions(board, 'varied'), { track, proof });
    expect(musicFadeOutMs(plan.storyboard)).toBeGreaterThanOrEqual(2500);
  });
});

describe('beatDurations', () => {
  it('grows scenes to the next grid point, keeps the fixed scene and the outer edges', () => {
    // A 10-frame beat anchored at scene 2.
    expect(beatDurations([25, 33, 40, 18], 10, 2)).toEqual([25, 40, 40, 18]);
    expect(beatDurations([25, 33, 40, 18], 10, 0)).toEqual([30, 40, 40, 18]);
    // Scene 1 fixed: it keeps 33, and the scene after it lands back on the grid.
    expect(beatDurations([25, 33, 21, 18], 10, 0, 1)).toEqual([30, 33, 27, 18]);
  });
});

// BACKLOG B4: q4-sonnet c006 (vela-bold-site, zh-TW, varied, "Wednesday Night" at 69.8 BPM). The storyboard puts the
// first footage at frame 147; growing the intro and the first chapter card onto the grid pushed it to 152 (> 150).
const chapterShot = { entrance: 'lift', text: 'mask-rise', transition: 'crossfade' } as const;
const bleed = (camera: string) =>
  ({
    entrance: 'settle',
    camera,
    text: 'blur-rise',
    transition: 'crossfade',
    framing: 'bleed',
    captionBand: 'bottom',
  }) as const;
const c006: Storyboard = StoryboardSchema.parse({
  kitId: 'c006-vela-bold-site',
  version: 1,
  templateId: 'changelog',
  templateVersion: '1.2.0',
  variant: 'close',
  brandKitId: 'brand-vela',
  transitions: 'varied',
  audio: { musicTrackId: 'slow-test-track', sfx: true },
  scenes: [
    {
      id: 'intro',
      kind: 'hook',
      durationFrames: 75,
      captions: { 'zh-TW': '更新' },
      shot: { entrance: 'lift', text: 'letterpress', transition: 'cut' },
    },
    ...[
      { frames: 72, source: { startMs: 0, endMs: 3500 }, still: 2000, camera: 'freeze-annotate' },
      { frames: 109, source: { startMs: 3500, endMs: 7000 }, still: 5000, camera: 'flyover' },
      { frames: 82, source: { startMs: 8500, endMs: 12_000 }, still: 10_000, camera: 'parallax' },
    ].flatMap((chapter, c) => [
      {
        id: `chapter-${String(c + 1)}`,
        kind: 'chapter',
        chapter: c + 1,
        durationFrames: chapter.frames,
        captions: { 'zh-TW': `第 ${String(c + 1)} 章` },
        shot: chapterShot,
      },
      {
        id: `showcase-${String(c + 1)}`,
        kind: 'showcase',
        chapter: c + 1,
        durationFrames: 105,
        source: { assetId: 'rec-1', ...chapter.source },
        captions: { 'zh-TW': '畫面' },
        still: { atMs: chapter.still },
        shot: bleed(chapter.camera),
      },
    ]),
    {
      id: 'cta',
      kind: 'cta',
      durationFrames: 120,
      captions: { 'zh-TW': '立即上線' },
      shot: chapterShot,
    },
  ],
});
/** A made-up slow track (69.8 BPM; the timing of a track no longer in the library), not a library file. */
const wednesday: MusicTrackInfo = {
  id: 'slow-test-track',
  durationMs: 176_585,
  bpm: 69.8,
  drops: [
    { atMs: 13_300, strengthDb: 10.7 },
    { atMs: 42_200, strengthDb: 5.2 },
    { atMs: 84_400, strengthDb: 6.5 },
    { atMs: 90_600, strengthDb: 6.6 },
  ],
};
const c006Proof = { assetId: 'rec-1', atMs: 10_000 };

describe('changelog footage start on the beat grid (BACKLOG B4)', () => {
  it('c006: varied keeps the first footage by frame 150 and every later cut on the beat', () => {
    expect(firstFootageFrame(c006)).toBe(147);
    const plan = planMotion(c006, { track: wednesday, proof: c006Proof });
    expect(plan.beat).toEqual({ bpm: 69.8, anchor: 'claim' });
    expect(firstFootageFrame(plan.storyboard)).toBeLessThanOrEqual(
      CHANGELOG_FIRST_FOOTAGE_MAX_FRAME,
    );
    const timings = sceneTimings(plan.storyboard);
    // The intro and the first chapter card keep their saved lengths; the first showcase takes the difference.
    expect(timings.slice(0, 2).map((timing) => timing.durationInFrames)).toEqual([75, 72]);
    const beat = (VIDEO_FPS * 60) / 69.8;
    const claim = timings.find((timing) => timing.scene.kind === 'cta')?.from ?? 0;
    const cover = plan.coverSceneId;
    const offGrid = timings
      .slice(3)
      .filter((timing) => timing.scene.id !== cover)
      .map((timing) => timing.from)
      .filter((cut) => {
        const k = (cut - claim) / beat;
        return Math.abs(k - Math.round(k)) * beat > 0.51;
      });
    expect(offGrid).toEqual([]);
  });

  it('holds for every level, library track, proof showcase and ratio', () => {
    const tracks: (MusicTrackInfo | undefined)[] = [undefined, wednesday, track, ...musicTracks()];
    const proofs = [1000, 5000, 10_000].map((atMs) => ({ assetId: 'rec-1', atMs }));
    for (const level of ['default', 'fewer', 'varied'] as const) {
      for (const music of tracks) {
        for (const proofMoment of proofs) {
          const plan = planMotion(withTransitions(c006, level), {
            ...(music === undefined ? {} : { track: music }),
            proof: proofMoment,
          });
          for (const ratio of ['16:9', '9:16', '4:5'] as const) {
            const label = `${level} ${music?.id ?? 'none'} ${String(proofMoment.atMs)} ${ratio}`;
            expect(
              firstFootageFrame(videoForRatio(plan.storyboard, ratio)),
              label,
            ).toBeLessThanOrEqual(CHANGELOG_FIRST_FOOTAGE_MAX_FRAME);
          }
        }
      }
    }
  });

  it('holdFootageStart: the scenes before the footage keep their length, the footage scene takes the rest', () => {
    expect(holdFootageStart([75, 72, 105], [75, 77, 129], 2, 150)).toEqual([75, 72, 134]);
    // On time already, or late even as saved: the grid stays as it fell.
    expect(holdFootageStart([60, 60, 105], [60, 70, 120], 2, 150)).toEqual([60, 70, 120]);
    expect(holdFootageStart([80, 80, 105], [80, 90, 120], 2, 150)).toEqual([80, 90, 120]);
    // A fixed (cover) footage scene cannot grow: no grid.
    expect(holdFootageStart([75, 72, 105], [75, 77, 105], 2, 150, 2)).toBeUndefined();
  });
});

describe('pushZoom and transitions', () => {
  it('pushes a zoom-in further but never past the 1.3× cap; full frame and boxes past the cap stay', () => {
    const zoom = {
      keyframes: [
        { atMs: 0, box: [0, 0, 1, 1] as [number, number, number, number] },
        { atMs: 500, box: [0.2, 0.2, 0.9, 0.9] as [number, number, number, number] },
        { atMs: 900, box: [0.3, 0.3, 0.3, 0.3] as [number, number, number, number] },
      ],
    };
    const panel = { width: 960, height: 540 };
    const asset = { width: 1920, height: 1080 };
    const pushed = pushZoom(zoom, panel, asset);
    expect(pushed?.keyframes[0]).toEqual(zoom.keyframes[0]);
    const scale = (box: [number, number, number, number]) =>
      zoomTransform(box, panel.width, panel.height).scale;
    const before = scale(zoom.keyframes[1]?.box ?? [0, 0, 1, 1]);
    const after = scale(pushed?.keyframes[1]?.box ?? [0, 0, 1, 1]);
    expect(after).toBeGreaterThan(before);
    // 960 px panel for 1920 px source: the cap is 1.3 / 0.5 = 2.6× zoom.
    expect(after).toBeLessThanOrEqual(2.6 + 1e-9);
    expect(after).toBeCloseTo(Math.min(before / 0.85, 2.6), 6);
    // Already past the cap (0.3 box = 3.3×): left alone.
    expect(pushed?.keyframes[2]).toEqual(zoom.keyframes[2]);
    // A recording already shown at 1.3× or more (full-bleed upscale) gets no push at all.
    expect(pushZoom(zoom, { width: 1920, height: 1080 }, { width: 1440, height: 810 })).toEqual(
      zoom,
    );
    expect(pushZoom(undefined, panel, asset)).toBeUndefined();
  });

  it('shortens transitions only in varied scenes', () => {
    expect(transitionLength(30, false)).toBe(30);
    expect(transitionLength(30, true)).toBe(19);
    expect(transitionLength(0, true)).toBe(0);
  });
});
