// Modified from video-shotcraft@13c74a7 (references/shots: brand-frame-snap, overhead-camera-moves › tilt-reveal,
// glass-pill-dictation-typing, element-body-moves › contact-shadow-lift, list-reveal, row-embed, draw-svg-trace),
// Apache-2.0, Copyright 2026 Wei Yihao. See THIRD_PARTY_NOTICES.md. Numbers follow the tuned demo values, retimed
// where a scene is shorter; every entrance ends at rest (identity), so stills and the layout export are unchanged.

import type { EntranceShot } from '@shipreel/schema';

import {
  bezier,
  clamp01,
  EASE,
  inOutCubic,
  mix,
  outCubic,
  outQuad,
  ramp,
  springAt,
} from './easing.js';

/** Style values a recipe sets on an element (CSS strings), plus recipe-specific extras for decorations. */
export interface MotionStyle {
  readonly opacity: number;
  readonly transform: string;
  readonly transformOrigin?: string;
  readonly filter?: string;
  readonly clipPath?: string;
}

export interface EntranceFrame {
  readonly style: MotionStyle;
  /** frame-drop: brand bands at the frame edges, thickness in px. */
  readonly bands?: number;
  /** trace-in: stroke drawn around the panel, 0–1, and its opacity. */
  readonly trace?: { readonly progress: number; readonly opacity: number; readonly width: number };
  /** lift: 0–1 extra elevation for the panel shadow. */
  readonly lift?: number;
}

/** Frames until every entrance has settled. */
export const ENTRANCE_SETTLED = 44;

const REST: MotionStyle = { opacity: 1, transform: 'none' };
const listEase = bezier(0.3, 1.18, 0.5, 1);
const dropEase = bezier(0.5, 0, 0.8, 0.75);

const blur = (px: number): string | undefined =>
  px < 0.05 ? undefined : `blur(${px.toFixed(2)}px)`;

/**
 * The entrance at `frame` (scene-relative, may be negative before a delay) for an element of `size` px. `delay`
 * shifts the whole recipe. Returns the rest style once the recipe has finished.
 */
export function entranceAt(
  id: EntranceShot,
  frame: number,
  size: { readonly width: number; readonly height: number },
  delay = 0,
): EntranceFrame {
  const f = frame - delay;
  if (f >= ENTRANCE_SETTLED) {
    return { style: REST };
  }
  switch (id) {
    case 'settle': {
      // Present first (2 f), then settle from 1.25× and a soft blur.
      const scale = 1.25 - 0.25 * ramp(f, 0, 20, EASE.snappy);
      const blurPx = 0.003 * size.width * (1 - ramp(f, 0, 14, EASE.out));
      return {
        style: {
          opacity: clamp01(f / 2),
          transform: `scale(${scale.toFixed(4)})`,
          ...withFilter(blur(blurPx)),
        },
      };
    }
    case 'frame-drop': {
      // The brand frame grows from the edges, then the panel springs up into it.
      const d = springAt(f, 6, { damping: 15, stiffness: 115 });
      const drop = 0.76 * size.height * (1 - d);
      return {
        style: {
          opacity: clamp01(5 * d),
          transform: `perspective(2400px) translateY(${drop.toFixed(1)}px) rotateX(${(18 * (1 - d)).toFixed(3)}deg) scale(${(0.88 + 0.12 * d).toFixed(4)})`,
          transformOrigin: '50% 100%',
        },
        bands: 40 * ramp(f, -1, 19, EASE.snappy),
      };
    }
    case 'hinge-up': {
      // Lies tilted back, hinges up about its bottom edge, overshoots 2.2° and settles.
      const lift = ramp(f, 0, 20, EASE.swift);
      const q = mix(0, 1 + 2.2 / 60, lift) - (2.2 / 60) * ramp(f, 20, 10, EASE.smooth);
      return {
        style: {
          opacity: ramp(f, 0, 10),
          transform: `perspective(${mix(700, 1500, lift).toFixed(0)}px) rotateX(${(60 * (1 - q)).toFixed(3)}deg)`,
          transformOrigin: '50% 100%',
        },
      };
    }
    case 'lift': {
      // Rises off the page while a separate shadow grows (2D version of the card).
      const up = outCubic(f / 10);
      return {
        style: {
          opacity: ramp(f, 0, 6),
          transform: `translateY(${(28 * (1 - up)).toFixed(2)}px) scale(${(1 + 0.03 * (1 - up)).toFixed(4)})`,
        },
        lift: up * (1 - ramp(f, 14, 20, EASE.smooth)),
      };
    }
    case 'rise-unblur': {
      const lin = clamp01(f / 24);
      const p = listEase(lin);
      return {
        style: {
          opacity: Math.min(1, 2.2 * lin),
          transform: `translateY(${(44 * (1 - p)).toFixed(2)}px) scale(${(0.82 + 0.18 * p).toFixed(4)})`,
          transformOrigin: '30% 50%',
          ...withFilter(blur((1 - EASE.out(lin)) * 8)),
        },
      };
    }
    case 'drop-in': {
      // Drops from above, flattens and lands with a small press (flight widened to 16 f for panels).
      const air = 1 - dropEase(clamp01(f / 16));
      const scale =
        f < 16 ? mix(1.06, 0.995, 1 - air) : mix(0.995, 1, outQuad(clamp01((f - 16) / 4)));
      return {
        style: {
          opacity: clamp01(f / 3),
          transform: `perspective(900px) translateY(${(-120 * air).toFixed(2)}px) rotateX(${(16 * air).toFixed(3)}deg) scale(${scale.toFixed(4)})`,
        },
      };
    }
    case 'trace-in': {
      // A stroke draws one lap around the panel (28 f), flashes as it closes, then the content inks in.
      const progress = inOutCubic(ramp(f, 0, 28));
      const close = ramp(f, 28, 2) * (1 - ramp(f, 30, 6, EASE.out));
      const t = ramp(f, 22, 12, EASE.out);
      return {
        style: {
          opacity: t,
          transform: `translateY(${(14 * (1 - t)).toFixed(2)}px)`,
          ...withFilter(blur(6 * (1 - t))),
        },
        trace: { progress, opacity: 1 - ramp(f, 34, 10), width: 6 + 5 * close },
      };
    }
  }
}

function withFilter(filter: string | undefined): { filter?: string } {
  return filter === undefined ? {} : { filter };
}
