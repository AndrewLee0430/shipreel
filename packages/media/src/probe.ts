import { stat } from 'node:fs/promises';
import { extname } from 'node:path';

import type { AssetProbe } from '@shipreel/schema';
import { UPLOAD_LIMITS } from '@shipreel/schema';
import { z } from 'zod';

import type { MediaTools } from './exec.js';
import { DEFAULT_TOOLS, MediaError, runTool } from './exec.js';

// ARCHITECTURE §5 `ingest.upload`, §10 (ffprobe validation; unknown codecs are rejected), PRD F-2 limits.

/** Video codecs accepted from uploads. Anything else is rejected with a clear error. */
const RECORDING_CODECS = ['h264', 'hevc', 'vp8', 'vp9', 'av1', 'prores', 'mpeg4'] as const;

const FfprobeOutputSchema = z.object({
  streams: z
    .array(
      z.object({
        codec_type: z.string().optional(),
        codec_name: z.string().optional(),
        width: z.number().optional(),
        height: z.number().optional(),
        avg_frame_rate: z.string().optional(),
        r_frame_rate: z.string().optional(),
        duration: z.string().optional(),
      }),
    )
    .default([]),
  format: z
    .object({
      format_name: z.string().optional(),
      duration: z.string().optional(),
    })
    .optional(),
});

function parseRate(rate: string | undefined): number | undefined {
  if (rate === undefined) {
    return undefined;
  }
  const [num, den] = rate.split('/').map(Number);
  if (num === undefined || den === undefined || !Number.isFinite(num) || !den) {
    return undefined;
  }
  const value = num / den;
  return value > 0 ? Math.round(value * 1000) / 1000 : undefined;
}

function extensionOf(path: string): string {
  return extname(path).slice(1).toLowerCase();
}

/**
 * Reads a file with ffprobe and classifies it as a recording or a screenshot.
 * Throws MediaError('unreadable' | 'unsupported_format' | 'unsupported_codec').
 */
export async function probeMedia(
  path: string,
  tools: MediaTools = DEFAULT_TOOLS,
): Promise<AssetProbe> {
  const ext = extensionOf(path);
  const isRecording = (UPLOAD_LIMITS.recordingExtensions as readonly string[]).includes(ext);
  const isScreenshot = (UPLOAD_LIMITS.screenshotExtensions as readonly string[]).includes(ext);
  if (!isRecording && !isScreenshot) {
    throw new MediaError(
      'unsupported_format',
      `Unsupported file type ".${ext}". Upload an mp4, mov or webm recording, or png/jpg screenshots.`,
    );
  }

  let raw: string;
  try {
    raw = (
      await runTool(tools.ffprobe, [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        path,
      ])
    ).stdout;
  } catch (error) {
    throw new MediaError(
      'unreadable',
      `This file could not be read as media: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const parsed = FfprobeOutputSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) {
    throw new MediaError('unreadable', 'ffprobe returned output that could not be understood.');
  }
  const { streams, format } = parsed.data;
  const video = streams.find((s) => s.codec_type === 'video');
  if (video?.width === undefined || video.height === undefined) {
    throw new MediaError('unreadable', 'No picture found in this file.');
  }
  const { size } = await stat(path);
  const formatName = format?.format_name ?? ext;

  if (isScreenshot) {
    const codec = video.codec_name ?? '';
    const expected = ext === 'png' ? ['png'] : ['mjpeg', 'jpeg'];
    if (!expected.includes(codec)) {
      throw new MediaError(
        'unsupported_format',
        `The file ends in ".${ext}" but contains ${codec || 'unknown'} data. Upload a real png or jpg.`,
      );
    }
    return {
      kind: 'screenshot',
      format: ext === 'png' ? 'png' : 'jpg',
      width: video.width,
      height: video.height,
      durationMs: 0,
      hasAudio: false,
      sizeBytes: size,
    };
  }

  const codec = video.codec_name ?? 'unknown';
  if (!(RECORDING_CODECS as readonly string[]).includes(codec)) {
    throw new MediaError(
      'unsupported_codec',
      `Video codec "${codec}" is not supported. Export the recording as H.264 MP4 or WebM and try again.`,
    );
  }
  const durationSeconds = Number(format?.duration ?? video.duration ?? '0');
  const fps = parseRate(video.avg_frame_rate) ?? parseRate(video.r_frame_rate);
  return {
    kind: 'recording',
    format: formatName.includes('webm') || formatName.includes('matroska') ? 'webm' : ext,
    width: video.width,
    height: video.height,
    durationMs: Math.round((Number.isFinite(durationSeconds) ? durationSeconds : 0) * 1000),
    ...(fps === undefined ? {} : { fps }),
    videoCodec: codec,
    hasAudio: streams.some((s) => s.codec_type === 'audio'),
    sizeBytes: size,
  };
}

/** Probes an upload and enforces the PRD F-2 limits (recording ≤ 90 s and ≤ 500 MB). */
export async function validateUpload(
  path: string,
  tools: MediaTools = DEFAULT_TOOLS,
): Promise<AssetProbe> {
  const { size } = await stat(path);
  if (size > UPLOAD_LIMITS.recordingMaxBytes) {
    throw new MediaError('too_large', 'Recordings must be 500 MB or smaller.');
  }
  const probe = await probeMedia(path, tools);
  if (probe.kind === 'recording' && probe.durationMs > UPLOAD_LIMITS.recordingMaxMs) {
    throw new MediaError(
      'too_long',
      `The recording is ${(probe.durationMs / 1000).toFixed(1)} s; the limit is 90 s. Trim it and upload again.`,
    );
  }
  return probe;
}

/** Validates a set of uploads: at most 10 screenshots (PRD F-2). */
export async function validateUploads(
  paths: readonly string[],
  tools: MediaTools = DEFAULT_TOOLS,
): Promise<AssetProbe[]> {
  const probes: AssetProbe[] = [];
  for (const path of paths) {
    probes.push(await validateUpload(path, tools));
  }
  const screenshots = probes.filter((p) => p.kind === 'screenshot').length;
  if (screenshots > UPLOAD_LIMITS.screenshotsMax) {
    throw new MediaError(
      'too_many_screenshots',
      `${screenshots} screenshots were uploaded; the limit is ${UPLOAD_LIMITS.screenshotsMax}.`,
    );
  }
  return probes;
}
