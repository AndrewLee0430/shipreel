import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import sharp from 'sharp';

import { DEFAULT_TOOLS, runTool } from './exec.js';

// Synthetic inputs made with ffmpeg's lavfi sources, so media tests need no binary fixtures.

export async function tempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), `shipreel-${prefix}-`));
}

export async function makeRecording(
  path: string,
  options: {
    width?: number;
    height?: number;
    fps?: number;
    seconds?: number;
    codec?: string;
    audio?: boolean;
  } = {},
): Promise<string> {
  const {
    width = 1280,
    height = 720,
    fps = 25,
    seconds = 6,
    codec = 'libx264',
    audio = true,
  } = options;
  const args = [
    '-y',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    `testsrc2=size=${String(width)}x${String(height)}:rate=${String(fps)}:duration=${String(seconds)}`,
  ];
  if (audio) {
    args.push('-f', 'lavfi', '-i', `sine=frequency=440:duration=${String(seconds)}`, '-c:a', 'aac');
  }
  args.push('-c:v', codec);
  if (codec === 'libx264') {
    args.push('-preset', 'ultrafast', '-pix_fmt', 'yuv420p');
  }
  if (codec === 'libvpx') {
    args.push('-deadline', 'realtime', '-b:v', '300k');
  }
  args.push(path);
  await runTool(DEFAULT_TOOLS.ffmpeg, args);
  return path;
}

/** Three 2 s segments (red, blue, test pattern): hard scene changes at 2 s and 4 s. */
export async function makeSceneRecording(path: string): Promise<string> {
  const size = '1280x720';
  await runTool(DEFAULT_TOOLS.ffmpeg, [
    '-y',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    `color=c=red:s=${size}:d=2:r=30`,
    '-f',
    'lavfi',
    '-i',
    `color=c=blue:s=${size}:d=2:r=30`,
    '-f',
    'lavfi',
    '-i',
    `testsrc2=size=${size}:rate=30:duration=2`,
    '-filter_complex',
    '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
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
  return path;
}

/** RGB of one pixel at normalized coordinates in an image file. */
export async function pixelAt(
  path: string,
  x: number,
  y: number,
): Promise<[number, number, number]> {
  const { data, info } = await sharp(path)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const px = Math.min(info.width - 1, Math.floor(x * info.width));
  const py = Math.min(info.height - 1, Math.floor(y * info.height));
  const i = (py * info.width + px) * info.channels;
  return [data[i] ?? -1, data[i + 1] ?? -1, data[i + 2] ?? -1];
}

/** Frame `index` of a video or GIF, saved as PNG. */
export async function frameToPng(input: string, index: number, output: string): Promise<string> {
  await runTool(DEFAULT_TOOLS.ffmpeg, [
    '-y',
    '-v',
    'error',
    '-i',
    input,
    '-vf',
    `select=eq(n\\,${String(index)})`,
    '-fps_mode',
    'passthrough',
    '-frames:v',
    '1',
    output,
  ]);
  return output;
}

export interface StreamInfo {
  codec: string | undefined;
  width: number | undefined;
  height: number | undefined;
  frameRate: string | undefined;
  frames: number | undefined;
  duration: number | undefined;
  hasAudio: boolean;
  pixFmt: string | undefined;
}

/** Video stream facts via ffprobe (counts frames, so use on short clips only). */
export async function streamInfo(path: string): Promise<StreamInfo> {
  const { stdout } = await runTool(DEFAULT_TOOLS.ffprobe, [
    '-v',
    'error',
    '-count_frames',
    '-show_entries',
    'stream=codec_type,codec_name,width,height,r_frame_rate,nb_read_frames,pix_fmt:format=duration',
    '-of',
    'json',
    path,
  ]);
  const json = JSON.parse(stdout) as {
    streams?: {
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      r_frame_rate?: string;
      nb_read_frames?: string;
      pix_fmt?: string;
    }[];
    format?: { duration?: string };
  };
  const streams = json.streams ?? [];
  const video = streams.find((s) => s.codec_type === 'video');
  return {
    codec: video?.codec_name,
    width: video?.width,
    height: video?.height,
    frameRate: video?.r_frame_rate,
    frames: video?.nb_read_frames === undefined ? undefined : Number(video.nb_read_frames),
    duration: json.format?.duration === undefined ? undefined : Number(json.format.duration),
    hasAudio: streams.some((s) => s.codec_type === 'audio'),
    pixFmt: video?.pix_fmt,
  };
}
