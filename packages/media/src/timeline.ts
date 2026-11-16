import type { FootageTimeline } from '@shipreel/schema';
import {
  DENSITY_COLS,
  DENSITY_ROWS,
  DENSITY_STEP_MS,
  FootageTimelineSchema,
  TIMELINE_STEP_MS,
} from '@shipreel/schema';
import sharp from 'sharp';

import type { GrayFrame } from './analysis.js';
import { densityGrid, frameDiff, skeletonScore } from './analysis.js';
import type { MediaTools } from './exec.js';
import { DEFAULT_TOOLS, runToolRaw } from './exec.js';
import { even } from './normalize.js';
import { probeMedia } from './probe.js';

// The footage timeline written by `ingest.upload` (ARCHITECTURE §5, §8): the recording decoded at 10 fps into
// 192 px grayscale frames, then per frame the change from the previous frame and a loading-skeleton score, and every
// 500 ms a text-density grid. Screenshots get a one-sample timeline.

/** Analysis width: enough to see placeholder bars and text texture, cheap to decode (a 90 s recording is 900 frames). */
export const ANALYSIS_WIDTH = 320;

const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

/** Builds a timeline from decoded frames (10 fps). Pure; `analyzeFootage` does the decoding. */
export function timelineFromFrames(
  assetId: string,
  durationMs: number,
  frames: readonly GrayFrame[],
): FootageTimeline {
  if (frames.length === 0) {
    throw new Error(`no frames decoded for ${assetId}`);
  }
  const diffs: number[] = [];
  const skeleton: number[] = [];
  const grids: number[][] = [];
  const perGrid = DENSITY_STEP_MS / TIMELINE_STEP_MS;
  frames.forEach((frame, index) => {
    const previous = frames[index - 1];
    diffs.push(previous === undefined ? 0 : round4(frameDiff(previous, frame)));
    skeleton.push(skeletonScore(frame));
    if (index % perGrid === 0) {
      grids.push(densityGrid(frame, DENSITY_COLS, DENSITY_ROWS));
    }
  });
  return FootageTimelineSchema.parse({
    assetId,
    durationMs,
    stepMs: TIMELINE_STEP_MS,
    diffs,
    skeleton,
    density: { stepMs: DENSITY_STEP_MS, cols: DENSITY_COLS, rows: DENSITY_ROWS, grids },
  });
}

/** Decodes a recording at 10 fps to 192 px grayscale and analyzes it. */
export async function analyzeFootage(
  path: string,
  assetId: string,
  tools: MediaTools = DEFAULT_TOOLS,
): Promise<FootageTimeline> {
  const probe = await probeMedia(path, tools);
  const width = ANALYSIS_WIDTH;
  const height = even((probe.height * width) / probe.width);
  const raw = await runToolRaw(tools.ffmpeg, [
    '-v',
    'error',
    '-i',
    path,
    '-an',
    '-vf',
    `fps=${String(1000 / TIMELINE_STEP_MS)},scale=${String(width)}:${String(height)}:flags=area,format=gray`,
    '-f',
    'rawvideo',
    '-pix_fmt',
    'gray',
    'pipe:1',
  ]);
  const size = width * height;
  const frames: GrayFrame[] = [];
  for (let offset = 0; offset + size <= raw.length; offset += size) {
    frames.push({ width, height, data: new Uint8Array(raw.subarray(offset, offset + size)) });
  }
  return timelineFromFrames(assetId, probe.durationMs, frames);
}

/** One-sample timeline for a screenshot (stills and caption placement use the same helpers). */
export async function analyzeScreenshot(path: string, assetId: string): Promise<FootageTimeline> {
  const { data, info } = await sharp(path)
    .resize({ width: ANALYSIS_WIDTH })
    .removeAlpha()
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return timelineFromFrames(assetId, 0, [
    { width: info.width, height: info.height, data: new Uint8Array(data) },
  ]);
}
