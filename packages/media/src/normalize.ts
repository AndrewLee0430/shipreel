import type { MediaTools } from './exec.js';
import { DEFAULT_TOOLS, runTool } from './exec.js';
import { probeMedia } from './probe.js';

// ARCHITECTURE §5 `ingest.upload`: every recording becomes 30 fps H.264 CFR, plus a 720p preview proxy.

export const NORMALIZED_FPS = 30;
export const PROXY_SHORT_SIDE = 720;

/** Rounds down to an even number (H.264 with yuv420p needs even dimensions). */
export function even(value: number): number {
  return Math.max(2, Math.floor(value / 2) * 2);
}

/** Proxy size: the short side becomes 720 px; smaller sources are never upscaled. */
export function proxySize(width: number, height: number): { width: number; height: number } {
  const shortSide = Math.min(width, height);
  const scale = shortSide > PROXY_SHORT_SIDE ? PROXY_SHORT_SIDE / shortSide : 1;
  return { width: even(width * scale), height: even(height * scale) };
}

function h264Args(output: string): string[] {
  return [
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-fps_mode',
    'cfr',
    '-r',
    String(NORMALIZED_FPS),
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-movflags',
    '+faststart',
    output,
  ];
}

/** Re-encodes an upload to 30 fps H.264 CFR MP4 (audio kept as AAC when present). */
export async function normalizeRecording(
  input: string,
  output: string,
  tools: MediaTools = DEFAULT_TOOLS,
): Promise<void> {
  const probe = await probeMedia(input, tools);
  const width = even(probe.width);
  const height = even(probe.height);
  await runTool(tools.ffmpeg, [
    '-y',
    '-v',
    'error',
    '-i',
    input,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    '-vf',
    `fps=${NORMALIZED_FPS},scale=${width}:${height},setsar=1`,
    ...h264Args(output),
  ]);
}

/**
 * Size of the copy videos render from: `maxWidth` wide with the source aspect, or undefined when the
 * recording is not wider than that (it is then used as is).
 */
export function renderCopySize(
  width: number,
  height: number,
  maxWidth: number,
): { width: number; height: number } | undefined {
  if (width <= maxWidth) {
    return undefined;
  }
  return { width: even(maxWidth), height: even((height * maxWidth) / width) };
}

/**
 * Downscaled, silent 30 fps CFR copy of a normalized recording for video renders, so Remotion decodes no
 * more pixels than the output can show. Stills keep the full-resolution recording.
 */
export async function makeRenderCopy(
  input: string,
  output: string,
  size: { width: number; height: number },
  tools: MediaTools = DEFAULT_TOOLS,
): Promise<void> {
  await runTool(tools.ffmpeg, [
    '-y',
    '-v',
    'error',
    '-i',
    input,
    '-map',
    '0:v:0',
    '-an',
    '-vf',
    `fps=${NORMALIZED_FPS},scale=${String(size.width)}:${String(size.height)}:flags=lanczos,setsar=1`,
    ...h264Args(output),
  ]);
}

/** 720p proxy for browser preview (ARCHITECTURE §2: preview uses the proxy, never the original). */
export async function makeProxy(
  input: string,
  output: string,
  tools: MediaTools = DEFAULT_TOOLS,
): Promise<{ width: number; height: number }> {
  const probe = await probeMedia(input, tools);
  const size = proxySize(probe.width, probe.height);
  await runTool(tools.ffmpeg, [
    '-y',
    '-v',
    'error',
    '-i',
    input,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    '-vf',
    `fps=${NORMALIZED_FPS},scale=${size.width}:${size.height}:flags=lanczos,setsar=1`,
    ...h264Args(output),
  ]);
  return size;
}
