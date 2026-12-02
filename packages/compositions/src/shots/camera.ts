// Modified from video-shotcraft@13c74a7 (assets/lib/PageCam.tsx presets; references/shots/camera: cursor-flyover,
// crash-zoom-punch › overshoot-rebound, depth-layer-moves › multiplane; opening: crane-rise-reveal; rhythm:
// rhythm-interrupt-moves › jump-cut-punch-in, speed-ramp-freeze › freeze-annotate), Apache-2.0, Copyright 2026 Wei
// Yihao. See THIRD_PARTY_NOTICES.md. The storyboard's zoom keyframes say where the camera goes; the camera recipe
// says how it travels between them and what it does while it holds. Magnitudes are toned down for real recordings
// (a recording goes soft when pushed past its resolution).

import type { Box, CameraShot, SceneZoom } from '@shipreel/schema';
import { CAMERA_HOLD, EDGE_EPSILON } from '@shipreel/schema';

import { msToFrames } from '../timeline.js';
import { bezier, EASE, ramp } from './easing.js';

export interface CameraFrame {
  /** The view (0–1 box of the source) at this frame. */
  readonly box: Box;
  /** Source frame to show, scene-relative (the freeze holds one frame, then playback resumes). */
  readonly sourceFrame: number;
  /** jump-in: brief darken tick right after a step. */
  readonly brightness?: number;
  /** parallax: the background layer's horizontal shift in px of the frame, at 1/2 the footage speed. */
  readonly parallax?: number;
  /** freeze-annotate: a circle drawn round the target. */
  readonly annotate?: { readonly box: Box; readonly progress: number; readonly opacity: number };
}

/** The freeze lasts 45 frames (shotcraft: at least 45). */
export const FREEZE_FRAMES = 45;

const flyEase = bezier(0.55, 0, 0.18, 1);
const craneEase = bezier(0.2, 0, 0.25, 1);
const panEase = bezier(0.45, 0, 0.18, 1);

const area = (box: Box): number => box[2] * box[3];

function lerpBox(a: Box, b: Box, t: number): Box {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
    a[3] + (b[3] - a[3]) * t,
  ];
}

/**
 * Scales a box about its centre (factor > 1 shows more, < 1 pushes in), kept inside the frame. T46 (BACKLOG B11): a
 * view that reaches below the recording (a full-bleed key region at its bottom edge) keeps that reach, and a push-in
 * keeps an edge that lies on the recording's edge, so a key region there stays in view; a view on two opposite edges
 * does not push in.
 */
export function scaleBox(box: Box, factor: number): Box {
  const [x, y, w, h] = box;
  const onLeft = x <= EDGE_EPSILON;
  const onRight = x + w >= 1 - EDGE_EPSILON;
  const onTop = y <= EDGE_EPSILON;
  const onBottom = Math.abs(y + h - 1) <= EDGE_EPSILON;
  if (factor < 1 && ((onLeft && onRight) || (onTop && onBottom))) {
    return box;
  }
  const width = Math.min(1, w * factor);
  const height = Math.min(1, h * factor);
  const cx = x + w / 2;
  const cy = y + h / 2;
  const bottom = Math.max(1, y + h);
  let left = Math.min(1 - width, Math.max(0, cx - width / 2));
  let top = Math.min(bottom - height, Math.max(0, cy - height / 2));
  if (factor < 1) {
    left = onLeft ? 0 : onRight ? 1 - width : left;
    top = onTop ? 0 : onBottom ? 1 - height : top;
  }
  return [left, top, width, height];
}

/** Moves a box sideways, kept inside the frame; a box on the recording's left edge does not drift right (T46). */
function shiftBox(box: Box, dx: number): Box {
  const [x, y, w, h] = box;
  if (dx > 0 && x <= EDGE_EPSILON) {
    return box;
  }
  return [Math.min(1 - w, Math.max(0, x + dx)), y, w, h];
}

/** The landing frame: the second keyframe (the first move's end), where the key moment plays. */
export function landingFrame(zoom: SceneZoom | undefined): number {
  const keys = zoom?.keyframes ?? [];
  return msToFrames((keys[1] ?? keys[0])?.atMs ?? 0);
}

/** Camera state at `frame` (scene-relative). Without a recipe the camera glides (the template default). */
export function cameraAt(
  camera: CameraShot | undefined,
  zoom: SceneZoom | undefined,
  frame: number,
  durationFrames: number,
): CameraFrame {
  const keys = zoom?.keyframes ?? [];
  const recipe = camera ?? 'glide';
  const first = keys[0];
  if (first === undefined) {
    return { box: [0, 0, 1, 1], sourceFrame: frame };
  }
  const land = landingFrame(zoom);
  const freezeFrom = land + 6;
  const freezing = recipe === 'freeze-annotate';
  const sourceFrame = !freezing
    ? frame
    : frame < freezeFrom
      ? frame
      : frame < freezeFrom + FREEZE_FRAMES
        ? freezeFrom
        : frame - FREEZE_FRAMES;

  let box: Box = first.box;
  let brightness: number | undefined;
  let segmentEnded = true;
  for (let i = 1; i < keys.length; i += 1) {
    const from = keys[i - 1];
    const to = keys[i];
    if (from === undefined || to === undefined) {
      continue;
    }
    const start = msToFrames(from.atMs);
    const end = Math.max(start + 1, msToFrames(to.atMs));
    if (frame >= end) {
      box = to.box;
      continue;
    }
    if (frame <= start) {
      box = from.box;
      segmentEnded = false;
      break;
    }
    segmentEnded = false;
    const u = (frame - start) / (end - start);
    const pullingBack = area(to.box) > area(from.box);
    if (pullingBack || recipe === 'crane') {
      box = lerpBox(from.box, to.box, craneEase(u));
    } else if (recipe === 'flyover') {
      // Pull out 8 % mid-flight, then land.
      box = scaleBox(lerpBox(from.box, to.box, flyEase(u)), 1 + 0.08 * Math.sin(Math.PI * u));
    } else if (recipe === 'punch') {
      // Wind back 3 % over the first 6 frames, then a fast push that lands hard.
      const wind = Math.min(6, (end - start) / 3);
      const local = frame - start;
      box =
        local < wind
          ? scaleBox(from.box, 1 + 0.03 * EASE.smooth(local / wind))
          : lerpBox(
              scaleBox(from.box, 1.03),
              to.box,
              EASE.exit((local - wind) / (end - start - wind)),
            );
    } else if (recipe === 'jump-in') {
      // Hard steps toward the target, with a 2-frame darken tick on each step.
      const step = u < 1 / 3 ? 0 : u < 2 / 3 ? 1 : 2;
      box = step === 0 ? from.box : step === 1 ? lerpBox(from.box, to.box, 0.5) : to.box;
      const stepStart = start + Math.ceil(((end - start) * step) / 3);
      if (step > 0 && frame - stepStart < 2) {
        brightness = 0.92;
      }
    } else {
      box = lerpBox(from.box, to.box, EASE.camera(u));
    }
    break;
  }

  // Holding after the moves (and between them for the alive-hold recipes).
  const last = keys[keys.length - 1];
  const settledFrom = msToFrames(last?.atMs ?? 0);
  const holding = frame - land;
  let parallax: number | undefined;
  let annotate: CameraFrame['annotate'];
  if (segmentEnded || frame >= land) {
    switch (recipe) {
      case 'glide':
        box = scaleBox(
          box,
          1 / (1 + CAMERA_HOLD.push * ramp(frame, settledFrom, 120, EASE.smooth)),
        );
        break;
      case 'crane':
        box = scaleBox(box, 1 / (1 + 0.015 * ramp(frame, settledFrom, 90, EASE.smooth)));
        break;
      case 'breath':
        if (holding > 0) {
          box = scaleBox(box, 1 + 0.005 * Math.sin((2 * Math.PI * holding) / 22));
        }
        break;
      case 'punch':
        if (holding > 0 && frame < settledFrom + 1 + 30) {
          // One damped rebound of about 4 %.
          box = scaleBox(
            box,
            1 / (1 + 0.04 * Math.exp(-holding / 2.2) * Math.cos((Math.PI * holding) / 5.2)),
          );
        }
        break;
      case 'jump-in':
        if (holding > 0) {
          box = scaleBox(box, 1 / (1 + 0.008 * ramp(frame, land, 30, EASE.smooth)));
        }
        break;
      case 'parallax': {
        const span = Math.max(30, durationFrames - land);
        const drive = panEase(ramp(frame, land, span));
        box = shiftBox(box, CAMERA_HOLD.drift * box[2] * drive);
        parallax = -0.5 * CAMERA_HOLD.drift * drive;
        break;
      }
      case 'freeze-annotate': {
        const target = keys[1]?.box ?? box;
        const progress = ramp(frame, freezeFrom + 4, 10, EASE.swift);
        const opacity = 1 - ramp(frame, freezeFrom + FREEZE_FRAMES - 8, 8);
        if (frame >= freezeFrom && opacity > 0) {
          annotate = { box: target, progress, opacity };
        }
        break;
      }
      case 'flyover':
        break;
    }
  }
  return {
    box,
    sourceFrame,
    ...(brightness === undefined ? {} : { brightness }),
    ...(parallax === undefined ? {} : { parallax }),
    ...(annotate === undefined ? {} : { annotate }),
  };
}
