import { mkdir, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { Box } from '@shipreel/schema';

import type { MediaTools } from './exec.js';
import { DEFAULT_TOOLS, MediaError, runTool, seconds } from './exec.js';
import { even } from './normalize.js';
import { probeMedia } from './probe.js';

// ARCHITECTURE §8 + PRD F-7: GIF and silent MP4 from the evidence clip, made with ffmpeg (not Remotion).
// 3–5 s at source aspect, no captions, no audio, masks as opaque blocks, last 0.3 s fades back to frame 1,
// GIF < 1 MB via the ladder 12 fps / 800 px → 10 fps / 600 px → crop to the evidence box.

export const GIF_MAX_BYTES = 1_000_000;
export const CLIP_MIN_MS = 3000;
export const CLIP_MAX_MS = 5000;
const LOOP_FADE_SECONDS = 0.3;
const MP4_MAX_WIDTH = 1280;

export interface GifAttempt {
  readonly fps: number;
  readonly width: number;
  readonly crop: boolean;
}

/** The size ladder. The last rung is a conservative extra step after the documented ladder. */
export const GIF_LADDER: readonly GifAttempt[] = [
  { fps: 12, width: 800, crop: false },
  { fps: 10, width: 600, crop: false },
  { fps: 10, width: 600, crop: true },
  { fps: 8, width: 480, crop: true },
];

export interface EvidenceClipInput {
  /** Normalized recording (30 fps H.264). */
  readonly input: string;
  readonly startMs: number;
  readonly endMs: number;
  /** Opaque mask boxes, normalized to the source frame. */
  readonly masks?: readonly Box[];
  /** Evidence box used when the GIF must be cropped to stay under 1 MB. */
  readonly cropBox?: Box;
  /** Transparent PNG overlaid bottom-right (free-plan watermark). */
  readonly watermarkPng?: string;
}

export interface ClipResult {
  readonly path: string;
  readonly bytes: number;
  readonly width: number;
  readonly fps: number;
  readonly durationMs: number;
  readonly cropped: boolean;
}

/** Picks a 4 s window that starts 1 s before the proof moment, kept inside the recording. */
export function evidenceWindow(
  atMs: number,
  durationMs: number,
  targetMs = 4000,
): { startMs: number; endMs: number } {
  const length = Math.min(targetMs, durationMs);
  const startMs = Math.min(Math.max(0, atMs - 1000), Math.max(0, durationMs - length));
  return { startMs, endMs: startMs + length };
}

function maskFilters(masks: readonly Box[] | undefined): string[] {
  return (masks ?? []).map(
    ([x, y, w, h]) =>
      `drawbox=x=iw*${String(x)}:y=ih*${String(y)}:w=iw*${String(w)}:h=ih*${String(h)}:color=black:t=fill`,
  );
}

function cropFilter(box: Box): string {
  const [x, y, w, h] = box;
  return `crop=iw*${String(w)}:ih*${String(h)}:iw*${String(x)}:ih*${String(y)}`;
}

/**
 * Builds the shared clip graph: trim → masks → optional crop → fps/scale → loop fade (→ watermark).
 * Masks are drawn before cropping and scaling, so they always cover the same source pixels.
 */
function clipGraph(
  clip: EvidenceClipInput,
  options: { fps: number; width: number; crop: boolean },
): { graph: string; output: string } {
  const durationS = (clip.endMs - clip.startMs) / 1000;
  const fadeStart = Math.max(0, durationS - LOOP_FADE_SECONDS);
  const steps = [
    `trim=start=${seconds(clip.startMs)}:end=${seconds(clip.endMs)}`,
    'setpts=PTS-STARTPTS',
    ...maskFilters(clip.masks),
    ...(options.crop && clip.cropBox !== undefined ? [cropFilter(clip.cropBox)] : []),
    `fps=${String(options.fps)}`,
    `scale=${String(options.width)}:-2:flags=lanczos`,
    'setsar=1',
  ];
  const parts = [
    `[0:v]${steps.join(',')}[clip]`,
    '[clip]split=2[main][f0]',
    `[f0]trim=end_frame=1,loop=loop=-1:size=1:start=0,setpts=N/${String(options.fps)}/TB,trim=duration=${durationS.toFixed(3)},format=rgba,fade=t=in:st=${fadeStart.toFixed(3)}:d=${String(LOOP_FADE_SECONDS)}:alpha=1[first]`,
    '[main][first]overlay=shortest=1:format=auto[looped]',
  ];
  if (clip.watermarkPng === undefined) {
    return { graph: parts.join(';'), output: 'looped' };
  }
  const watermarkWidth = even(options.width * 0.22);
  parts.push(
    `[1:v]scale=${String(watermarkWidth)}:-2:flags=lanczos[wm]`,
    '[looped][wm]overlay=W-w-W*0.03:H-h-H*0.03[marked]',
  );
  return { graph: parts.join(';'), output: 'marked' };
}

function validateClip(clip: EvidenceClipInput, durationMs: number): void {
  const length = clip.endMs - clip.startMs;
  if (
    clip.startMs < 0 ||
    clip.endMs > durationMs + 50 ||
    length < CLIP_MIN_MS ||
    length > CLIP_MAX_MS
  ) {
    throw new MediaError(
      'invalid_clip',
      `Evidence clip must be 3–5 s inside the recording (got ${String(clip.startMs)}–${String(clip.endMs)} ms of ${String(durationMs)} ms).`,
    );
  }
}

function inputArgs(clip: EvidenceClipInput): string[] {
  return ['-i', clip.input, ...(clip.watermarkPng === undefined ? [] : ['-i', clip.watermarkPng])];
}

/** GIF under 1 MB, walking the size ladder. Throws MediaError('gif_too_large') if every rung fails. */
export async function makeGif(
  clip: EvidenceClipInput,
  output: string,
  tools: MediaTools = DEFAULT_TOOLS,
): Promise<ClipResult> {
  const probe = await probeMedia(clip.input, tools);
  validateClip(clip, probe.durationMs);
  await mkdir(dirname(output), { recursive: true });
  const ladder = GIF_LADDER.filter((rung) => !rung.crop || clip.cropBox !== undefined);
  let lastBytes = 0;
  for (const rung of ladder) {
    const width = even(Math.min(rung.width, probe.width));
    const { graph, output: label } = clipGraph(clip, { ...rung, width });
    await runTool(tools.ffmpeg, [
      '-y',
      '-v',
      'error',
      ...inputArgs(clip),
      '-filter_complex',
      `${graph};[${label}]split[p1][p2];[p1]palettegen=stats_mode=diff[pal];[p2][pal]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`,
      '-an',
      '-loop',
      '0',
      output,
    ]);
    lastBytes = (await stat(output)).size;
    if (lastBytes < GIF_MAX_BYTES) {
      return {
        path: output,
        bytes: lastBytes,
        width,
        fps: rung.fps,
        durationMs: clip.endMs - clip.startMs,
        cropped: rung.crop,
      };
    }
  }
  await rm(output, { force: true });
  throw new MediaError(
    'gif_too_large',
    `GIF stayed at ${String(lastBytes)} bytes after every size step; choose a calmer 3–5 s clip.`,
  );
}

/** Silent MP4 of the same clip (same window, masks, loop fade and watermark), uncropped, 30 fps. */
export async function makeSilentMp4(
  clip: EvidenceClipInput,
  output: string,
  tools: MediaTools = DEFAULT_TOOLS,
): Promise<ClipResult> {
  const probe = await probeMedia(clip.input, tools);
  validateClip(clip, probe.durationMs);
  await mkdir(dirname(output), { recursive: true });
  const width = even(Math.min(MP4_MAX_WIDTH, probe.width));
  const { graph, output: label } = clipGraph(clip, { fps: 30, width, crop: false });
  await runTool(tools.ffmpeg, [
    '-y',
    '-v',
    'error',
    ...inputArgs(clip),
    '-filter_complex',
    `${graph};[${label}]format=yuv420p[v]`,
    '-map',
    '[v]',
    '-an',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '22',
    '-movflags',
    '+faststart',
    output,
  ]);
  return {
    path: output,
    bytes: (await stat(output)).size,
    width,
    fps: 30,
    durationMs: clip.endMs - clip.startMs,
    cropped: false,
  };
}

/** One still frame (PNG or JPEG by extension), e.g. a video cover cut from the rendered video. */
export async function extractStill(
  input: string,
  atMs: number,
  output: string,
  options: { width?: number } = {},
  tools: MediaTools = DEFAULT_TOOLS,
): Promise<string> {
  await mkdir(dirname(output), { recursive: true });
  await runTool(tools.ffmpeg, [
    '-y',
    '-v',
    'error',
    '-ss',
    seconds(atMs),
    '-i',
    input,
    '-frames:v',
    '1',
    ...(options.width === undefined
      ? []
      : ['-vf', `scale=${String(options.width)}:-2:flags=lanczos`]),
    output,
  ]);
  return output;
}
