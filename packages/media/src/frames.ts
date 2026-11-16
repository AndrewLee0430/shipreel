import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import type { Frame } from '@shipreel/schema';
import sharp from 'sharp';

import type { MediaTools } from './exec.js';
import { DEFAULT_TOOLS, runTool, seconds } from './exec.js';
import { even } from './normalize.js';
import { probeMedia } from './probe.js';

// ARCHITECTURE §5 `ingest.upload`: frames at scene changes plus every 2 s, at most 40, 768 px wide.

export interface FrameOptions {
  readonly assetId: string;
  readonly maxFrames?: number;
  readonly intervalMs?: number;
  readonly width?: number;
  /** ffmpeg scene score threshold (0–1). */
  readonly sceneThreshold?: number;
}

export const FRAME_DEFAULTS = {
  maxFrames: 40,
  intervalMs: 2000,
  width: 768,
  sceneThreshold: 0.3,
} as const;

/** Two picks closer than this are treated as the same moment. */
const MIN_GAP_MS = 500;

export interface FramePick {
  readonly atMs: number;
  readonly reason: 'scene_change' | 'interval';
}

/**
 * Chooses frame timestamps. Scene changes come first; interval samples fill the gaps. When there are
 * more than `maxFrames` candidates, all scene changes are kept (up to the cap) and the remaining slots
 * go to evenly spaced interval samples. Pure and deterministic.
 */
export function pickFrameTimes(
  durationMs: number,
  sceneChangesMs: readonly number[],
  options: { maxFrames?: number; intervalMs?: number } = {},
): FramePick[] {
  const maxFrames = options.maxFrames ?? FRAME_DEFAULTS.maxFrames;
  const intervalMs = options.intervalMs ?? FRAME_DEFAULTS.intervalMs;
  const lastMs = Math.max(0, durationMs - 50);

  const scenes: FramePick[] = [];
  for (const atMs of [...sceneChangesMs].sort((a, b) => a - b)) {
    const clamped = Math.min(Math.max(0, Math.round(atMs)), lastMs);
    if (scenes.every((pick) => Math.abs(pick.atMs - clamped) >= MIN_GAP_MS)) {
      scenes.push({ atMs: clamped, reason: 'scene_change' });
    }
  }
  const keptScenes = scenes.slice(0, maxFrames);

  const intervals: FramePick[] = [];
  for (let atMs = 0; atMs <= lastMs; atMs += intervalMs) {
    if (keptScenes.every((pick) => Math.abs(pick.atMs - atMs) >= MIN_GAP_MS)) {
      intervals.push({ atMs, reason: 'interval' });
    }
  }
  const slots = maxFrames - keptScenes.length;
  let keptIntervals = intervals;
  if (intervals.length > slots) {
    keptIntervals = [];
    for (let i = 0; i < slots; i += 1) {
      const index = slots === 1 ? 0 : Math.round((i * (intervals.length - 1)) / (slots - 1));
      const pick = intervals[index];
      if (pick !== undefined && !keptIntervals.includes(pick)) {
        keptIntervals.push(pick);
      }
    }
  }
  return [...keptScenes, ...keptIntervals].sort((a, b) => a.atMs - b.atMs);
}

/** Detects scene changes with ffmpeg's scene score. Returns timestamps in ms. */
export async function detectSceneChanges(
  input: string,
  threshold: number = FRAME_DEFAULTS.sceneThreshold,
  tools: MediaTools = DEFAULT_TOOLS,
): Promise<number[]> {
  const { stderr } = await runTool(tools.ffmpeg, [
    '-hide_banner',
    '-i',
    input,
    '-an',
    '-vf',
    `scale=320:-2,select='gt(scene,${String(threshold)})',showinfo`,
    '-f',
    'null',
    '-',
  ]);
  const times: number[] = [];
  for (const match of stderr.matchAll(/pts_time:\s*([\d.]+)/g)) {
    const value = Number(match[1]);
    if (Number.isFinite(value)) {
      times.push(Math.round(value * 1000));
    }
  }
  return times;
}

/** Extracts frames from a recording into `outDir` as JPEG files. */
export async function extractFrames(
  input: string,
  outDir: string,
  options: FrameOptions,
  tools: MediaTools = DEFAULT_TOOLS,
): Promise<Frame[]> {
  const probe = await probeMedia(input, tools);
  const width = even(Math.min(options.width ?? FRAME_DEFAULTS.width, probe.width));
  const height = even((probe.height * width) / probe.width);
  const scenes = await detectSceneChanges(
    input,
    options.sceneThreshold ?? FRAME_DEFAULTS.sceneThreshold,
    tools,
  );
  const picks = pickFrameTimes(probe.durationMs, scenes, {
    ...(options.maxFrames === undefined ? {} : { maxFrames: options.maxFrames }),
    ...(options.intervalMs === undefined ? {} : { intervalMs: options.intervalMs }),
  });
  await mkdir(outDir, { recursive: true });

  const frames: Frame[] = [];
  for (const pick of picks) {
    const path = join(outDir, `${options.assetId}-${String(pick.atMs).padStart(6, '0')}.jpg`);
    await runTool(tools.ffmpeg, [
      '-y',
      '-v',
      'error',
      '-ss',
      seconds(pick.atMs),
      '-i',
      input,
      '-frames:v',
      '1',
      '-vf',
      `scale=${width}:${height}:flags=lanczos`,
      '-q:v',
      '3',
      path,
    ]);
    frames.push({
      assetId: options.assetId,
      atMs: pick.atMs,
      path,
      width,
      height,
      reason: pick.reason,
    });
  }
  return frames;
}

/** A screenshot becomes a single frame, resized to at most 768 px wide. */
export async function frameFromScreenshot(
  input: string,
  outDir: string,
  assetId: string,
  maxWidth: number = FRAME_DEFAULTS.width,
): Promise<Frame> {
  await mkdir(outDir, { recursive: true });
  const path = join(outDir, `${assetId}-screenshot.jpg`);
  const info = await sharp(input)
    .resize({ width: maxWidth, withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toFile(path);
  return { assetId, atMs: 0, path, width: info.width, height: info.height, reason: 'screenshot' };
}
