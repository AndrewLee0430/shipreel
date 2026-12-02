import { describe, expect, it } from 'vitest';

import { BLEED_KEY_CLEAR, belowSource, bleedFramingIssues, ViewBoxSchema } from './framing.js';
import { SceneSchema } from './storyboard.js';

describe('full-bleed framing contract (B11)', () => {
  it('belowSource: how far a view reaches under the recording, ignoring rounding', () => {
    expect(belowSource([0.65, 0.5513, 0.35, 0.4487])).toBe(0);
    expect(belowSource([0.65, 0.5514, 0.35, 0.4487])).toBe(0);
    expect(belowSource([0.65, 0.686, 0.4487, 0.4487])).toBeCloseTo(0.1347, 4);
  });

  it('accepts a centred key region with room on every side', () => {
    expect(bleedFramingIssues([0.2, 0.2, 0.5, 0.5], [0.3, 0.3, 0.2, 0.15])).toEqual([]);
  });

  it('flags a key region under the caption band (the T44 toast against the bottom edge)', () => {
    // The old full-bleed view of the "Downloaded" toast: clamped to the recording, the toast in its bottom 27 %.
    const issues = bleedFramingIssues([0.65, 0.5513, 0.35, 0.4487], [0.76, 0.88, 0.22, 0.12]);
    expect(issues).toContain('the key region reaches the caption band');
  });

  it('lets a view reach below the recording only as far as the bar covers', () => {
    const toast: [number, number, number, number] = [0.76, 0.88, 0.22, 0.12];
    const h = 0.4487;
    const lifted: [number, number, number, number] = [0.5513, 1 - BLEED_KEY_CLEAR * h, h, h];
    expect(bleedFramingIssues(lifted, toast)).toEqual([]);
    const tooLow: [number, number, number, number] = [0.5513, 0.75, h, h];
    expect(bleedFramingIssues(tooLow, toast)).toContain(
      'the view reaches further below the recording than the bar covers',
    );
  });

  it('needs no room on a side where the view lies on the recording edge (the push-in keeps that edge)', () => {
    // The Export menu flush with the right edge, in a view flush right.
    expect(bleedFramingIssues([0.5513, 0.07, 0.4487, 0.4487], [0.8, 0.12, 0.2, 0.26])).toEqual([]);
    // The same menu 1 % from the right edge of a view that is not: too close for a 3 % push-in.
    expect(bleedFramingIssues([0.5, 0.07, 0.4487, 0.4487], [0.73, 0.12, 0.214, 0.26])).toContain(
      'the key region is too close to the right edge',
    );
  });

  it('ViewBoxSchema: a zoom view may reach below the recording by the bar only; only a full-bleed, bottom-caption showcase may use it', () => {
    expect(ViewBoxSchema.safeParse([0.55, 0.686, 0.4487, 0.4487]).success).toBe(true);
    expect(ViewBoxSchema.safeParse([0.55, 0.75, 0.4487, 0.4487]).success).toBe(false);
    expect(ViewBoxSchema.safeParse([0.6, 0.2, 0.45, 0.4]).success).toBe(false);
    const showcase = {
      id: 'showcase-1',
      kind: 'showcase',
      durationFrames: 105,
      source: { assetId: 'rec-1', startMs: 12_500, endMs: 14_100 },
      zoom: { keyframes: [{ atMs: 0, box: [0.55, 0.686, 0.4487, 0.4487] }] },
      captions: { en: 'The CSV file, downloaded' },
    };
    const bleed = {
      entrance: 'settle',
      text: 'blur-rise',
      transition: 'crossfade',
      framing: 'bleed',
      captionBand: 'bottom',
    } as const;
    expect(SceneSchema.safeParse({ ...showcase, shot: bleed }).success).toBe(true);
    expect(SceneSchema.safeParse(showcase).success).toBe(false);
    expect(
      SceneSchema.safeParse({ ...showcase, shot: { ...bleed, captionBand: 'top' } }).success,
    ).toBe(false);
  });

  it('keeps room on the left for the parallax drift', () => {
    const view: [number, number, number, number] = [0.2, 0.2, 0.5, 0.5];
    const key: [number, number, number, number] = [0.217, 0.3, 0.2, 0.15];
    expect(bleedFramingIssues(view, key, 'glide')).toEqual([]);
    expect(bleedFramingIssues(view, key, 'parallax')).toContain(
      'the key region is too close to the left edge',
    );
  });
});
