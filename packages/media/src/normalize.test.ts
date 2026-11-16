import { join } from 'node:path';

import { beforeAll, describe, expect, it } from 'vitest';

import {
  makeProxy,
  makeRenderCopy,
  normalizeRecording,
  proxySize,
  renderCopySize,
} from './normalize.js';
import { makeRecording, streamInfo, tempDir } from './test-helpers.js';

let dir: string;

beforeAll(async () => {
  dir = await tempDir('normalize');
});

describe('proxySize', () => {
  it('sets the short side to 720 without upscaling', () => {
    expect(proxySize(1920, 1080)).toEqual({ width: 1280, height: 720 });
    expect(proxySize(1080, 1920)).toEqual({ width: 720, height: 1280 });
    expect(proxySize(2880, 1800)).toEqual({ width: 1152, height: 720 });
    expect(proxySize(640, 360)).toEqual({ width: 640, height: 360 });
    expect(proxySize(641, 361)).toEqual({ width: 640, height: 360 });
  });
});

describe('normalizeRecording', () => {
  it('re-encodes to 30 fps constant-rate H.264 with even dimensions', async () => {
    const source = await makeRecording(join(dir, 'odd.mp4'), {
      width: 641,
      height: 361,
      fps: 25,
      seconds: 2,
      codec: 'libx264rgb',
    });
    const output = join(dir, 'normalized.mp4');
    await normalizeRecording(source, output);
    const info = await streamInfo(output);
    expect(info).toMatchObject({
      codec: 'h264',
      width: 640,
      height: 360,
      frameRate: '30/1',
      pixFmt: 'yuv420p',
      hasAudio: true,
    });
    expect(info.frames).toBe(60);
  });
});

describe('makeProxy', () => {
  it('makes a 720p proxy of a 1080p recording', async () => {
    const source = await makeRecording(join(dir, 'hd.mp4'), {
      width: 1920,
      height: 1080,
      seconds: 1,
    });
    const output = join(dir, 'proxy.mp4');
    expect(await makeProxy(source, output)).toEqual({ width: 1280, height: 720 });
    expect(await streamInfo(output)).toMatchObject({
      codec: 'h264',
      width: 1280,
      height: 720,
      frameRate: '30/1',
    });
  });

  it('keeps portrait recordings portrait (short side 720)', async () => {
    const source = await makeRecording(join(dir, 'portrait.mp4'), {
      width: 1080,
      height: 1920,
      seconds: 1,
      audio: false,
    });
    const output = join(dir, 'portrait-proxy.mp4');
    expect(await makeProxy(source, output)).toEqual({ width: 720, height: 1280 });
  });
});

describe('renderCopySize', () => {
  it('scales a recording wider than the limit down to that width, keeping its aspect', () => {
    expect(renderCopySize(3840, 2160, 1920)).toEqual({ width: 1920, height: 1080 });
    expect(renderCopySize(2880, 1800, 1920)).toEqual({ width: 1920, height: 1200 });
    expect(renderCopySize(1440, 828, 1280)).toEqual({ width: 1280, height: 736 });
  });

  it('needs no copy when the recording is not wider than the limit', () => {
    expect(renderCopySize(1440, 828, 1920)).toBeUndefined();
    expect(renderCopySize(1920, 1080, 1920)).toBeUndefined();
  });
});

describe('makeRenderCopy', () => {
  it('writes a silent 30 fps CFR H.264 copy at the given size', async () => {
    const source = await makeRecording(join(dir, 'wide.mp4'), {
      width: 1920,
      height: 1080,
      fps: 25,
      seconds: 1,
    });
    const output = join(dir, 'render-copy.mp4');
    await makeRenderCopy(source, output, { width: 1280, height: 720 });
    expect(await streamInfo(output)).toMatchObject({
      codec: 'h264',
      width: 1280,
      height: 720,
      frameRate: '30/1',
      pixFmt: 'yuv420p',
      hasAudio: false,
      frames: 30,
    });
  });
});
