import { copyFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';

import { MediaError, runTool, DEFAULT_TOOLS } from './exec.js';
import { probeMedia, validateUpload, validateUploads } from './probe.js';
import { makeRecording, tempDir } from './test-helpers.js';

let dir: string;
let mp4: string;

beforeAll(async () => {
  dir = await tempDir('probe');
  mp4 = await makeRecording(join(dir, 'rec.mp4'), { seconds: 3, width: 640, height: 360 });
});

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof MediaError) {
      return error.code;
    }
    throw error;
  }
  return 'no error';
}

describe('probeMedia', () => {
  it('reads an H.264 recording', async () => {
    const probe = await probeMedia(mp4);
    expect(probe).toMatchObject({
      kind: 'recording',
      format: 'mp4',
      width: 640,
      height: 360,
      fps: 25,
      videoCodec: 'h264',
      hasAudio: true,
    });
    expect(probe.durationMs).toBeGreaterThan(2900);
    expect(probe.durationMs).toBeLessThan(3200);
  });

  it('reads a VP8 WebM recording', async () => {
    const webm = await makeRecording(join(dir, 'rec.webm'), {
      seconds: 1,
      width: 320,
      height: 180,
      codec: 'libvpx',
      audio: false,
    });
    expect(await probeMedia(webm)).toMatchObject({
      kind: 'recording',
      format: 'webm',
      videoCodec: 'vp8',
    });
  });

  it('reads png and jpg screenshots', async () => {
    const png = join(dir, 'shot.png');
    await sharp({ create: { width: 200, height: 100, channels: 3, background: '#4f46e5' } })
      .png()
      .toFile(png);
    const jpg = join(dir, 'shot.jpg');
    await sharp(png).jpeg().toFile(jpg);
    expect(await probeMedia(png)).toMatchObject({
      kind: 'screenshot',
      format: 'png',
      width: 200,
      height: 100,
    });
    expect(await probeMedia(jpg)).toMatchObject({ kind: 'screenshot', format: 'jpg' });
  });

  it('rejects unsupported file types with a clear message', async () => {
    const gif = join(dir, 'anim.gif');
    await writeFile(gif, 'GIF89a');
    await expect(probeMedia(gif)).rejects.toThrow(/Upload an mp4, mov or webm recording/);
  });

  it('rejects a file that is not media at all', async () => {
    const fake = join(dir, 'fake.mp4');
    await writeFile(fake, 'this is not a video');
    expect(await codeOf(probeMedia(fake))).toBe('unreadable');
  });

  it('rejects a png that is really a jpeg', async () => {
    const jpg = join(dir, 'real.jpg');
    await sharp({ create: { width: 10, height: 10, channels: 3, background: '#fff' } })
      .jpeg()
      .toFile(jpg);
    const misnamed = join(dir, 'misnamed.png');
    await copyFile(jpg, misnamed);
    expect(await codeOf(probeMedia(misnamed))).toBe('unsupported_format');
  });

  it('rejects unsupported video codecs', async () => {
    const mjpeg = join(dir, 'mjpeg.mov');
    await runTool(DEFAULT_TOOLS.ffmpeg, [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=160x90:rate=10:duration=1',
      '-c:v',
      'mjpeg',
      mjpeg,
    ]);
    const error = await probeMedia(mjpeg).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MediaError);
    expect((error as MediaError).code).toBe('unsupported_codec');
    expect((error as MediaError).message).toMatch(/Export the recording as H.264 MP4 or WebM/);
  });
});

describe('validateUpload and validateUploads (PRD F-2 limits)', () => {
  it('accepts a short recording', async () => {
    expect((await validateUpload(mp4)).kind).toBe('recording');
  });

  it('rejects recordings longer than 90 s', async () => {
    const long = await makeRecording(join(dir, 'long.mp4'), {
      seconds: 91,
      width: 64,
      height: 64,
      fps: 5,
      audio: false,
    });
    expect(await codeOf(validateUpload(long))).toBe('too_long');
  });

  it('rejects more than 10 screenshots', async () => {
    const paths: string[] = [];
    for (let i = 0; i < 11; i += 1) {
      const path = join(dir, `s${String(i)}.png`);
      await sharp({ create: { width: 8, height: 8, channels: 3, background: '#000' } })
        .png()
        .toFile(path);
      paths.push(path);
    }
    expect(await codeOf(validateUploads(paths.slice(0, 10)))).toBe('no error');
    expect(await codeOf(validateUploads(paths))).toBe('too_many_screenshots');
  });
});
