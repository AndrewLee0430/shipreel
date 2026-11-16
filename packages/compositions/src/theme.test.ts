import type { BrandKit } from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import { brandLight, legibleBackground, logoPlate, mix, themeFor } from './theme.js';

// Q3 A3 (closes I2): the logo plate. The founder's Plausible kit drew the logo with its header's white box on the
// dark hook; once cut out, the dark wordmark would vanish there instead, so the scene adds a deliberate plate.

const plausible: BrandKit = {
  id: 'brand-plausible',
  logoUrl: 'file:///logo.png',
  logoStyle: { tone: 'dark', plate: false, aspect: 4.1 },
  colors: ['#161e2e', '#5850ec', '#3182ce'],
  font: { family: 'Inter', source: 'fallback' },
  origin: 'url',
};
const theme = themeFor(plausible, undefined, 'feature-drop');

describe('logoPlate', () => {
  it('puts a dark logo on a light plate over a dark scene, and none over a light one', () => {
    expect(logoPlate(plausible, theme.brand, theme)).toBe(brandLight(plausible));
    expect(logoPlate(plausible, '#ffffff', theme)).toBeUndefined();
  });

  it('puts a light logo on the deep brand colour over a light scene', () => {
    const light = { ...plausible, logoStyle: { tone: 'light' as const, plate: false, aspect: 1 } };
    expect(logoPlate(light, '#ffffff', theme)).toBe(theme.deep);
    expect(logoPlate(light, theme.deep, theme)).toBeUndefined();
  });

  it('always plates a logo that kept its background, and leaves kits from before Q3 alone', () => {
    const kept = { ...plausible, logoStyle: { tone: 'dark' as const, plate: true, aspect: 1 } };
    expect(logoPlate(kept, '#ffffff', theme)).toBe(brandLight(plausible));
    const { logoStyle, ...legacy } = plausible;
    expect(logoStyle).toBeDefined();
    expect(logoPlate(legacy, theme.brand, theme)).toBeUndefined();
  });

  it("uses the brand's lightest colour when it is light, else a pale tint", () => {
    expect(brandLight({ ...plausible, colors: ['#1f2937', '#f5f3ff'] })).toBe('#f5f3ff');
    expect(brandLight(plausible)).toBe('#ebeafd');
  });
});

// P0-5.2 (founder 2026-10-28): when the capture keeps only one brand colour, slot 2 (the accent) is a tint of it,
// never the frames' accent: the frames can carry the same decorative colours the capture now drops.
describe('themeFor', () => {
  it('derives the accent from the only brand colour as a 35 % white tint', () => {
    const single = themeFor({ ...plausible, colors: ['#6a51ec'] }, undefined, 'feature-drop');
    expect(single.accent).toBe(legibleBackground(mix('#6a51ec', '#ffffff', 0.35)));
  });
});
