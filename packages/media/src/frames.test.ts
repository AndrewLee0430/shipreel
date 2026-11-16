import { stat } from 'node:fs/promises';
import { join } from 'node:path';

import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';

import { extractFrames, frameFromScreenshot, pickFrameTimes } from './frames.js';
import { makeSceneRecording, tempDir } from './test-helpers.js';

let dir: string;

beforeAll(async () => {
  dir = await tempDir('frames');
});

describe('pickFrameTimes', () => {
  it('samples every 2 s and merges scene changes', () => {
    const picks = pickFrameTimes(6000, [2000, 4100]);
    expect(picks).toEqual([
      { atMs: 0, reason: 'interval' },
      { atMs: 2000, reason: 'scene_change' },
      { atMs: 4100, reason: 'scene_change' },
    ]);
  });

  it('caps at 40 frames for a 90 s recording, keeping every scene change', () => {
    const scenes = Array.from({ length: 12 }, (_, i) => 1000 + i * 7000);
    const picks = pickFrameTimes(90_000, scenes);
    expect(picks).toHaveLength(40);
    for (const atMs of scenes) {
      expect(picks).toContainEqual({ atMs, reason: 'scene_change' });
    }
    const times = picks.map((pick) => pick.atMs);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(new Set(times).size).toBe(40);
  });

  it('caps scene changes too when there are more than the maximum', () => {
    const scenes = Array.from({ length: 50 }, (_, i) => i * 1000);
    const picks = pickFrameTimes(60_000, scenes, { maxFrames: 40 });
    expect(picks).toHaveLength(40);
    expect(picks.every((pick) => pick.reason === 'scene_change')).toBe(true);
  });

  it('keeps every timestamp inside the recording', () => {
    const picks = pickFrameTimes(5000, [9000]);
    expect(Math.max(...picks.map((pick) => pick.atMs))).toBeLessThan(5000);
  });
});

describe('extractFrames', () => {
  it('extracts scene-change and interval frames 768 px wide', async () => {
    const recording = await makeSceneRecording(join(dir, 'scenes.mp4'));
    const frames = await extractFrames(recording, join(dir, 'out'), { assetId: 'rec_1' });
    const scenes = frames
      .filter((frame) => frame.reason === 'scene_change')
      .map((frame) => frame.atMs);
    expect(scenes.some((atMs) => Math.abs(atMs - 2000) <= 100)).toBe(true);
    expect(scenes.some((atMs) => Math.abs(atMs - 4000) <= 100)).toBe(true);
    expect(frames.length).toBeLessThanOrEqual(40);
    for (const frame of frames) {
      expect(frame).toMatchObject({ assetId: 'rec_1', width: 768, height: 432 });
      const meta = await sharp(frame.path).metadata();
      expect(meta.width).toBe(768);
      expect((await stat(frame.path)).size).toBeGreaterThan(0);
    }
    // The frame at 2 s is from the blue segment.
    const blue = frames.find((frame) => Math.abs(frame.atMs - 2000) <= 100);
    const { dominant } = await sharp(blue?.path ?? '').stats();
    expect(dominant.b).toBeGreaterThan(200);
    expect(dominant.r).toBeLessThan(60);
  });

  it('respects maxFrames', async () => {
    const recording = join(dir, 'scenes.mp4');
    const frames = await extractFrames(recording, join(dir, 'capped'), {
      assetId: 'rec_1',
      maxFrames: 2,
    });
    expect(frames).toHaveLength(2);
  });
});

describe('frameFromScreenshot', () => {
  it('resizes a wide screenshot to 768 px', async () => {
    const shot = join(dir, 'wide.png');
    await sharp({ create: { width: 1440, height: 900, channels: 3, background: '#ffffff' } })
      .png()
      .toFile(shot);
    const frame = await frameFromScreenshot(shot, join(dir, 'shots'), 'shot_1');
    expect(frame).toMatchObject({
      assetId: 'shot_1',
      atMs: 0,
      width: 768,
      height: 480,
      reason: 'screenshot',
    });
  });
});
