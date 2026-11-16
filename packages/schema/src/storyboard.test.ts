import { describe, expect, it } from 'vitest';

import type { Scene, Storyboard } from './storyboard.js';
import { SceneSchema, StoryboardSchema } from './storyboard.js';

function footageScene(id: string): Scene {
  return {
    id,
    kind: 'showcase',
    durationFrames: 120,
    source: { assetId: 'rec_1', startMs: 2000, endMs: 6000 },
    zoom: {
      keyframes: [
        { atMs: 0, box: [0, 0, 1, 1] },
        { atMs: 1500, box: [0.2, 0.3, 0.4, 0.3] },
      ],
    },
    masks: [[0.7, 0.05, 0.2, 0.05]],
    captions: { en: 'Export in one click', 'zh-TW': '一鍵匯出' },
  };
}

function textScene(id: string, kind: Scene['kind'] = 'claim'): Scene {
  return { id, kind, durationFrames: 90, captions: { en: 'Exports, finally fast' } };
}

function validStoryboard(): Storyboard {
  return {
    kitId: 'kit_1',
    version: 1,
    templateId: 'feature-drop',
    templateVersion: '1.0.0',
    variant: 'close',
    brandKitId: 'brand_1',
    scenes: [textScene('s1', 'hook'), footageScene('s2'), textScene('s3'), textScene('s4', 'cta')],
    audio: { musicTrackId: 'track_1', sfx: true },
  };
}

describe('StoryboardSchema', () => {
  it('accepts a valid feature-drop storyboard', () => {
    expect(StoryboardSchema.safeParse(validStoryboard()).success).toBe(true);
  });

  it('accepts a kinetic-text storyboard whose scenes have no source', () => {
    const storyboard = {
      ...validStoryboard(),
      templateId: 'kinetic-text',
      scenes: [textScene('s1', 'hook'), textScene('s2'), textScene('s3', 'cta')],
    };
    expect(StoryboardSchema.safeParse(storyboard).success).toBe(true);
  });

  it('rejects a kinetic-text storyboard with a scene that has a source', () => {
    const storyboard = {
      ...validStoryboard(),
      templateId: 'kinetic-text',
      scenes: [textScene('s1', 'hook'), footageScene('s2')],
    };
    const result = StoryboardSchema.safeParse(storyboard);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path)).toContainEqual(['scenes', 1, 'source']);
  });

  it('rejects duplicate scene ids', () => {
    const storyboard = { ...validStoryboard(), scenes: [textScene('s1'), textScene('s1')] };
    const result = StoryboardSchema.safeParse(storyboard);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['scenes', 1, 'id']);
  });

  it('rejects an empty scene list, version 0 and an unknown template', () => {
    expect(StoryboardSchema.safeParse({ ...validStoryboard(), scenes: [] }).success).toBe(false);
    expect(StoryboardSchema.safeParse({ ...validStoryboard(), version: 0 }).success).toBe(false);
    expect(StoryboardSchema.safeParse({ ...validStoryboard(), templateId: 'promo' }).success).toBe(
      false,
    );
  });
});

describe('SceneSchema', () => {
  it('rejects a source that ends before it starts', () => {
    const scene = {
      ...footageScene('s1'),
      source: { assetId: 'rec_1', startMs: 5000, endMs: 4000 },
    };
    const result = SceneSchema.safeParse(scene);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['source', 'endMs']);
  });

  it('rejects zoom or masks without a source', () => {
    const scene = footageScene('s1');
    delete scene.source;
    const result = SceneSchema.safeParse(scene);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path)).toEqual([['zoom'], ['masks']]);
  });

  it('rejects zoom keyframes that are not in increasing time order', () => {
    const scene = footageScene('s1');
    scene.zoom = {
      keyframes: [
        { atMs: 1000, box: [0, 0, 1, 1] },
        { atMs: 1000, box: [0.1, 0.1, 0.5, 0.5] },
      ],
    };
    expect(SceneSchema.safeParse(scene).success).toBe(false);
  });

  it('rejects boxes outside the frame or with zero size', () => {
    const outside = { ...footageScene('s1'), masks: [[0.8, 0.1, 0.3, 0.1]] };
    const empty = { ...footageScene('s1'), masks: [[0.1, 0.1, 0, 0.1]] };
    const negative = { ...footageScene('s1'), masks: [[-0.1, 0.1, 0.2, 0.1]] };
    expect(SceneSchema.safeParse(outside).success).toBe(false);
    expect(SceneSchema.safeParse(empty).success).toBe(false);
    expect(SceneSchema.safeParse(negative).success).toBe(false);
  });

  it('rejects non-integer or zero durations and unknown caption locales', () => {
    expect(SceneSchema.safeParse({ ...textScene('s1'), durationFrames: 0 }).success).toBe(false);
    expect(SceneSchema.safeParse({ ...textScene('s1'), durationFrames: 1.5 }).success).toBe(false);
    expect(
      SceneSchema.safeParse({ ...textScene('s1'), captions: { ja: 'こんにちは' } }).success,
    ).toBe(false);
  });
});
