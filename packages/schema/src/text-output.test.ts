import { describe, expect, it } from 'vitest';

import { canonicalJson } from './canonical.js';
import { AssetMasksSchema } from './storyboard.js';
import { OutputFlagSchema, textOutputKey, TextOutputSchema } from './text-output.js';

describe('textOutputKey', () => {
  it('names social outputs by platform and locale, others by kind and locale', () => {
    const x = TextOutputSchema.parse({
      kind: 'social',
      platform: 'x',
      locale: 'en',
      text: 'Ship it',
    });
    const changelog = TextOutputSchema.parse({
      kind: 'changelog',
      locale: 'zh-TW',
      markdown: '## 新功能',
    });
    expect(textOutputKey(x)).toBe('social:x:en');
    expect(textOutputKey(changelog)).toBe('changelog:zh-TW');
  });
});

describe('OutputFlagSchema', () => {
  it('accepts a guardrail finding and rejects an unknown reason', () => {
    const flag = {
      output: 'social:x:en',
      field: 'body',
      text: '3x faster',
      reason: 'unverified_number',
    };
    expect(OutputFlagSchema.safeParse(flag).success).toBe(true);
    expect(OutputFlagSchema.safeParse({ ...flag, reason: 'too_spicy' }).success).toBe(false);
    expect(OutputFlagSchema.safeParse({ ...flag, output: '' }).success).toBe(false);
  });
});

describe('AssetMasksSchema', () => {
  it('accepts normalized boxes per asset and rejects boxes outside the frame', () => {
    expect(AssetMasksSchema.safeParse({ rec_1: [[0.8, 0.02, 0.15, 0.05]] }).success).toBe(true);
    expect(AssetMasksSchema.safeParse({ rec_1: [[0.9, 0.02, 0.5, 0.05]] }).success).toBe(false);
  });
});

describe('canonicalJson', () => {
  it('sorts keys at every level and keeps array order', () => {
    expect(canonicalJson({ b: [2, 1], a: { d: 1, c: 2 } })).toBe('{"a":{"c":2,"d":1},"b":[2,1]}');
  });
});
