// Modified from video-shotcraft@13c74a7 (demos/_fixtures/Polish.tsx, Motion.tsx, Look.tsx), Apache-2.0,
// Copyright 2026 Wei Yihao. See THIRD_PARTY_NOTICES.md. Easing presets and timeline helpers rewritten as pure,
// dependency-free functions so the shot library is deterministic and testable without Remotion.

export type Ease = (t: number) => number;

export const clamp01 = (t: number): number => Math.min(1, Math.max(0, t));
export const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

/** CSS cubic-bezier(x1, y1, x2, y2) as an easing function (Newton–Raphson with a bisection fallback). */
export function bezier(x1: number, y1: number, x2: number, y2: number): Ease {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (t: number): number => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t: number): number => ((ay * t + by) * t + cy) * t;
  const slopeX = (t: number): number => (3 * ax * t + 2 * bx) * t + cx;
  const solve = (x: number): number => {
    let t = x;
    for (let i = 0; i < 8; i += 1) {
      const error = sampleX(t) - x;
      if (Math.abs(error) < 1e-6) {
        return t;
      }
      const slope = slopeX(t);
      if (Math.abs(slope) < 1e-6) {
        break;
      }
      t -= error / slope;
    }
    let lo = 0;
    let hi = 1;
    t = x;
    for (let i = 0; i < 30; i += 1) {
      const value = sampleX(t);
      if (Math.abs(value - x) < 1e-6) {
        break;
      }
      if (value < x) {
        lo = t;
      } else {
        hi = t;
      }
      t = (lo + hi) / 2;
    }
    return t;
  };
  return (t: number): number => {
    const x = clamp01(t);
    if (x === 0 || x === 1) {
      return x;
    }
    return sampleY(solve(x));
  };
}

/** The shotcraft easing table (Polish.tsx EASE). */
export const EASE = {
  /** ≈ expo-out: fast start, long settle. */
  snappy: bezier(0.16, 1, 0.3, 1),
  /** ≈ quint-out. */
  out: bezier(0.22, 1, 0.36, 1),
  smooth: bezier(0.65, 0, 0.35, 1),
  swift: bezier(0.4, 0, 0.2, 1),
  exit: bezier(0.7, 0, 0.84, 0),
  /** Overshoots about 8 %. */
  overshoot: bezier(0.34, 1.45, 0.64, 1),
  /** PageCam default camera ease. */
  camera: bezier(0.33, 0, 0.15, 1),
  linear: (t: number): number => clamp01(t),
} as const;

export const outCubic: Ease = (t) => 1 - (1 - clamp01(t)) ** 3;
export const inCubic: Ease = (t) => clamp01(t) ** 3;
export const outQuad: Ease = (t) => 1 - (1 - clamp01(t)) ** 2;
export const inOutCubic: Ease = (t) => {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
};
/** Penner back-out with s = 1.70158 (≈ 10 % overshoot). */
export const outBack: Ease = (t) => {
  const s = 1.70158;
  const x = clamp01(t) - 1;
  return x * x * ((s + 1) * x + s) + 1;
};
export const smootherstep: Ease = (t) => {
  const x = clamp01(t);
  return x * x * x * (x * (x * 6 - 15) + 10);
};

/** ease(clamp01((frame − start) / duration)): every recipe is a set of these windows. */
export function ramp(
  frame: number,
  start: number,
  duration: number,
  ease: Ease = EASE.linear,
): number {
  return ease(clamp01((frame - start) / Math.max(1e-6, duration)));
}

/**
 * A damped spring from 0 to 1 starting at `start` (frames at 30 fps), closed form. Matches the feel of Remotion's
 * spring for the same damping / stiffness / mass; used where a recipe asks for `springAt`.
 */
export function springAt(
  frame: number,
  start: number,
  config: { damping?: number; stiffness?: number; mass?: number } = {},
): number {
  const { damping = 18, stiffness = 170, mass = 1 } = config;
  const t = (frame - start) / 30;
  if (t <= 0) {
    return 0;
  }
  const omega = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  if (zeta < 1) {
    const omegaD = omega * Math.sqrt(1 - zeta * zeta);
    return (
      1 -
      Math.exp(-zeta * omega * t) *
        (Math.cos(omegaD * t) + ((zeta * omega) / omegaD) * Math.sin(omegaD * t))
    );
  }
  return 1 - Math.exp(-omega * t) * (1 + omega * t);
}
