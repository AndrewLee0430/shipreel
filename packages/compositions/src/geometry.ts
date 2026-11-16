import type { Ratio, Resolution } from '@shipreel/schema';

// Output sizes (PRD F-7) and simple rectangle helpers. Compositions are laid out at 1080p; 720p output
// renders the same layout with Remotion's `scale` (2/3), so pixels differ only by resampling.

export const BASE_SIZE: Readonly<Record<Ratio, { width: number; height: number }>> = {
  '16:9': { width: 1920, height: 1080 },
  '9:16': { width: 1080, height: 1920 },
  '4:5': { width: 1080, height: 1350 },
};

export function renderScale(resolution: Resolution): number {
  return resolution === '720p' ? 2 / 3 : 1;
}

export function outputSize(
  ratio: Ratio,
  resolution: Resolution,
): { width: number; height: number } {
  const base = BASE_SIZE[ratio];
  const scale = renderScale(resolution);
  return { width: Math.round(base.width * scale), height: Math.round(base.height * scale) };
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export function rect(x: number, y: number, width: number, height: number): Rect {
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
}

export function contains(outer: Rect, inner: Rect): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

export function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** Largest rect with the given aspect ratio that fits inside `box`, centered. */
export function fitAspect(box: Rect, aspect: number): Rect {
  const width = Math.min(box.width, box.height * aspect);
  const height = width / aspect;
  return rect(box.x + (box.width - width) / 2, box.y + (box.height - height) / 2, width, height);
}
