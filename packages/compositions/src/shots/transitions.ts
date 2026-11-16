// Modified from video-shotcraft@13c74a7 (assets/lib/FlashCut.tsx; references/shots/transition: shot-transitions ›
// mask-wipe and whip-pan (brake), bottom-push-stack-wipe, circle-match-iris, page-turn-transitions ›
// barn-door-split, transition-hidden-cut › invisible-cut and light-leak-burn, wipe-transitions › blinds-slice and
// clock-wipe, card-flip-reveal; interaction: theme-switch-moves › theme-sweep-toggle), Apache-2.0, Copyright 2026
// Wei Yihao. See THIRD_PARTY_NOTICES.md.
// The incoming scene draws on top of the outgoing one, which keeps rendering for the transition's length
// (barn doors put the outgoing halves on top). Timing is shortened to fit 2–6 s scenes. The Q2 recipes change only
// transforms, opacity and clip paths of the two scenes (plus the sweep and leak overlays drawn above them);
// crossfade, zoom-through and split-open are generic moves written here, not ported.

import type { TransitionShot } from '@shipreel/schema';

import { bezier, EASE, mix, ramp } from './easing.js';
import type { MotionStyle } from './entrances.js';

/** Frames the outgoing scene stays visible under (or over) the incoming one. 0 = hard cut. */
export const TRANSITION_FRAMES: Readonly<Record<TransitionShot, number>> = {
  cut: 0,
  flash: 0,
  portal: 24,
  'push-up': 26,
  iris: 30,
  'diagonal-wipe': 30,
  'barn-door': 28,
  crossfade: 12,
  whip: 26,
  'slide-over': 26,
  'sweep-cut': 20,
  'light-leak': 30,
  blinds: 28,
  'clock-wipe': 26,
  'card-flip': 24,
  'zoom-through': 20,
  'split-open': 24,
};

/**
 * Transitions that open the incoming scene through a shape. The shape is that scene's entrance, so its footage
 * sits at rest inside it (Q3: an iris over a panel still tracing in showed a white disc with a black arc).
 */
export const SHAPE_REVEALS: ReadonlySet<TransitionShot> = new Set<TransitionShot>([
  'portal',
  'iris',
  'diagonal-wipe',
  'blinds',
  'clock-wipe',
  'split-open',
]);

/** The flash bloom spans 5 frames before and 5 after the cut. */
export const FLASH_FRAMES = 10;

/** Where the hidden-cut recipes switch scenes, as a fraction of the transition (their overlay covers the frame). */
export const HIDDEN_CUT_AT: Readonly<Partial<Record<TransitionShot, number>>> = {
  'sweep-cut': 0.5,
  'light-leak': 0.4,
};

interface Size {
  readonly width: number;
  readonly height: number;
}

const portalEase = bezier(0.7, 0, 0.3, 1);
const pushEase = bezier(0.12, 0.9, 0.2, 1);
const irisEase = bezier(0.62, 0, 0.32, 1);
const sweepEase = bezier(0.3, 0, 0.35, 1);
const doorEase = bezier(0.42, 0, 0.8, 0.25);
const SLANT = Math.tan((15 * Math.PI) / 180);
const occluderEase = bezier(0.3, 0, 0.7, 1);
const clockEase = bezier(0.45, 0, 0.2, 1);
const flipOutEase = bezier(0.55, 0, 1, 0.45);
/** card-flip: the previous scene is edge-on after this many frames, then the next one turns in. */
const FLIP_HALF = 10;
const BLIND_SLATS = 8;
/** Pixel scale of the shotcraft values, which are tuned for 1920 px wide frames. */
const px = (size: Size): number => size.width / 1920;

/**
 * whip (shot-transitions B, brake): one continuous speed curve, a 3-frame start then an exponential decay
 * (τ = 5.5 f), integrated and normalised over the transition: about 70 % of the way in the first 30 % of the time,
 * then a long ease-out tail into place.
 */
const WHIP_TAU = 5.5;
function whipIntegral(t: number): number {
  const tau = WHIP_TAU;
  if (t <= 3) {
    return (tau * tau - tau * (t + tau) * Math.exp(-t / tau)) / 3;
  }
  return whipIntegral(3) + tau * (Math.exp(-3 / tau) - Math.exp(-t / tau));
}
export function whipProgress(frame: number): number {
  const t = Math.min(TRANSITION_FRAMES.whip, Math.max(0, frame));
  return whipIntegral(t) / whipIntegral(TRANSITION_FRAMES.whip);
}
/** The whip's speed relative to its peak (frame 3), 0–1: the skew that sells the pan. */
function whipSpeed(frame: number): number {
  const t = Math.max(0, frame);
  return (Math.min(1, t / 3) * Math.exp(-t / WHIP_TAU)) / Math.exp(-3 / WHIP_TAU);
}

/** blinds: slat i starts on a quickening wave (shotcraft 24 + 28·(i/11)^0.78, rescaled to 14 f), opens in 12 f. */
function slatOpen(frame: number, i: number): number {
  return ramp(frame, 14 * (i / (BLIND_SLATS - 1)) ** 0.78, 12, EASE.out);
}

/** Rectangles as one clip-path polygon, joined along the top edge (zero-area connectors). */
function rects(
  list: readonly { readonly left: number; readonly right: number }[],
  h: number,
): string {
  const points: string[] = [];
  for (const { left, right } of list) {
    if (right <= left) {
      continue;
    }
    const l = left.toFixed(1);
    const r = right.toFixed(1);
    points.push(
      `${l}px 0px`,
      `${r}px 0px`,
      `${r}px ${String(h)}px`,
      `${l}px ${String(h)}px`,
      `${l}px 0px`,
    );
  }
  return points.length === 0 ? 'inset(0px 0px 100% 0px)' : `polygon(${points.join(', ')})`;
}

/** clock-wipe: the sector swept clockwise from 12 o'clock by `degrees`, as a polygon round the centre. */
function sector(degrees: number, size: Size): string {
  const { width: w, height: h } = size;
  const radius = Math.hypot(w, h);
  const at = (deg: number): string => {
    const a = (deg * Math.PI) / 180;
    return `${(w / 2 + radius * Math.sin(a)).toFixed(1)}px ${(h / 2 - radius * Math.cos(a)).toFixed(1)}px`;
  };
  const points = [`${String(w / 2)}px ${String(h / 2)}px`, at(0)];
  for (let deg = 45; deg < degrees; deg += 45) {
    points.push(at(deg));
  }
  points.push(at(degrees));
  return `polygon(${points.join(', ')})`;
}

/** The incoming scene during its first TRANSITION_FRAMES frames; undefined when it is at rest. */
export function incomingAt(id: TransitionShot, frame: number, size: Size): MotionStyle | undefined {
  const length = TRANSITION_FRAMES[id];
  if (length === 0 || frame >= length) {
    return undefined;
  }
  const p = Math.max(0, frame) / length;
  const { width: w, height: h } = size;
  switch (id) {
    case 'portal': {
      // B grows inside a window from the middle; window and content share one curve.
      const t = portalEase(p);
      const s = mix(0.42, 1, t);
      const insetY = ((1 - s) / 2) * h;
      const insetX = ((1 - s) / 2) * w;
      return {
        opacity: 1,
        transform: `scale(${s.toFixed(4)})`,
        clipPath: `inset(${insetY.toFixed(1)}px ${insetX.toFixed(1)}px round ${(22 * (1 - t)).toFixed(1)}px)`,
      };
    }
    case 'push-up':
      return { opacity: 1, transform: `translateY(${((1 - pushEase(p)) * h).toFixed(1)}px)` };
    case 'iris': {
      const radius = 30 + (Math.hypot(w / 2, h / 2) * 1.1 - 30) * irisEase(p);
      return {
        opacity: 1,
        transform: 'none',
        clipPath: `circle(${radius.toFixed(1)}px at 50% 50%)`,
      };
    }
    case 'diagonal-wipe': {
      const x = sweepX(p, size);
      return {
        opacity: 1,
        transform: 'none',
        clipPath: `polygon(${(x + SLANT * h).toFixed(1)}px 0px, ${String(w + 10)}px 0px, ${String(w + 10)}px ${String(h)}px, ${x.toFixed(1)}px ${String(h)}px)`,
      };
    }
    case 'barn-door': {
      const scale = 1.08 - 0.08 * ramp(frame, 4, 26, EASE.snappy);
      return { opacity: 1, transform: `scale(${scale.toFixed(4)})`, transformOrigin: '50% 46%' };
    }
    case 'crossfade':
      return { opacity: EASE.smooth(p), transform: 'none' };
    case 'whip':
      return {
        opacity: 1,
        transform: `translateX(${((1 - whipProgress(frame)) * w).toFixed(1)}px) skewX(${(-5 * whipSpeed(frame)).toFixed(2)}deg)`,
      };
    case 'slide-over':
      return { opacity: 1, transform: `translateX(${((1 - pushEase(p)) * w).toFixed(1)}px)` };
    case 'sweep-cut':
    case 'light-leak': {
      // Hidden until the overlay covers the cut; the sweep's "one take" drift settles in after it.
      const cut = HIDDEN_CUT_AT[id] ?? 0.5;
      if (p < cut) {
        return { opacity: 0, transform: 'none' };
      }
      const drift = id === 'sweep-cut' ? 28 * px(size) * (1 - EASE.out((p - cut) / (1 - cut))) : 0;
      return { opacity: 1, transform: `translateX(${drift.toFixed(1)}px)` };
    }
    case 'blinds': {
      const slat = w / BLIND_SLATS;
      const list = Array.from({ length: BLIND_SLATS }, (_, i) => ({
        left: i * slat,
        right: i * slat + (slat + 0.5) * slatOpen(frame, i),
      }));
      return { opacity: 1, transform: 'none', clipPath: rects(list, h) };
    }
    case 'clock-wipe':
      return { opacity: 1, transform: 'none', clipPath: sector(360 * clockEase(p), size) };
    case 'card-flip': {
      if (frame < FLIP_HALF) {
        return { opacity: 0, transform: 'none' };
      }
      const angle = mix(-90, 0, EASE.overshoot((frame - FLIP_HALF) / (length - FLIP_HALF)));
      return { opacity: 1, transform: `perspective(1600px) rotateY(${angle.toFixed(2)}deg)` };
    }
    case 'zoom-through':
      return {
        opacity: ramp(p, 0.2, 0.55, EASE.smooth),
        transform: `scale(${mix(0.86, 1, EASE.out(p)).toFixed(4)})`,
      };
    case 'split-open': {
      const inset = ((1 - EASE.smooth(p)) * w) / 2;
      return {
        opacity: 1,
        transform: `scale(${(1.06 - 0.06 * EASE.out(p)).toFixed(4)})`,
        clipPath: `inset(0px ${inset.toFixed(1)}px)`,
      };
    }
    case 'cut':
    case 'flash':
      return undefined;
  }
}

/** Where the diagonal sweep's edge crosses the bottom of the frame. */
export function sweepX(progress: number, size: Size): number {
  return mix(size.width + 20, -SLANT * size.height - 20, sweepEase(progress));
}

export interface OutgoingFrame {
  readonly style?: MotionStyle;
  /** Black dim over the outgoing scene, 0–1. */
  readonly dim?: number;
  /** Barn doors: the two halves move out separately, drawn above the incoming scene. */
  readonly doors?: { readonly left: string; readonly right: string; readonly crack: number };
}

/** The outgoing scene `frame` frames after the next scene started (0 ≤ frame < TRANSITION_FRAMES[id]). */
export function outgoingAt(id: TransitionShot, frame: number, size: Size): OutgoingFrame {
  const length = TRANSITION_FRAMES[id];
  if (length === 0) {
    return {};
  }
  const p = Math.min(1, Math.max(0, frame) / length);
  switch (id) {
    case 'portal':
      return { dim: 0.26 * ramp(frame, 0, length, EASE.out) };
    case 'push-up':
      return {
        style: {
          opacity: 1,
          transform: `translateY(${(-pushEase(p) * size.height).toFixed(1)}px)`,
        },
      };
    case 'iris': {
      const away = EASE.exit(p);
      return {
        style: {
          opacity: 1,
          transform: `scale(${(1 + 0.19 * away).toFixed(4)})`,
          filter: `brightness(${(1 - 0.55 * away).toFixed(3)})`,
        },
      };
    }
    case 'diagonal-wipe':
      return {};
    case 'barn-door': {
      // A hairline cracks the frame open, then the two halves accelerate out to the sides.
      const gap = 16 * EASE.exit(ramp(frame, 4, 6));
      const travel = (size.width / 2 + 80) * doorEase(ramp(frame, 6, 22));
      const offset = gap / 2 + travel;
      return {
        doors: {
          left: `translateX(${(-offset).toFixed(1)}px)`,
          right: `translateX(${offset.toFixed(1)}px)`,
          crack: ramp(frame, 0, 6, EASE.snappy) * (1 - ramp(frame, 8, 4)),
        },
      };
    }
    case 'crossfade':
    case 'blinds':
    case 'clock-wipe':
    case 'light-leak':
      return {};
    case 'whip':
      return {
        style: {
          opacity: 1,
          transform: `translateX(${(-whipProgress(frame) * size.width).toFixed(1)}px) skewX(${(-5 * whipSpeed(frame)).toFixed(2)}deg)`,
        },
      };
    case 'slide-over': {
      const e = pushEase(p);
      return {
        style: {
          opacity: 1,
          transform: `translateX(${(-0.2 * e * size.width).toFixed(1)}px) scale(${(1 - 0.06 * e).toFixed(4)})`,
        },
        dim: 0.3 * e,
      };
    }
    case 'sweep-cut': {
      // Dragged a little left (ease-in) until the cut, as if the same shot were caught by the sweep.
      const drag = -28 * px(size) * EASE.exit(Math.min(1, p / (HIDDEN_CUT_AT['sweep-cut'] ?? 0.5)));
      return { style: { opacity: 1, transform: `translateX(${drag.toFixed(1)}px)` } };
    }
    case 'card-flip': {
      if (frame >= FLIP_HALF) {
        return { style: { opacity: 0, transform: 'none' } };
      }
      const angle = 90 * flipOutEase(frame / FLIP_HALF);
      return {
        style: { opacity: 1, transform: `perspective(1600px) rotateY(${angle.toFixed(2)}deg)` },
        dim: 0.45 * Math.sin((angle * Math.PI) / 180),
      };
    }
    case 'zoom-through':
      return {
        style: {
          opacity: 1 - ramp(p, 0.15, 0.55, EASE.smooth),
          transform: `scale(${(1 + 0.35 * EASE.exit(Math.min(1, p / 0.7))).toFixed(4)})`,
        },
      };
    case 'split-open':
      return { dim: 0.3 * EASE.smooth(p) };
    case 'cut':
    case 'flash':
      return {};
  }
}

/** Flash bloom opacity, `frame` counted from 5 frames before the cut (0 → 0.85 at 4 → 0 at 10). */
export function flashOpacity(frame: number): number {
  if (frame < 0 || frame >= FLASH_FRAMES) {
    return 0;
  }
  return frame < 4 ? (0.85 * frame) / 4 : 0.85 * (1 - (frame - 4) / 6);
}

/** What a hidden-cut transition draws above both scenes: the sweep's soft dark foreground or the warm light leak. */
export type TransitionOverlay =
  | {
      readonly kind: 'sweep';
      /** Left edge of the occluder in px (it moves right to left), its full width and each soft edge's width. */
      readonly x: number;
      readonly width: number;
      readonly soft: number;
    }
  | {
      readonly kind: 'leak';
      /** 0–1 light intensity; the warm wash over the frame follows its cube. */
      readonly intensity: number;
      /** Offset of the leak along its top-right → bottom-left diagonal, in px. */
      readonly dx: number;
      readonly dy: number;
    };

/** The overlay `frame` frames into a hidden-cut transition; undefined outside it and for every other transition. */
export function overlayAt(
  id: TransitionShot,
  frame: number,
  size: Size,
): TransitionOverlay | undefined {
  const length = TRANSITION_FRAMES[id];
  if (frame < 0 || frame >= length) {
    return undefined;
  }
  const p = frame / length;
  const { width: w, height: h } = size;
  switch (id) {
    case 'sweep-cut':
      // A 2.0w solid core with 0.2w soft edges sweeps from off the right edge to off the left one; the frame is
      // fully covered while x is between −1.2w and −0.2w, and the cut sits in the middle of that (p = 0.5).
      return {
        kind: 'sweep',
        x: mix(w, -2.4 * w, occluderEase(p)),
        width: 2.4 * w,
        soft: 0.2 * w,
      };
    case 'light-leak': {
      // Rises with t² to its peak at the cut, then lets go more slowly (shotcraft: 28 f up, 43 f down).
      const cut = HIDDEN_CUT_AT['light-leak'] ?? 0.4;
      const intensity = p < cut ? (p / cut) ** 2 : (1 - (p - cut) / (1 - cut)) ** 2;
      return { kind: 'leak', intensity, dx: mix(0.35, -0.35, p) * w, dy: mix(-0.35, 0.35, p) * h };
    }
    default:
      return undefined;
  }
}
