import type { Box, SceneZoom } from '@shipreel/schema';

import { msToFrames } from './timeline.js';

// Zoom and pan (ARCHITECTURE §8): keyframe boxes are normalized to the source frame, `atMs` is relative to
// the scene start, and the view eases between keyframes. Masks live in the same zoomed layer, so they scale
// and move with the footage.

export const FULL_FRAME: Box = [0, 0, 1, 1];
const MAX_SCALE = 4;

/** Smooth ease-in-out (cubic), deterministic. */
export function ease(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
}

function lerpBox(a: Box, b: Box, t: number): Box {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
    a[3] + (b[3] - a[3]) * t,
  ];
}

/** The zoom box shown at `frame` (scene-relative). Without zoom, the full frame. */
export function zoomBoxAt(zoom: SceneZoom | undefined, frame: number): Box {
  const keyframes = zoom?.keyframes ?? [];
  const first = keyframes[0];
  if (first === undefined) {
    return FULL_FRAME;
  }
  if (frame <= msToFrames(first.atMs)) {
    return first.box;
  }
  for (let i = 1; i < keyframes.length; i += 1) {
    const previous = keyframes[i - 1];
    const next = keyframes[i];
    if (previous === undefined || next === undefined) {
      continue;
    }
    const start = msToFrames(previous.atMs);
    const end = msToFrames(next.atMs);
    if (frame < end) {
      return lerpBox(previous.box, next.box, ease((frame - start) / Math.max(1, end - start)));
    }
  }
  return keyframes[keyframes.length - 1]?.box ?? FULL_FRAME;
}

export interface ZoomTransform {
  readonly scale: number;
  /** Pixel offset applied after scaling, with transform-origin at the top-left corner. */
  readonly translateX: number;
  readonly translateY: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

/**
 * The footage layer for a frame: the source drawn at its own aspect, just covering the frame (Q3 A4: a 1.43:1
 * recording in a 16:9 full-bleed frame). A frame within 1 % of the source aspect (framed shots) is its own layer.
 */
export function footageLayer(frameWidth: number, frameHeight: number, sourceAspect: number): Size {
  const frameAspect = frameWidth / frameHeight;
  if (Math.abs(sourceAspect - frameAspect) / frameAspect <= 0.01) {
    return { width: frameWidth, height: frameHeight };
  }
  return sourceAspect > frameAspect
    ? { width: frameHeight * sourceAspect, height: frameHeight }
    : { width: frameWidth, height: frameWidth / sourceAspect };
}

/**
 * Transform that makes `box` fill the frame as far as possible without showing anything outside the source.
 * The window stays inside the source frame, so edges never show empty space, except below it as far as `box` itself
 * reaches (T46: a full-bleed key region at the recording's bottom edge, lifted above the caption; the layout lays a
 * solid bar over that space). `layer` is the footage layer (`footageLayer`) when it differs from the frame.
 */
export function zoomTransform(
  box: Box,
  frameWidth: number,
  frameHeight: number,
  layer?: Size,
): ZoomTransform {
  if (layer !== undefined && (layer.width !== frameWidth || layer.height !== frameHeight)) {
    return layerTransform(box, frameWidth, frameHeight, layer);
  }
  const [x, y, w, h] = box;
  const scale = Math.min(
    MAX_SCALE,
    Math.max(1, Math.min(1 / Math.max(w, 1e-6), 1 / Math.max(h, 1e-6))),
  );
  const window = 1 / scale;
  const clamp = (center: number, end: number): number =>
    Math.min(end - window / 2, Math.max(window / 2, center));
  const left = clamp(x + w / 2, 1) - window / 2;
  const top = clamp(y + h / 2, Math.max(1, y + h)) - window / 2;
  return { scale, translateX: -left * frameWidth * scale, translateY: -top * frameHeight * scale };
}

/** zoomTransform over a layer that covers the frame at the source's aspect: the box is fitted, then clamped inside. */
function layerTransform(
  box: Box,
  frameWidth: number,
  frameHeight: number,
  layer: Size,
): ZoomTransform {
  const [x, y, w, h] = box;
  const scale = Math.min(
    MAX_SCALE,
    Math.max(
      1,
      Math.min(
        frameWidth / Math.max(w * layer.width, 1e-6),
        frameHeight / Math.max(h * layer.height, 1e-6),
      ),
    ),
  );
  const windowWidth = frameWidth / scale;
  const windowHeight = frameHeight / scale;
  const centerX = Math.min(
    layer.width - windowWidth / 2,
    Math.max(windowWidth / 2, (x + w / 2) * layer.width),
  );
  const centerY = Math.min(
    Math.max(1, y + h) * layer.height - windowHeight / 2,
    Math.max(windowHeight / 2, (y + h / 2) * layer.height),
  );
  return {
    scale,
    translateX: -(centerX - windowWidth / 2) * scale,
    translateY: -(centerY - windowHeight / 2) * scale,
  };
}
