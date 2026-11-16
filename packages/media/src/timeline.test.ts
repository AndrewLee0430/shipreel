import { join } from 'node:path';

import { densityIn, settledFrameAt, STABLE_FRAME } from '@shipreel/schema';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import type { GrayFrame } from './analysis.js';
import { densityGrid, frameDiff, skeletonScore } from './analysis.js';
import { DEFAULT_TOOLS, runTool } from './exec.js';
import { tempDir } from './test-helpers.js';
import { analyzeFootage, analyzeScreenshot, ANALYSIS_WIDTH } from './timeline.js';

// Synthetic pages drawn as SVG: a loading skeleton (gray cards with gray bars) and the loaded page (the same cards
// with text). Text is drawn as dark strokes so the test does not depend on installed fonts.

const W = 1440;
const H = 828;

function card(x: number, y: number, content: string): string {
  return `<rect x="${String(x)}" y="${String(y)}" width="420" height="200" rx="16" fill="#ececec"/>${content}`;
}

function bars(x: number, y: number): string {
  return [0, 1, 2, 3]
    .map(
      (i) =>
        `<rect x="${String(x + 24)}" y="${String(y + 30 + i * 40)}" width="${String(i % 2 === 0 ? 360 : 260)}" height="18" rx="9" fill="#d9d9d9"/>`,
    )
    .join('');
}

function text(x: number, y: number, count = 4): string {
  // Lines of "glyphs": short dark strokes with gaps, like a paragraph at reading size.
  const lines: string[] = [];
  for (let line = 0; line < count; line += 1) {
    for (let word = 0; word < 9; word += 1) {
      for (let glyph = 0; glyph < 4; glyph += 1) {
        const gx = x + 24 + word * 40 + glyph * 8;
        const gy = y + 30 + line * 40;
        lines.push(
          `<rect x="${String(gx)}" y="${String(gy)}" width="3" height="16" fill="#222222"/>`,
        );
      }
    }
  }
  return lines.join('');
}

function page(loading: boolean): string {
  const cards = [
    [60, 120],
    [520, 120],
    [980, 120],
    [60, 380],
    [520, 380],
    [980, 380],
  ] as const;
  const body = cards.map(([x, y]) => card(x, y, loading ? bars(x, y) : text(x, y))).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${String(W)}" height="${String(H)}"><rect width="100%" height="100%" fill="#f9f9f9"/><rect x="60" y="40" width="1320" height="48" rx="10" fill="#ececec"/>${text(60, 30, 1)}${body}</svg>`;
}

async function gray(svg: string): Promise<GrayFrame> {
  const { data, info } = await sharp(Buffer.from(svg))
    .resize({ width: ANALYSIS_WIDTH })
    .removeAlpha()
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data: new Uint8Array(data) };
}

describe('frame analysis', () => {
  it('scores a loading skeleton above the threshold and the loaded page below it', async () => {
    const loading = skeletonScore(await gray(page(true)));
    const loaded = skeletonScore(await gray(page(false)));
    expect(loading).toBeGreaterThanOrEqual(STABLE_FRAME.maxSkeleton);
    expect(loaded).toBeLessThan(STABLE_FRAME.maxSkeleton);
  });

  it('does not count a filled input box with a label as a placeholder', async () => {
    const input = `<svg xmlns="http://www.w3.org/2000/svg" width="${String(W)}" height="${String(H)}"><rect width="100%" height="100%" fill="#f9f9f9"/><rect x="60" y="380" width="1320" height="60" rx="10" fill="#ececec"/>${text(60, 392, 1)}</svg>`;
    expect(skeletonScore(await gray(input))).toBeLessThan(STABLE_FRAME.maxSkeleton);
  });

  it('measures change between frames and text density per cell', async () => {
    const a = await gray(page(false));
    const b = await gray(page(true));
    expect(frameDiff(a, a)).toBe(0);
    expect(frameDiff(a, b)).toBeGreaterThan(STABLE_FRAME.maxDiff);
    const grid = densityGrid(a, 12, 8);
    expect(grid).toHaveLength(96);
    // The text cards sit in rows 1–5; the bottom row is empty page.
    expect(Math.max(...grid.slice(24, 48))).toBeGreaterThan(0.05);
    expect(Math.max(...grid.slice(84, 96))).toBe(0);
  });
});

describe('analyzeFootage', () => {
  it('finds the first settled frame after motion, at 10 fps', async () => {
    const dir = await tempDir('timeline');
    const path = join(dir, 'moving-then-still.mp4');
    // 1 s of moving test pattern, then 2 s of a still gray frame.
    await runTool(DEFAULT_TOOLS.ffmpeg, [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x360:rate=30:duration=1',
      '-f',
      'lavfi',
      '-i',
      'color=c=0x808080:s=640x360:d=2:r=30',
      '-filter_complex',
      '[0:v][1:v]concat=n=2:v=1:a=0[v]',
      '-map',
      '[v]',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      path,
    ]);
    const timeline = await analyzeFootage(path, 'rec-1');
    expect(timeline.stepMs).toBe(100);
    expect(timeline.diffs.length).toBeGreaterThanOrEqual(29);
    expect(timeline.density.grids.length).toBe(Math.ceil(timeline.diffs.length / 5));
    const pick = settledFrameAt(timeline, 0);
    expect(pick.settled).toBe(true);
    expect(pick.atMs).toBeGreaterThanOrEqual(1000);
    expect(pick.atMs).toBeLessThanOrEqual(1200);
    // Inside the moving second there is no settled frame, so the nominal frame is kept.
    expect(settledFrameAt(timeline, 300, 800)).toEqual({ atMs: 300, settled: false });
  });

  it('analyzes a screenshot as one sample', async () => {
    const dir = await tempDir('timeline-shot');
    const path = join(dir, 'page.png');
    await sharp(Buffer.from(page(false)))
      .png()
      .toFile(path);
    const timeline = await analyzeScreenshot(path, 'shot-1');
    expect(timeline.diffs).toEqual([0]);
    expect(timeline.skeleton[0]).toBeLessThan(STABLE_FRAME.maxSkeleton);
    expect(densityIn(timeline, 0, [0, 0.1, 1, 0.5])).toBeGreaterThan(
      densityIn(timeline, 0, [0, 0.92, 1, 0.08]),
    );
  });
});
