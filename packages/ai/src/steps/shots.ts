import type {
  CameraShot,
  EntranceShot,
  Scene,
  ShotChoice,
  StyleMode,
  TransitionShot,
} from '@shipreel/schema';
import {
  BOLD_SHOTS,
  CAMERA_SHOTS,
  CAPTION_REVEALS,
  CTA_REVEALS,
  ENTRANCE_SHOTS,
  HEADLINE_REVEALS,
  ONCE_PER_VIDEO,
  STORYBOARD_TRANSITIONS,
} from '@shipreel/schema';

// Seeded shot choice (ARCHITECTURE §8 shot library, ADR 21): the storyboard picks every scene's entrance, camera
// move, text reveal and transition from a generator seeded with kitId + templateId, so two kits differ while the same
// kit always gets the same picks. 'close' storyboards use the calm recipes only; 'creative' may use the bold ones.
// Full-frame accents (flash, punch) and the freeze appear at most once per video.

/** FNV-1a 32-bit hash of a string. */
export function hashSeed(key: string): number {
  let hash = 0x811c9dc5;
  for (const char of key) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** mulberry32: a small deterministic generator returning numbers in [0, 1). */
export function seededRandom(key: string): () => number {
  let state = hashSeed(key);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One element of `options`, chosen by `random`. `options` must not be empty. */
export function choose<T>(random: () => number, options: readonly T[]): T {
  const index = Math.min(options.length - 1, Math.floor(random() * options.length));
  const value = options[index];
  if (value === undefined) {
    throw new Error('choose() needs at least one option');
  }
  return value;
}

/** Recipes for panels with footage; text-only scenes lift or settle their badge, logo and pill instead. */
const FOOTAGE_ENTRANCES: readonly EntranceShot[] = ENTRANCE_SHOTS;
const TEXT_SCENE_ENTRANCES: readonly EntranceShot[] = [
  'settle',
  'lift',
  'rise-unblur',
  'drop-in',
  'hinge-up',
];

export interface ShotPlanScene {
  readonly kind: Scene['kind'];
  readonly footage?: 'recording' | 'screenshot';
}

export interface ShotPlanOptions {
  readonly mode: StyleMode;
  /** Whether a showcase may go full-bleed (landscape footage), per scene. */
  readonly bleedAllowed: readonly boolean[];
}

export type PlannedShot = Omit<ShotChoice, 'captionBand'>;

/**
 * Picks shots for scenes in order. Deterministic for the same `random` sequence: the caller seeds it with
 * kitId + templateId. Consecutive scenes never repeat a recipe in the same category.
 */
export function planShots(
  scenes: readonly ShotPlanScene[],
  random: () => number,
  options: ShotPlanOptions,
): PlannedShot[] {
  const allowed = <T extends string>(
    ids: readonly T[],
    used: ReadonlySet<string>,
    previous?: T,
  ): T[] => {
    const calm = ids.filter((id) => options.mode === 'creative' || !BOLD_SHOTS.has(id));
    const fresh = calm.filter((id) => id !== previous && !(ONCE_PER_VIDEO.has(id) && used.has(id)));
    return fresh.length > 0 ? fresh : calm;
  };
  const used = new Set<string>();
  const shots: PlannedShot[] = [];
  let previous: PlannedShot | undefined;
  scenes.forEach((scene, index) => {
    const entrance = choose(
      random,
      allowed(
        scene.footage === undefined ? TEXT_SCENE_ENTRANCES : FOOTAGE_ENTRANCES,
        used,
        previous?.entrance,
      ),
    );
    const reveals =
      scene.kind === 'showcase'
        ? CAPTION_REVEALS
        : scene.kind === 'cta'
          ? CTA_REVEALS
          : HEADLINE_REVEALS;
    const text = choose(random, allowed(reveals, used, previous?.text));
    let transition: TransitionShot = 'cut';
    if (index > 0) {
      // Barn doors split the previous scene into two copies; keep them off footage scenes (two decoders).
      const before = scenes[index - 1];
      const ids = STORYBOARD_TRANSITIONS.filter(
        (id) => id !== 'barn-door' || before?.footage === undefined,
      );
      transition = choose(random, allowed(ids, used, previous?.transition));
    }
    let camera: CameraShot | undefined;
    if (scene.footage !== undefined) {
      const ids = CAMERA_SHOTS.filter(
        (id) => scene.footage === 'recording' || id !== 'freeze-annotate',
      );
      camera = choose(random, allowed(ids, used, previous?.camera));
    }
    let framing: ShotChoice['framing'];
    if (scene.kind === 'showcase' && scene.footage !== undefined) {
      const share = options.mode === 'creative' ? 0.5 : 0.34;
      framing = (options.bleedAllowed[index] ?? false) && random() < share ? 'bleed' : 'framed';
    }
    const shot: PlannedShot = {
      entrance,
      text,
      transition,
      ...(camera === undefined ? {} : { camera }),
      ...(framing === undefined ? {} : { framing }),
    };
    for (const id of [entrance, text, transition, camera]) {
      if (id !== undefined) {
        used.add(id);
      }
    }
    shots.push(shot);
    previous = shot;
  });
  return shots;
}
