// Pure pixel analysis on small grayscale frames (ARCHITECTURE §8 stable frames): change between frames, a
// loading-skeleton score and a text-density grid. No I/O, so the media tests can feed synthetic frames.

export interface GrayFrame {
  readonly width: number;
  readonly height: number;
  /** One byte per pixel, row-major. */
  readonly data: Uint8Array;
}

/** Mean absolute luminance change between two frames of the same size, 0–1. */
export function frameDiff(a: GrayFrame, b: GrayFrame): number {
  const n = Math.min(a.data.length, b.data.length);
  if (n === 0) {
    return 0;
  }
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    sum += Math.abs((a.data[i] ?? 0) - (b.data[i] ?? 0));
  }
  return sum / n / 255;
}

/** Gradient magnitude per pixel (|dx| + |dy| with forward differences). */
function gradients(frame: GrayFrame): Uint16Array {
  const { width, height, data } = frame;
  const out = new Uint16Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      const here = data[i] ?? 0;
      const right = x + 1 < width ? (data[i + 1] ?? here) : here;
      const below = y + 1 < height ? (data[i + width] ?? here) : here;
      out[i] = Math.abs(right - here) + Math.abs(below - here);
    }
  }
  return out;
}

/** Strong edges: text strokes, icons and borders at the analysis size. */
const EDGE = 40;
/** Flat: no visible texture. */
const FLAT = 6;

/**
 * Text density per cell: share of strong-gradient pixels, row-major `cols × rows`. Dense UI (paragraphs, tables)
 * scores high, empty panels and page background score near 0.
 */
export function densityGrid(frame: GrayFrame, cols: number, rows: number): number[] {
  const grad = gradients(frame);
  const counts = new Array<number>(cols * rows).fill(0);
  const totals = new Array<number>(cols * rows).fill(0);
  for (let y = 0; y < frame.height; y += 1) {
    const row = Math.min(rows - 1, Math.floor((y * rows) / frame.height));
    for (let x = 0; x < frame.width; x += 1) {
      const cell = row * cols + Math.min(cols - 1, Math.floor((x * cols) / frame.width));
      totals[cell] = (totals[cell] ?? 0) + 1;
      if ((grad[y * frame.width + x] ?? 0) >= EDGE) {
        counts[cell] = (counts[cell] ?? 0) + 1;
      }
    }
  }
  return counts.map((count, cell) => round4(count / Math.max(1, totals[cell] ?? 1)));
}

const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

/** A filled input or button with a label is not a placeholder: any strong edges inside the box mean text. */
function hasText(
  grad: Uint16Array,
  width: number,
  left: number,
  top: number,
  boxWidth: number,
  boxHeight: number,
): boolean {
  let edges = 0;
  for (let y = top; y < top + boxHeight; y += 1) {
    for (let x = left; x < left + boxWidth; x += 1) {
      if ((grad[y * width + x] ?? 0) >= EDGE) {
        edges += 1;
      }
    }
  }
  return edges > boxWidth * boxHeight * 0.01;
}

/** Most common luminance (bins of 4): the page background. */
function backgroundLevel(frame: GrayFrame): number {
  const bins = new Array<number>(64).fill(0);
  for (const value of frame.data) {
    const bin = value >> 2;
    bins[bin] = (bins[bin] ?? 0) + 1;
  }
  let best = 0;
  for (let bin = 1; bin < bins.length; bin += 1) {
    if ((bins[bin] ?? 0) > (bins[best] ?? 0)) {
      best = bin;
    }
  }
  return best * 4 + 2;
}

/**
 * Loading-skeleton score, 0–1: the share of the frame covered by placeholder bars. A bar is a flat, uniformly
 * filled, wide-and-short region whose gray differs a little from the page background (light gray on white, or a
 * slightly lighter gray on a dark page) and holds no text. Text, icons and filled inputs break flatness, so real
 * content scores near 0; a skeleton list (rows of gray bars) scores well above STABLE_FRAME.maxSkeleton.
 */
export function skeletonScore(frame: GrayFrame): number {
  const { width, height, data } = frame;
  const grad = gradients(frame);
  const background = backgroundLevel(frame);
  const candidate = (i: number): boolean => {
    const value = data[i] ?? 0;
    const offset = Math.abs(value - background);
    return offset >= 5 && offset <= 48 && (grad[i] ?? 0) <= FLAT;
  };
  const seen = new Uint8Array(width * height);
  const stack: number[] = [];
  let barArea = 0;
  for (let start = 0; start < data.length; start += 1) {
    if (seen[start] === 1 || !candidate(start)) {
      continue;
    }
    // Flood fill over candidates of nearly the same gray, so a bar and the card around it stay separate.
    const level = data[start] ?? 0;
    let area = 0;
    let minX = width;
    let maxX = 0;
    let minY = height;
    let maxY = 0;
    seen[start] = 1;
    stack.push(start);
    while (stack.length > 0) {
      const i = stack.pop() ?? 0;
      area += 1;
      const x = i % width;
      const y = (i - x) / width;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      const neighbours = [
        x > 0 ? i - 1 : -1,
        x + 1 < width ? i + 1 : -1,
        y > 0 ? i - width : -1,
        y + 1 < height ? i + width : -1,
      ];
      for (const j of neighbours) {
        if (j >= 0 && seen[j] === 0 && candidate(j) && Math.abs((data[j] ?? 0) - level) <= 3) {
          seen[j] = 1;
          stack.push(j);
        }
      }
    }
    const boxWidth = maxX - minX + 1;
    const boxHeight = maxY - minY + 1;
    const boxArea = boxWidth * boxHeight;
    const empty = !hasText(grad, width, minX, minY, boxWidth, boxHeight);
    const bar =
      boxWidth >= width * 0.06 &&
      boxHeight >= 2 &&
      boxHeight <= height * 0.08 &&
      boxWidth >= boxHeight * 3 &&
      area >= boxArea * 0.75;
    // A placeholder card: a large flat block with no text in it (its bars, if any, are separate components).
    const block = boxArea >= width * height * 0.01 && area >= boxArea * 0.5;
    if (empty && (bar || block)) {
      barArea += area;
    }
  }
  return round4(Math.min(1, barArea / (width * height)));
}
