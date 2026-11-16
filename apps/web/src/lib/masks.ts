import type { AssetMasks, Box } from '@shipreel/schema';

// The mask review's box math (S7-W2 R1, PRD F-5), shared by the dialog and its tests. Pure. Boxes are normalized to
// the asset's frame ([x, y, w, h], 0–1), so one set covers every frame of a recording whatever size it shows at.

/** Smaller than this (in either direction) is a click, not a box. */
export const MIN_BOX = 0.01;

const clamp = (value: number): number => Math.min(1, Math.max(0, value));
const round = (value: number): number => Math.round(value * 10_000) / 10_000;

/** A point on the shown frame as a fraction of it. */
export function pointIn(
  rect: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  },
  clientX: number,
  clientY: number,
): { readonly x: number; readonly y: number } {
  return {
    x: rect.width <= 0 ? 0 : clamp((clientX - rect.left) / rect.width),
    y: rect.height <= 0 ? 0 : clamp((clientY - rect.top) / rect.height),
  };
}

/** The box a drag from `a` to `b` draws, or undefined when it is too small to be one. */
export function boxOf(
  a: { readonly x: number; readonly y: number },
  b: { readonly x: number; readonly y: number },
): Box | undefined {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const w = Math.abs(a.x - b.x);
  const h = Math.abs(a.y - b.y);
  if (w < MIN_BOX || h < MIN_BOX) {
    return undefined;
  }
  return [round(x), round(y), round(Math.min(w, 1 - x)), round(Math.min(h, 1 - y))];
}

/** The masks change to send: only the assets whose boxes differ from the saved ones (an emptied asset sends []). */
export function maskChanges(saved: AssetMasks, edited: AssetMasks): AssetMasks {
  const ids = new Set([...Object.keys(saved), ...Object.keys(edited)]);
  return Object.fromEntries(
    [...ids]
      .filter((id) => JSON.stringify(saved[id] ?? []) !== JSON.stringify(edited[id] ?? []))
      .map((id) => [id, edited[id] ?? []]),
  );
}
