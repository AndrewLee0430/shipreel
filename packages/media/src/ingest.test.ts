import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';

import { MediaError } from './exec.js';
import { ingestUploads } from './ingest.js';
import { probeMedia } from './probe.js';
import { makeRecording, tempDir } from './test-helpers.js';

let dir: string;
let recording: string;
let screenshot: string;

beforeAll(async () => {
  dir = await tempDir('ingest');
  recording = await makeRecording(join(dir, 'raw.webm'), {
    width: 1280,
    height: 720,
    fps: 25,
    seconds: 5,
    codec: 'libvpx',
    audio: false,
  });
  screenshot = join(dir, 'Shot.PNG');
  await sharp({ create: { width: 1440, height: 900, channels: 3, background: '#4f46e5' } })
    .png()
    .toFile(screenshot);
});

describe('ingestUploads (ingest.upload)', () => {
  it('normalizes recordings, copies screenshots, extracts frames, writes timelines and proposes brand colors', async () => {
    const work = join(dir, 'work');
    const result = await ingestUploads(
      [
        { id: 'rec-1', path: recording },
        { id: 'shot-1', path: screenshot },
      ],
      work,
    );
    const [rec, shot] = result.assets;
    expect(rec).toMatchObject({ id: 'rec-1', kind: 'recording', width: 1280, height: 720 });
    expect(rec?.path).toBe(join(work, 'assets', 'rec-1.mp4'));
    expect(rec?.durationMs).toBeGreaterThanOrEqual(4900);
    expect((await probeMedia(rec?.path ?? '')).fps).toBe(30);
    expect(shot).toMatchObject({
      id: 'shot-1',
      kind: 'screenshot',
      width: 1440,
      height: 900,
      durationMs: 0,
    });
    expect(shot?.path).toBe(join(work, 'assets', 'shot-1.png'));

    expect(
      result.frames.filter((frame) => frame.assetId === 'rec-1').length,
    ).toBeGreaterThanOrEqual(3);
    expect(result.frames.filter((frame) => frame.assetId === 'shot-1')).toHaveLength(1);
    expect((await readdir(join(work, 'frames'))).length).toBe(result.frames.length);
    expect(result.brand.origin).toBe('screenshot');
    expect(result.brand.colors.length).toBeGreaterThanOrEqual(1);
    expect(['light', 'dark']).toContain(result.brandAnalysis.theme);
    // A 10 fps timeline per asset: about 50 samples for the 5 s recording, one for the screenshot.
    expect(result.timelines['rec-1']?.diffs.length).toBeGreaterThanOrEqual(48);
    expect(result.timelines['shot-1']?.diffs).toEqual([0]);
  });

  it('rejects an unsupported file before writing anything', async () => {
    const work = join(dir, 'bad');
    await writeFile(join(dir, 'notes.txt'), 'release notes');
    await expect(
      ingestUploads([{ id: 'x', path: join(dir, 'notes.txt') }], work),
    ).rejects.toBeInstanceOf(MediaError);
    await expect(readdir(work)).rejects.toThrow();
  });
});
