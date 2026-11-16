import type { Scene, Storyboard } from '@shipreel/schema';
import { VIDEO_FPS } from '@shipreel/schema';

// Scene timing in frames (30 fps). Pure, shared by the video composition, the layout export and the
// render step (cover = first frame of the claim scene, ARCHITECTURE §8).

export interface SceneTiming {
  readonly scene: Scene;
  readonly from: number;
  readonly durationInFrames: number;
}

export function sceneTimings(storyboard: Storyboard): SceneTiming[] {
  let from = 0;
  return storyboard.scenes.map((scene) => {
    const timing = { scene, from, durationInFrames: scene.durationFrames };
    from += scene.durationFrames;
    return timing;
  });
}

export function totalFrames(storyboard: Storyboard): number {
  return storyboard.scenes.reduce((sum, scene) => sum + scene.durationFrames, 0);
}

export function framesToMs(frames: number): number {
  return Math.round((frames / VIDEO_FPS) * 1000);
}

export function msToFrames(ms: number): number {
  return Math.round((ms / 1000) * VIDEO_FPS);
}

/** The music fade-out (Q2) lasts the CTA scene, kept within these bounds; 3 s without a CTA scene. */
export const MUSIC_FADE_MIN_MS = 2500;
export const MUSIC_FADE_MAX_MS = 4000;

/**
 * Length of the music fade-out in ms: from the start of the CTA scene to the last frame, within 2.5–4 s (a shorter
 * CTA starts the fade inside the claim, a longer one starts it inside the CTA). Never longer than the video.
 */
export function musicFadeOutMs(storyboard: Storyboard): number {
  const total = totalFrames(storyboard);
  const cta = sceneTimings(storyboard).find((timing) => timing.scene.kind === 'cta');
  const length = cta === undefined ? 3000 : framesToMs(total - cta.from);
  return Math.min(
    framesToMs(total),
    Math.max(MUSIC_FADE_MIN_MS, Math.min(MUSIC_FADE_MAX_MS, length)),
  );
}

/** Frames a scene's text takes to settle after it starts (entrance animation, legacy storyboards). */
export const ENTRANCE_FRAMES = 20;

/** Frames before shot-library entrances and the slowest caption reveals have settled (a still waits for this). */
export const SETTLE_FRAMES = 44;

/**
 * The showcase that proves the claim: the clip of the proof moment's asset that contains it (or starts nearest to
 * it); without a proof moment, the first showcase with footage.
 */
export function proofTiming(
  storyboard: Storyboard,
  proof?: { readonly assetId: string; readonly atMs: number },
): SceneTiming | undefined {
  const footage = sceneTimings(storyboard).filter(
    (timing) => timing.scene.kind === 'showcase' && timing.scene.source !== undefined,
  );
  if (proof === undefined) {
    return footage[0];
  }
  const sameAsset = footage.filter((timing) => timing.scene.source?.assetId === proof.assetId);
  const inside = sameAsset.find(
    (timing) =>
      (timing.scene.source?.startMs ?? 0) <= proof.atMs &&
      proof.atMs < (timing.scene.source?.endMs ?? 0),
  );
  if (inside !== undefined) {
    return inside;
  }
  const distance = (timing: SceneTiming): number =>
    Math.abs((timing.scene.source?.startMs ?? 0) - proof.atMs);
  return [...sameAsset].sort((a, b) => distance(a) - distance(b))[0] ?? footage[0];
}

/**
 * The scene-relative frame nearest the scene's key still (Scene.still is source time), after the scene has settled
 * and inside the scene. Scenes without a still use their last frame.
 */
export function stillFrame(timing: SceneTiming): number {
  const last = timing.durationInFrames - 1;
  const { still, source } = timing.scene;
  if (still === undefined || source === undefined) {
    return last;
  }
  return Math.min(last, Math.max(SETTLE_FRAMES, msToFrames(still.atMs - source.startMs)));
}

/**
 * Video cover frame (ARCHITECTURE §8 v1.6): the proof showcase at its key still; without footage, the claim scene
 * once its entrance has settled (falls back to the last scene).
 */
export function coverFrame(
  storyboard: Storyboard,
  proof?: { readonly assetId: string; readonly atMs: number },
): number {
  const showcase = proofTiming(storyboard, proof);
  if (showcase !== undefined) {
    return showcase.from + stillFrame(showcase);
  }
  const timings = sceneTimings(storyboard);
  const claim =
    timings.find((timing) => timing.scene.kind === 'claim') ?? timings[timings.length - 1];
  if (claim === undefined) {
    return 0;
  }
  return claim.from + Math.min(ENTRANCE_FRAMES, claim.durationInFrames - 1);
}

/**
 * The four key stills shown before render (PRD F-5 v1.7): the hook, the proof showcase and one more showcase at their
 * key stills, and the claim; with a single showcase, the CTA instead of the second showcase. Absolute video frames.
 */
export function previewFrames(
  storyboard: Storyboard,
  proof?: { readonly assetId: string; readonly atMs: number },
): { readonly sceneId: string; readonly frame: number }[] {
  const timings = sceneTimings(storyboard);
  const end = (timing: SceneTiming | undefined): { sceneId: string; frame: number }[] =>
    timing === undefined
      ? []
      : [{ sceneId: timing.scene.id, frame: timing.from + timing.durationInFrames - 1 }];
  const hook = timings.find((timing) => timing.scene.kind === 'hook');
  const claim = timings.find((timing) => timing.scene.kind === 'claim');
  const cta = timings.find((timing) => timing.scene.kind === 'cta');
  const showcases = timings.filter((timing) => timing.scene.kind === 'showcase');
  const main = proofTiming(storyboard, proof) ?? showcases[0];
  const other = showcases.filter((timing) => timing.scene.id !== main?.scene.id).at(-1);
  const at = (timing: SceneTiming | undefined): { sceneId: string; frame: number }[] =>
    timing === undefined
      ? []
      : [{ sceneId: timing.scene.id, frame: timing.from + stillFrame(timing) }];
  const frames = [
    ...end(hook),
    ...at(main),
    ...at(other),
    ...end(claim),
    ...(other === undefined ? end(cta) : []),
  ];
  return frames.sort((a, b) => a.frame - b.frame).slice(0, 4);
}

/** First frame where product footage appears (EVALS A07: within 90 frames). */
export function firstFootageFrame(storyboard: Storyboard): number | undefined {
  return sceneTimings(storyboard).find((timing) => timing.scene.source !== undefined)?.from;
}
