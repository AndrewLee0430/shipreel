import type {
  CameraShot,
  EntranceShot,
  MusicTrackInfo,
  Scene,
  SceneZoom,
  ShotChoice,
  Storyboard,
  TransitionLevel,
  TransitionShot,
} from '@shipreel/schema';
import {
  BOLD_SHOTS,
  CHANGELOG_FIRST_FOOTAGE_MAX_FRAME,
  dropSceneIndex,
  musicPlacement,
  ONCE_PER_VIDEO,
  STILL_UPSCALE_MAX,
  VIDEO_FPS,
  VIDEO_MAX_FRAMES,
  VIDEO_MAX_FRAMES_WIDE,
} from '@shipreel/schema';

import { scaleBox } from './shots/camera.js';
import { TRANSITION_FRAMES } from './shots/transitions.js';
import { coverFrame, framesToMs, proofTiming, sceneTimings } from './timeline.js';
import { zoomTransform } from './zoom.js';

// Transition level (Q2; replaces the UX3.1 motion level): a whole-video style chosen after seeing a result.
// 'default' is the storyboard as saved, untouched, so every existing kit renders and hashes exactly as before. The
// other two are pure, deterministic plans made at render time from the saved storyboard and its music track:
// - 'varied' (the former bold motion, with the Q2 transitions): every cut lands on the music beat (the grid is
//   anchored where the track's drop meets the claim, or at the video start for a track played from its beginning);
//   scenes only get longer, so every caption holds at least as long; entrances and camera moves switch to their
//   higher-energy recipes; every transition, cuts included, comes from the varied pool, never the same one twice in a
//   row, and plays faster (`ShotChoice.level`, read by the composition); zoom pushes a little further, never past
//   the 1.3× upscale cap;
// - 'fewer': transitions become cuts (where the storyboard cut or flashed) or short crossfades, and the high-energy
//   camera moves become gentle ones; scene lengths, entrances and text reveals stay as saved.
// In both, the cover scene (the proof showcase) keeps its shot, zoom and length, so the cover frame, cut from the
// video, is the same picture at every level and covers are reused across a level change. Only 'fewer' may swap the
// transition into the cover scene, and only when that transition is over before the cover frame.

export const transitionsOf = (storyboard: Storyboard): TransitionLevel =>
  storyboard.transitions ?? 'default';

/** The storyboard at a transition level: 'default' is the field left out (hash-identical), the others are written. */
export function withTransitions(storyboard: Storyboard, level: TransitionLevel): Storyboard {
  if (level !== 'default') {
    return storyboard.transitions === level ? storyboard : { ...storyboard, transitions: level };
  }
  if (storyboard.transitions === undefined) {
    return storyboard;
  }
  const rest = { ...storyboard };
  delete rest.transitions;
  return rest;
}

/** Transitions play this much faster in varied scenes. */
export const VARIED_TRANSITION_SPEED = 1.6;

const FOOTAGE_ENTRANCES: readonly EntranceShot[] = ['frame-drop', 'hinge-up', 'drop-in'];
const TEXT_ENTRANCES: readonly EntranceShot[] = ['drop-in', 'hinge-up'];
const CAMERAS: readonly CameraShot[] = ['punch', 'jump-in', 'flyover'];
/** The varied pool: the former bold transitions and the Q2 ones (crossfade belongs to 'fewer'). */
export const VARIED_TRANSITIONS: readonly TransitionShot[] = [
  'flash',
  'portal',
  'barn-door',
  'whip',
  'slide-over',
  'sweep-cut',
  'light-leak',
  'blinds',
  'clock-wipe',
  'card-flip',
  'zoom-through',
  'split-open',
];
/** Light effects that hide a cut: one per video, whichever comes first (shotcraft transition-hidden-cut, Q4). */
const LIGHTS: ReadonlySet<string> = new Set(['flash', 'light-leak']);
/** 'fewer': the camera moves that stay; punch, jump-in and flyover become one of the first two. */
const GENTLE_CAMERAS: readonly CameraShot[] = [
  'glide',
  'breath',
  'crane',
  'parallax',
  'freeze-annotate',
];

/** FNV-1a 32-bit, so the plan needs no random generator. */
function hash(key: string): number {
  let value = 0x811c9dc5;
  for (const char of key) {
    value ^= char.codePointAt(0) ?? 0;
    value = Math.imul(value, 0x01000193) >>> 0;
  }
  return value >>> 0;
}

function pick<T extends string>(options: readonly T[], key: string): T | undefined {
  return options.length === 0 ? undefined : options[hash(key) % options.length];
}

/** The scene the cover is cut from: the proof showcase, else the claim (ARCHITECTURE §8 v1.6, timeline.coverFrame). */
export function coverSceneId(
  storyboard: Storyboard,
  proof?: { readonly assetId: string; readonly atMs: number },
): string | undefined {
  return (
    proofTiming(storyboard, proof)?.scene.id ??
    storyboard.scenes.find((scene) => scene.kind === 'claim')?.id ??
    storyboard.scenes.at(-1)?.id
  );
}

/**
 * Higher-energy recipes for every scene but the cover scene, and a varied transition into each of them. Text
 * reveals stay, so captions read as before.
 */
function variedScenes(storyboard: Storyboard, cover: string | undefined): Scene[] {
  const used = new Set<string>();
  const coverScene = storyboard.scenes.find((scene) => scene.id === cover);
  for (const id of [coverScene?.shot?.camera, coverScene?.shot?.transition]) {
    if (id !== undefined && ONCE_PER_VIDEO.has(id)) {
      used.add(id);
    }
  }
  const lightUsed = (): boolean => [...LIGHTS].some((id) => used.has(id));
  const spent = (id: string): boolean =>
    (ONCE_PER_VIDEO.has(id) && used.has(id)) || (LIGHTS.has(id) && lightUsed());
  const scenes: Scene[] = [];
  storyboard.scenes.forEach((scene, index) => {
    const shot = scene.shot;
    if (scene.id === cover || shot === undefined) {
      scenes.push(scene);
      return;
    }
    const before = scenes[index - 1];
    const after = storyboard.scenes[index + 1];
    const key = `${storyboard.kitId}:motion:${scene.id}`;
    const fresh = <T extends string>(options: readonly T[], previous: T | undefined): T[] =>
      options.filter((id) => id !== previous && !spent(id));
    const keep = <T extends string>(current: T, options: readonly T[]): boolean =>
      BOLD_SHOTS.has(current) && options.includes(current) && !spent(current);

    const entrances = scene.source === undefined ? TEXT_ENTRANCES : FOOTAGE_ENTRANCES;
    const entrance = keep(shot.entrance, entrances)
      ? shot.entrance
      : (pick(fresh(entrances, before?.shot?.entrance), `${key}:entrance`) ?? shot.entrance);

    let camera = shot.camera;
    if (camera !== undefined && !keep(camera, CAMERAS)) {
      camera = pick(fresh(CAMERAS, before?.shot?.camera), `${key}:camera`) ?? camera;
    }

    let transition = shot.transition;
    if (index > 0) {
      // Never the transition just played, nor the one the cover scene (kept as it is) plays next. No flash right
      // after the cover scene (its bloom starts 5 frames before the cut); barn doors split the previous scene in
      // two, so never after footage (two decoders).
      const fixedNext = after?.id === cover ? after?.shot?.transition : undefined;
      const options = fresh(VARIED_TRANSITIONS, before?.shot?.transition).filter(
        (id) =>
          id !== fixedNext &&
          (id !== 'flash' || before?.id !== cover) &&
          (id !== 'barn-door' || before?.source === undefined),
      );
      transition = keep(transition, options)
        ? transition
        : (pick(options, `${key}:transition`) ?? transition);
    }
    for (const id of [entrance, camera, transition]) {
      if (id !== undefined && (ONCE_PER_VIDEO.has(id) || LIGHTS.has(id))) {
        used.add(id);
      }
    }
    const next: ShotChoice = {
      ...shot,
      entrance,
      transition,
      ...(camera === undefined ? {} : { camera }),
      level: 'varied',
    };
    scenes.push({ ...scene, shot: next });
  });
  return scenes;
}

/** 'fewer': cuts and short crossfades, gentle camera moves; the cover scene keeps its shot (see above). */
function fewerScenes(
  storyboard: Storyboard,
  cover: string | undefined,
  proof?: { readonly assetId: string; readonly atMs: number },
): Scene[] {
  const timings = sceneTimings(storyboard);
  const coverAt = coverFrame(storyboard, proof);
  return storyboard.scenes.map((scene, index) => {
    const shot = scene.shot;
    if (shot === undefined) {
      return scene;
    }
    const calm: TransitionShot =
      shot.transition === 'cut' || shot.transition === 'flash' ? 'cut' : 'crossfade';
    if (scene.id === cover) {
      // The cover frame must not change: swap the transition into the cover scene only when both the saved one and
      // its replacement are over by then.
      const into = coverAt - (timings[index]?.from ?? 0);
      const safe =
        index > 0 && into >= Math.max(TRANSITION_FRAMES[shot.transition], TRANSITION_FRAMES[calm]);
      return safe && calm !== shot.transition
        ? { ...scene, shot: { ...shot, transition: calm } }
        : scene;
    }
    const camera =
      shot.camera === undefined || GENTLE_CAMERAS.includes(shot.camera)
        ? shot.camera
        : pick(GENTLE_CAMERAS.slice(0, 2), `${storyboard.kitId}:fewer:${scene.id}:camera`);
    const next: ShotChoice = {
      ...shot,
      transition: index === 0 ? shot.transition : calm,
      ...(camera === undefined ? {} : { camera }),
    };
    return { ...scene, shot: next };
  });
}

/** Grid point k of a beat grid (in frames from its anchor), rounded the same way on both sides of the anchor. */
const gridPoint = (k: number, beat: number): number =>
  k >= 0 ? Math.round(k * beat) : -Math.round(-k * beat);

/**
 * Scene lengths with every cut on the beat grid anchored at the start of scene `anchor` (0 = the video start). Scenes
 * only grow (by less than one beat each); the first and last scene keep their length where their outer edge is the
 * video's start or end, and `fixed` (the cover scene) keeps its length.
 */
export function beatDurations(
  durations: readonly number[],
  beat: number,
  anchor: number,
  fixed?: number,
): number[] {
  const out = [...durations];
  const last = durations.length - 1;
  let pos = 0;
  for (let i = anchor; i <= last; i += 1) {
    const length = durations[i] ?? 0;
    if (i === last || i === fixed) {
      out[i] = length;
      pos += length;
      continue;
    }
    let k = Math.ceil((pos + length) / beat - 1e-9);
    while (gridPoint(k, beat) < pos + length) {
      k += 1;
    }
    const end = gridPoint(k, beat);
    out[i] = end - pos;
    pos = end;
  }
  pos = 0;
  for (let i = anchor - 1; i >= 0; i -= 1) {
    const length = durations[i] ?? 0;
    if (i === 0 || i === fixed) {
      out[i] = length;
      pos -= length;
      continue;
    }
    let k = Math.floor((pos - length) / beat + 1e-9);
    while (gridPoint(k, beat) > pos - length) {
      k -= 1;
    }
    const start = gridPoint(k, beat);
    out[i] = pos - start;
    pos = start;
  }
  return out;
}

/**
 * Beat lengths that keep the first footage scene (index `footage`) starting by `maxFrame`. Growing the scenes before
 * it onto the grid can push it later (BACKLOG B4: a changelog's intro and first chapter card, 147 → 152 > 150 at
 * 69.8 BPM). Those scenes then keep their saved lengths and the footage scene takes up the difference, so its end and
 * every later cut stay on the grid; only the cut into it leaves the beat. Undefined when the footage scene is the
 * fixed one (it cannot grow) and the grid would push it late.
 */
export function holdFootageStart(
  saved: readonly number[],
  timed: readonly number[],
  footage: number,
  maxFrame: number,
  fixed?: number,
): number[] | undefined {
  const start = (lengths: readonly number[]): number =>
    lengths.slice(0, footage).reduce((sum, length) => sum + length, 0);
  if (footage < 0 || start(timed) <= maxFrame || start(saved) > maxFrame) {
    return [...timed];
  }
  if (footage === fixed) {
    return undefined;
  }
  const out = [...timed];
  for (let i = 0; i < footage; i += 1) {
    out[footage] = (out[footage] ?? 0) + (timed[i] ?? 0) - (saved[i] ?? 0);
    out[i] = saved[i] ?? 0;
  }
  return out;
}

/** Claim start and video length in ms (the music alignment's inputs), as the CLI computes them. */
export function musicTimesOf(storyboard: Storyboard): { claimStartMs: number; videoMs: number } {
  const timings = sceneTimings(storyboard);
  const claim = timings[dropSceneIndex(storyboard.scenes)];
  const last = timings.at(-1);
  const videoFrames = last === undefined ? 0 : last.from + last.durationInFrames;
  return {
    claimStartMs: framesToMs(claim?.from ?? videoFrames),
    videoMs: framesToMs(videoFrames),
  };
}

export interface MotionPlan {
  /** What the videos render: the saved storyboard for 'default', the level's plan otherwise. */
  readonly storyboard: Storyboard;
  /** The beat the cuts follow ('varied'), when the video has a track with a tempo that still fits after re-timing. */
  readonly beat?: { readonly bpm: number; readonly anchor: 'claim' | 'start' };
  readonly coverSceneId?: string;
}

/**
 * The videos' storyboard at the saved transition level (deterministic: same storyboard, track and proof → same
 * plan). 'default' returns the storyboard itself, so its hashes never change.
 */
export function planMotion(
  storyboard: Storyboard,
  options: {
    readonly track?: MusicTrackInfo;
    readonly proof?: { readonly assetId: string; readonly atMs: number };
  } = {},
): MotionPlan {
  const level = transitionsOf(storyboard);
  if (level === 'default') {
    return { storyboard };
  }
  const cover = coverSceneId(storyboard, options.proof);
  const plan = { ...(cover === undefined ? {} : { coverSceneId: cover }) };
  if (level === 'fewer') {
    return {
      storyboard: { ...storyboard, scenes: fewerScenes(storyboard, cover, options.proof) },
      ...plan,
    };
  }
  const varied: Storyboard = { ...storyboard, scenes: variedScenes(storyboard, cover) };
  const bpm = options.track?.bpm;
  const track = options.track;
  if (track === undefined || bpm === undefined || bpm === null || bpm <= 0) {
    return { storyboard: varied, ...plan };
  }
  const beat = (VIDEO_FPS * 60) / bpm;
  const lengths = varied.scenes.map((scene) => scene.durationFrames);
  const fixed = varied.scenes.findIndex((scene) => scene.id === cover);
  const index = dropSceneIndex(varied.scenes);
  const claim = index < varied.scenes.length ? index : -1;
  // A changelog's footage starts by 5 s (EVALS A07); the other templates keep the grid as it falls.
  const footage = varied.scenes.findIndex((scene) => scene.source !== undefined);
  const footageMax =
    varied.templateId === 'changelog' ? CHANGELOG_FIRST_FOOTAGE_MAX_FRAME : Infinity;
  const timed = (anchor: number): Storyboard | undefined => {
    const next = holdFootageStart(
      lengths,
      beatDurations(lengths, beat, anchor, fixed < 0 ? undefined : fixed),
      footage,
      footageMax,
      fixed < 0 ? undefined : fixed,
    );
    if (next === undefined) {
      return undefined;
    }
    return {
      ...varied,
      scenes: varied.scenes.map((scene, i) => ({
        ...scene,
        durationFrames: next[i] ?? scene.durationFrames,
      })),
    };
  };
  // A changelog's 16:9 video may run 40 s (Q3); its portrait videos condense at render (videoForRatio).
  const limit = varied.templateId === 'changelog' ? VIDEO_MAX_FRAMES_WIDE : VIDEO_MAX_FRAMES;
  const fits = (board: Storyboard | undefined): board is Storyboard =>
    board !== undefined &&
    board.scenes.reduce((sum, scene) => sum + scene.durationFrames, 0) <= limit;
  if (claim > 0) {
    // The drop lands on the claim, so the beat grid is anchored there.
    const board = timed(claim);
    if (fits(board)) {
      const times = musicTimesOf(board);
      if (musicPlacement(track, times.claimStartMs, times.videoMs)?.dropMs !== undefined) {
        return { storyboard: board, beat: { bpm, anchor: 'claim' }, ...plan };
      }
    }
  }
  // A track played from its start: the grid starts with the video.
  const board = timed(0);
  if (!fits(board)) {
    return { storyboard: varied, ...plan };
  }
  const times = musicTimesOf(board);
  const placement = musicPlacement(track, times.claimStartMs, times.videoMs);
  if (
    fits(board) &&
    placement !== undefined &&
    placement.dropMs === undefined &&
    placement.offsetMs === 0
  ) {
    return { storyboard: board, beat: { bpm, anchor: 'start' }, ...plan };
  }
  return { storyboard: varied, ...plan };
}

/** Frames a transition lasts in a scene: shorter in varied scenes, the recipe's own length otherwise. */
export function transitionLength(base: number, varied: boolean): number {
  return varied && base > 0 ? Math.max(1, Math.round(base / VARIED_TRANSITION_SPEED)) : base;
}

/** Frames the transition into `scene` lasts (a varied scene plays it faster, Q2); 0 for a hard cut. */
export function transitionFramesInto(scene: Scene | undefined): number {
  return transitionLength(
    TRANSITION_FRAMES[scene?.shot?.transition ?? 'cut'],
    scene?.shot?.level === 'varied',
  );
}

/** Varied scenes push each zoom-in this much tighter (box side × 0.85), within the upscale cap. */
export const VARIED_ZOOM_PUSH = 0.85;

/**
 * The zoom of a varied scene: every zoom-in keyframe pushed up to VARIED_ZOOM_PUSH tighter, but never so far that the
 * recording shows bigger than STILL_UPSCALE_MAX of its own pixels in this panel; a box already past the cap and the
 * full-frame establishing box stay as they are.
 */
export function pushZoom(
  zoom: SceneZoom | undefined,
  panel: { readonly width: number; readonly height: number },
  asset: { readonly width: number; readonly height: number },
): SceneZoom | undefined {
  if (zoom === undefined || asset.width <= 0 || asset.height <= 0) {
    return zoom;
  }
  const fit = Math.max(panel.width / asset.width, panel.height / asset.height);
  const cap = STILL_UPSCALE_MAX / fit;
  return {
    keyframes: zoom.keyframes.map((key) => {
      const [, , w, h] = key.box;
      if (w * h >= 0.999) {
        return key;
      }
      const scale = zoomTransform(key.box, panel.width, panel.height).scale;
      if (scale >= cap) {
        return key;
      }
      const target = Math.min(scale / VARIED_ZOOM_PUSH, cap);
      return { ...key, box: scaleBox(key.box, scale / target) };
    }),
  };
}
