import { StyleParamsSchema } from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import {
  chooseBrandFont,
  classifyFont,
  deriveStyleParams,
  googleFamiliesFromUrls,
  pickBrandColors,
} from './style.js';

describe('classifyFont', () => {
  it.each([
    ['"Inter", system-ui, sans-serif', 'sans'],
    ['Georgia, "Times New Roman", serif', 'serif'],
    ['"Noto Serif TC", serif', 'serif'],
    ['"Noto Sans TC", sans-serif', 'sans'],
    ['"JetBrains Mono", monospace', 'mono'],
    ['ui-monospace, Menlo', 'mono'],
    ['system-ui', 'sans'],
    ['serif', 'serif'],
  ] as const)('%s → %s', (value, expected) => {
    expect(classifyFont(value)).toBe(expected);
  });
});

describe('chooseBrandFont', () => {
  it('keeps a Google Fonts family', () => {
    expect(chooseBrandFont('"Inter", system-ui, sans-serif', [])).toEqual({
      family: 'Inter',
      source: 'google',
    });
    expect(chooseBrandFont('"Sora", sans-serif', ['Sora'])).toEqual({
      family: 'Sora',
      source: 'google',
    });
  });

  it('maps other fonts to the closest open font by class', () => {
    expect(chooseBrandFont('"Söhne", "Helvetica Neue", sans-serif', [])).toEqual({
      family: 'Inter',
      source: 'fallback',
    });
    expect(chooseBrandFont('"Tiempos Headline", Georgia, serif', [])).toEqual({
      family: 'Noto Serif',
      source: 'fallback',
    });
    expect(chooseBrandFont('"Berkeley Mono", monospace', [])).toEqual({
      family: 'JetBrains Mono',
      source: 'fallback',
    });
    expect(chooseBrandFont('system-ui, -apple-system, sans-serif', [])).toEqual({
      family: 'Inter',
      source: 'fallback',
    });
  });
});

describe('googleFamiliesFromUrls', () => {
  it('reads css and css2 URLs', () => {
    expect(
      googleFamiliesFromUrls([
        'https://fonts.googleapis.com/css2?family=Inter:wght@400;700&family=Lora&display=swap',
        'https://fonts.googleapis.com/css?family=Open+Sans:400,700|Roboto+Mono',
        'https://example.com/styles.css?family=Nope',
      ]),
    ).toEqual(['Inter', 'Lora', 'Open Sans', 'Roboto Mono']);
  });
});

describe('pickBrandColors', () => {
  it('drops neutrals, merges near colors and ranks by weight', () => {
    const colors = pickBrandColors([
      { rgb: [255, 255, 255], weight: 1_000_000 },
      { rgb: [17, 24, 39], weight: 500_000 },
      { rgb: [79, 70, 229], weight: 30_000 },
      { rgb: [82, 72, 225], weight: 20_000 },
      { rgb: [245, 158, 11], weight: 40_000 },
      { rgb: [128, 128, 128], weight: 90_000 },
    ]);
    expect(colors).toEqual(['#4f46e5', '#f59e0b']);
  });

  // P0-5.2: usefathom.com's hero draws macOS window controls in CSS; with no minimum share they became colors 2–3.
  it('drops colors below 1 % of the colored weight, such as window-control dots', () => {
    const colors = pickBrandColors([
      { rgb: [255, 255, 255], weight: 1_000_000 },
      { rgb: [106, 81, 236], weight: 200_000 },
      { rgb: [255, 95, 87], weight: 88 },
      { rgb: [254, 188, 46], weight: 88 },
      { rgb: [40, 200, 64], weight: 88 },
    ]);
    expect(colors).toEqual(['#6a51ec']);
  });

  it('keeps an accent spread thin across many small links, since the merged group passes the floor', () => {
    const links = Array.from({ length: 40 }, (_, index) => ({
      rgb: [13, 148 + (index % 3), 136] as const,
      // 40 links of 0.04 % each: no single one reaches 1 %, together about 1.6 %.
      weight: 80,
    }));
    const colors = pickBrandColors([
      { rgb: [106, 81, 236], weight: 200_000 },
      ...links.map((link) => ({
        rgb: [...link.rgb] as [number, number, number],
        weight: link.weight,
      })),
      { rgb: [255, 95, 87], weight: 88 },
    ]);
    expect(colors).toEqual(['#6a51ec', '#0d9488']);
  });
});

describe('deriveStyleParams', () => {
  it('derives a dark, serif, rounded, airy style', () => {
    const style = deriveStyleParams({
      background: [11, 16, 32],
      text: [229, 231, 235],
      accents: [{ rgb: [20, 184, 166], weight: 5000 }],
      headingFont: 'Georgia, serif',
      bodyFont: 'Arial, sans-serif',
      radii: [16, 20, 16],
      spacings: [192, 192, 144, 96],
    });
    expect(style).toEqual({
      palette: ['#0b1020', '#e5e7eb', '#14b8a6'],
      fontClass: 'serif',
      theme: 'dark',
      radius: 'large',
      density: 'airy',
    });
    expect(StyleParamsSchema.safeParse(style).success).toBe(true);
  });

  it('derives a light, sans, square, compact style and defaults when samples are missing', () => {
    expect(
      deriveStyleParams({
        background: [255, 255, 255],
        text: [17, 17, 17],
        accents: [],
        headingFont: '',
        bodyFont: 'Inter, sans-serif',
        radii: [0, 0],
        spacings: [16, 24, 8],
      }),
    ).toMatchObject({ theme: 'light', fontClass: 'sans', radius: 'none', density: 'compact' });
    expect(
      deriveStyleParams({
        background: [255, 255, 255],
        text: [17, 17, 17],
        accents: [],
        headingFont: '',
        bodyFont: '',
        radii: [],
        spacings: [],
      }),
    ).toMatchObject({ radius: 'small', density: 'regular' });
  });
});
