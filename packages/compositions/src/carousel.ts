import type { Box, Scene, Storyboard } from '@shipreel/schema';

// Carousel pages (PRD F-7 v1.7: 4:5, 5–8 pages, PNG + PDF; decision C): a cover from the hook, one page per key
// moment (showcase) showing the WHOLE source frame at the scene's key still with a spotlight and outline on the key
// region (never a zoomed crop), then the claim and the CTA. With too few pages, an overview page (the first clip's
// opening frame, no spotlight) goes before the first moment; beyond 8 pages, the last moments are dropped.

export const CAROUSEL_MIN_PAGES = 5;
export const CAROUSEL_MAX_PAGES = 8;

export interface CarouselPage {
  readonly kind: 'cover' | 'overview' | 'moment' | 'claim' | 'cta';
  readonly scene: Scene;
  /** Footage pages: the source frame shown, in ms from the asset start. */
  readonly sourceMs?: number;
  /** Footage pages: the key region to spotlight (0–1 box of the source), if the scene zooms to one. */
  readonly spotlight?: Box;
}

export class CarouselError extends Error {
  override readonly name = 'CarouselError';
}

const FULL = '0,0,1,1';

/** The key region of a footage scene: the box its camera lands on (the second zoom keyframe). */
export function keyRegion(scene: Scene): Box | undefined {
  const keys = scene.zoom?.keyframes ?? [];
  const landing = keys[1] ?? keys[0];
  return landing === undefined || landing.box.join() === FULL ? undefined : landing.box;
}

/** The source frame a scene's still shows: its settled key still, else the middle of its clip. */
export function stillSourceMs(scene: Scene): number {
  if (scene.still !== undefined) {
    return scene.still.atMs;
  }
  const source = scene.source;
  return source === undefined ? 0 : Math.round((source.startMs + source.endMs) / 2);
}

/** A whole-frame page of a footage scene at its key still, with the key region spotlit. */
export function momentPage(scene: Scene): CarouselPage {
  const spotlight = keyRegion(scene);
  return {
    kind: 'moment',
    scene,
    sourceMs: stillSourceMs(scene),
    ...(spotlight === undefined ? {} : { spotlight }),
  };
}

export function planCarousel(storyboard: Storyboard): CarouselPage[] {
  const scenes = storyboard.scenes;
  const hook = scenes.find((scene) => scene.kind === 'hook') ?? scenes[0];
  const footage = scenes.filter((scene) => scene.kind === 'showcase' && scene.source !== undefined);
  const claim = scenes.find((scene) => scene.kind === 'claim');
  const cta = scenes.find((scene) => scene.kind === 'cta');
  if (hook === undefined || footage.length === 0) {
    throw new CarouselError('A carousel needs a hook scene and at least one footage scene');
  }
  const tail: CarouselPage[] = [
    ...(claim === undefined ? [] : [{ kind: 'claim' as const, scene: claim }]),
    ...(cta === undefined ? [] : [{ kind: 'cta' as const, scene: cta }]),
  ];
  const cover: CarouselPage = { kind: 'cover', scene: hook };
  const room = CAROUSEL_MAX_PAGES - 1 - tail.length;
  const middle = footage.slice(0, room).map(momentPage);
  const first = footage[0];
  if (1 + middle.length + tail.length < CAROUSEL_MIN_PAGES && first?.source !== undefined) {
    middle.unshift({ kind: 'overview', scene: first, sourceMs: first.source.startMs });
  }
  const pages = [cover, ...middle, ...tail];
  if (pages.length < CAROUSEL_MIN_PAGES) {
    throw new CarouselError(
      `Only ${String(pages.length)} carousel pages; at least ${String(CAROUSEL_MIN_PAGES)} are needed`,
    );
  }
  return pages;
}
