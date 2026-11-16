import { join } from 'node:path';

import { beforeAll, describe, expect, it } from 'vitest';

import { GIF_MAX_BYTES } from './clip.js';
import { contextCrop, deriveClips } from './derive.js';
import { MediaError } from './exec.js';
import { normalizeRecording } from './normalize.js';
import { frameToPng, makeRecording, pixelAt, streamInfo, tempDir } from './test-helpers.js';

let dir: string;
let recording: string;

beforeAll(async () => {
  dir = await tempDir('derive');
  const raw = await makeRecording(join(dir, 'raw.mp4'), { width: 1280, height: 720, seconds: 10 });
  recording = join(dir, 'rec.mp4');
  await normalizeRecording(raw, recording);
});

describe('contextCrop', () => {
  it('widens small boxes to half the frame and keeps them inside', () => {
    expect(contextCrop([0.6, 0.05, 0.2, 0.1])).toEqual([0.45, 0, 0.5, 0.5]);
    expect(contextCrop([0, 0, 1, 1])).toEqual([0, 0, 1, 1]);
  });
});

describe('deriveClips (media.derive)', () => {
  it('makes a masked GIF and silent MP4 around the proof moment', async () => {
    const result = await deriveClips({
      recording,
      durationMs: 10_000,
      proof: { atMs: 6000, box: [0.3, 0.3, 0.3, 0.3] },
      masks: [[0, 0, 0.3, 0.2]],
      gifPath: join(dir, 'out.gif'),
      mp4Path: join(dir, 'out.mp4'),
    });
    expect(result.window).toEqual({ startMs: 5000, endMs: 9000 });
    expect(result.gif?.bytes).toBeLessThan(GIF_MAX_BYTES);
    expect(result.mp4?.durationMs).toBe(4000);
    expect((await streamInfo(join(dir, 'out.mp4'))).hasAudio).toBe(false);
    const frame = await frameToPng(join(dir, 'out.mp4'), 0, join(dir, 'f0.png'));
    const [r, g, b] = await pixelAt(frame, 0.1, 0.1);
    expect(r + g + b).toBeLessThan(40);
  });

  it('makes only what is asked for', async () => {
    const result = await deriveClips({
      recording,
      durationMs: 10_000,
      proof: { atMs: 2000 },
      mp4Path: join(dir, 'only.mp4'),
    });
    expect(result.gif).toBeUndefined();
    expect(result.mp4?.path).toBe(join(dir, 'only.mp4'));
  });

  it('refuses recordings shorter than 3 s', async () => {
    await expect(
      deriveClips({
        recording,
        durationMs: 2000,
        proof: { atMs: 500 },
        gifPath: join(dir, 'x.gif'),
      }),
    ).rejects.toBeInstanceOf(MediaError);
  });
});
