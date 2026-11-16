import { join } from 'node:path';

import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';

import { evidenceWindow, GIF_MAX_BYTES, makeGif, makeSilentMp4, extractStill } from './clip.js';
import { MediaError } from './exec.js';
import { normalizeRecording } from './normalize.js';
import { frameToPng, makeRecording, pixelAt, streamInfo, tempDir } from './test-helpers.js';

let dir: string;
let recording: string;

/** Mask over the top-left area; tested at its center. */
const MASK = [0.05, 0.05, 0.3, 0.2] as const;
const MASK_CENTER = { x: 0.2, y: 0.15 };

beforeAll(async () => {
  dir = await tempDir('clip');
  const raw = await makeRecording(join(dir, 'raw.mp4'), { width: 1280, height: 720, seconds: 8 });
  recording = join(dir, 'normalized.mp4');
  await normalizeRecording(raw, recording);
});

function isBlack([r, g, b]: [number, number, number]): boolean {
  return r < 24 && g < 24 && b < 24;
}

describe('evidenceWindow', () => {
  it('starts 1 s before the proof moment and stays inside the recording', () => {
    expect(evidenceWindow(5000, 20_000)).toEqual({ startMs: 4000, endMs: 8000 });
    expect(evidenceWindow(200, 20_000)).toEqual({ startMs: 0, endMs: 4000 });
    expect(evidenceWindow(19_500, 20_000)).toEqual({ startMs: 16_000, endMs: 20_000 });
    expect(evidenceWindow(1000, 3000)).toEqual({ startMs: 0, endMs: 3000 });
  });
});

describe('makeGif', () => {
  it('makes a GIF under 1 MB, at most 5 s, with a complete first frame and opaque masks', async () => {
    const output = join(dir, 'clip.gif');
    const result = await makeGif(
      {
        input: recording,
        startMs: 2000,
        endMs: 6000,
        masks: [[...MASK]],
        cropBox: [0.25, 0.25, 0.5, 0.5],
      },
      output,
    );
    expect(result.bytes).toBeLessThan(GIF_MAX_BYTES);
    expect(result.durationMs).toBeLessThanOrEqual(5000);

    const info = await streamInfo(output);
    expect(info.codec).toBe('gif');
    expect(info.duration ?? 99).toBeLessThanOrEqual(5.05);
    expect(info.width).toBe(result.width);

    // First frame is a complete picture: its decoded size is the full canvas and it is not blank.
    const first = await frameToPng(output, 0, join(dir, 'gif-first.png'));
    const meta = await sharp(first).metadata();
    expect(meta.width).toBe(result.width);
    const { channels } = await sharp(first).stats();
    expect(channels.some((channel) => channel.stdev > 10)).toBe(true);

    if (!result.cropped) {
      expect(isBlack(await pixelAt(first, MASK_CENTER.x, MASK_CENTER.y))).toBe(true);
    }
  });

  it('applies masks in every frame, including the last (fade) frame', async () => {
    const output = join(dir, 'masked.gif');
    const result = await makeGif(
      { input: recording, startMs: 1000, endMs: 4000, masks: [[0, 0, 0.5, 0.5]] },
      output,
    );
    expect(result.cropped).toBe(false);
    const { frames } = await streamInfo(output);
    expect(frames).toBeGreaterThan(1);
    const last = await frameToPng(output, (frames ?? 1) - 1, join(dir, 'masked-last.png'));
    expect(isBlack(await pixelAt(last, 0.25, 0.25))).toBe(true);
  });

  it('rejects clips shorter than 3 s or longer than 5 s', async () => {
    const short = makeGif({ input: recording, startMs: 0, endMs: 2000 }, join(dir, 'short.gif'));
    await expect(short).rejects.toBeInstanceOf(MediaError);
    const long = makeGif({ input: recording, startMs: 0, endMs: 6000 }, join(dir, 'long.gif'));
    await expect(long).rejects.toThrow(/3–5 s/);
  });

  it('overlays a watermark when given one', async () => {
    const watermark = join(dir, 'wm.png');
    await sharp({
      create: {
        width: 400,
        height: 100,
        channels: 4,
        background: { r: 255, g: 0, b: 0, alpha: 1 },
      },
    })
      .png()
      .toFile(watermark);
    const output = join(dir, 'wm.gif');
    const result = await makeGif(
      { input: recording, startMs: 0, endMs: 3000, masks: [[0, 0, 1, 1]], watermarkPng: watermark },
      output,
    );
    const first = await frameToPng(output, 0, join(dir, 'wm-first.png'));
    const [r, g, b] = await pixelAt(first, 0.88, 0.94);
    expect(r).toBeGreaterThan(180);
    expect(g).toBeLessThan(80);
    expect(b).toBeLessThan(80);
    expect(result.bytes).toBeLessThan(GIF_MAX_BYTES);
  });
});

describe('makeSilentMp4', () => {
  it('makes a silent 30 fps H.264 clip of the same window with masks', async () => {
    const output = join(dir, 'clip.mp4');
    const result = await makeSilentMp4(
      { input: recording, startMs: 2000, endMs: 6000, masks: [[...MASK]] },
      output,
    );
    const info = await streamInfo(output);
    expect(info).toMatchObject({ codec: 'h264', frameRate: '30/1', hasAudio: false, width: 1280 });
    expect(info.frames).toBe(120);
    expect(result.durationMs).toBe(4000);
    const first = await frameToPng(output, 0, join(dir, 'mp4-first.png'));
    expect(isBlack(await pixelAt(first, MASK_CENTER.x, MASK_CENTER.y))).toBe(true);
  });
});

describe('extractStill', () => {
  it('cuts one frame at a timestamp', async () => {
    const output = await extractStill(recording, 1500, join(dir, 'cover.png'), { width: 640 });
    const meta = await sharp(output).metadata();
    expect(meta).toMatchObject({ width: 640, height: 360 });
  });
});
