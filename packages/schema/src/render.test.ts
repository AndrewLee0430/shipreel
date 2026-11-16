import { describe, expect, it } from 'vitest';

import { CompositionPropsSchema, RenderedFileSchema } from './render.js';

const storyboard = {
  kitId: 'kit_1',
  version: 1,
  templateId: 'feature-drop',
  templateVersion: '1.0.0',
  variant: 'close',
  brandKitId: 'brand_1',
  scenes: [
    { id: 'hook', kind: 'hook', durationFrames: 60, captions: { en: 'Hook' } },
    {
      id: 'show',
      kind: 'showcase',
      durationFrames: 90,
      source: { assetId: 'rec_1', startMs: 0, endMs: 3000 },
      captions: { en: 'Showcase' },
    },
  ],
};

const props = {
  storyboard,
  brandKit: {
    id: 'brand_1',
    colors: ['#4f46e5'],
    font: { family: 'Inter', source: 'google' },
    origin: 'url',
  },
  spec: { kind: 'video', ratio: '16:9', locale: 'en', resolution: '1080p', watermark: false },
  assets: {
    rec_1: {
      kind: 'recording',
      src: 'http://127.0.0.1:4000/rec.mp4',
      width: 1280,
      height: 720,
      durationMs: 8000,
    },
  },
};

describe('CompositionPropsSchema', () => {
  it('accepts storyboard + brand kit + spec + asset manifest', () => {
    expect(CompositionPropsSchema.safeParse(props).success).toBe(true);
  });

  it('rejects a footage scene whose asset is missing from the manifest', () => {
    const result = CompositionPropsSchema.safeParse({ ...props, assets: {} });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['storyboard', 'scenes', 1, 'source', 'assetId']);
  });

  it('accepts optional music', () => {
    expect(
      CompositionPropsSchema.safeParse({
        ...props,
        music: { src: 'http://127.0.0.1:4000/track.mp3' },
      }).success,
    ).toBe(true);
  });
});

describe('RenderedFileSchema', () => {
  it('accepts a rendered file and rejects negative bytes or an unknown kind', () => {
    const file = {
      kind: 'video',
      spec: { kind: 'video', ratio: '16:9', locale: 'en', resolution: '720p', watermark: true },
      path: 'out/video-16x9-en-abc.mp4',
      bytes: 1024,
      seconds: 12.5,
      reused: false,
      hash: 'abc123',
    };
    expect(RenderedFileSchema.safeParse(file).success).toBe(true);
    expect(RenderedFileSchema.safeParse({ ...file, bytes: -1 }).success).toBe(false);
    expect(RenderedFileSchema.safeParse({ ...file, kind: 'webm' }).success).toBe(false);
  });
});
