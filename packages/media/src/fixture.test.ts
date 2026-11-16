import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, it } from 'vitest';

import { evidenceWindow, GIF_MAX_BYTES, makeGif, makeSilentMp4 } from './clip.js';
import { extractFrames } from './frames.js';
import { makeProxy, normalizeRecording } from './normalize.js';
import { validateUpload } from './probe.js';
import { frameToPng, pixelAt, streamInfo, tempDir } from './test-helpers.js';

// S1 exit check on the committed demo recording (fixtures/media): upload → normalized + proxy → frames → GIF.

const FIXTURE = fileURLToPath(
  new URL('../../../fixtures/media/acme-export-demo.webm', import.meta.url),
);
const MASKS_FILE = fileURLToPath(
  new URL('../../../fixtures/media/acme-export-demo.masks.json', import.meta.url),
);

let dir: string;
let normalized: string;
let mask: [number, number, number, number];

beforeAll(async () => {
  dir = await tempDir('fixture');
  const parsed = JSON.parse(await readFile(MASKS_FILE, 'utf8')) as {
    masks: [number, number, number, number][];
  };
  const first = parsed.masks[0];
  if (first === undefined) {
    throw new Error('fixture mask missing');
  }
  mask = first;
  normalized = join(dir, 'normalized.mp4');
  await normalizeRecording(FIXTURE, normalized);
});

describe('ingest.upload on the demo recording', () => {
  it('validates the upload', async () => {
    const probe = await validateUpload(FIXTURE);
    expect(probe).toMatchObject({ kind: 'recording', format: 'webm', width: 1280, height: 720 });
    expect(probe.durationMs).toBeLessThanOrEqual(90_000);
  });

  it('normalizes to 30 fps H.264 and makes a proxy', async () => {
    expect(await streamInfo(normalized)).toMatchObject({
      codec: 'h264',
      frameRate: '30/1',
      width: 1280,
    });
    const proxy = join(dir, 'proxy.mp4');
    expect(await makeProxy(normalized, proxy)).toEqual({ width: 1280, height: 720 });
  });

  it('extracts at most 40 frames, 768 px wide, including scene changes', async () => {
    const frames = await extractFrames(normalized, join(dir, 'frames'), { assetId: 'demo' });
    expect(frames.length).toBeGreaterThanOrEqual(8);
    expect(frames.length).toBeLessThanOrEqual(40);
    expect(frames.every((frame) => frame.width === 768)).toBe(true);
    expect(frames.some((frame) => frame.reason === 'scene_change')).toBe(true);
  });

  it('cuts a masked GIF under 1 MB and a silent MP4 from the evidence window', async () => {
    const window = evidenceWindow(9000, 15_500);
    const clip = {
      input: normalized,
      ...window,
      masks: [mask],
      cropBox: [0.3, 0.2, 0.5, 0.5] as [number, number, number, number],
    };
    const gif = await makeGif(clip, join(dir, 'demo.gif'));
    expect(gif.bytes).toBeLessThan(GIF_MAX_BYTES);
    const mp4 = await makeSilentMp4(clip, join(dir, 'demo.mp4'));
    expect((await streamInfo(mp4.path)).hasAudio).toBe(false);

    // The signed-in email is covered by an opaque black box in the MP4 (uncropped).
    const frame = await frameToPng(mp4.path, 10, join(dir, 'mp4-frame.png'));
    const [x, y, w, h] = mask;
    const [r, g, b] = await pixelAt(frame, x + w / 2, y + h / 2);
    expect(r + g + b).toBeLessThan(40);
  });
});
