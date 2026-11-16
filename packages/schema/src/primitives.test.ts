import { describe, expect, it } from 'vitest';

import { BrandKitSchema, StyleParamsSchema } from './brand.js';
import { BoxSchema, countCharacters, HexColorSchema, HttpUrlSchema } from './primitives.js';
import { TextOutputSchema } from './text-output.js';
import { ProductUnderstandingSchema } from './understanding.js';

describe('BoxSchema', () => {
  it('accepts boxes inside the 0–1 frame', () => {
    expect(BoxSchema.safeParse([0, 0, 1, 1]).success).toBe(true);
    expect(BoxSchema.safeParse([0.25, 0.5, 0.5, 0.5]).success).toBe(true);
  });

  it('rejects wrong arity, out-of-range values and boxes past the frame edge', () => {
    expect(BoxSchema.safeParse([0, 0, 1]).success).toBe(false);
    expect(BoxSchema.safeParse([0, 0, 1.2, 1]).success).toBe(false);
    expect(BoxSchema.safeParse([0.6, 0, 0.5, 1]).success).toBe(false);
    expect(BoxSchema.safeParse([0, 0, 0.5, 0]).success).toBe(false);
  });
});

describe('HttpUrlSchema and HexColorSchema', () => {
  it('accepts http and https only', () => {
    expect(HttpUrlSchema.safeParse('https://acme.example.com/a?b=c').success).toBe(true);
    expect(HttpUrlSchema.safeParse('http://localhost:4000').success).toBe(true);
    expect(HttpUrlSchema.safeParse('file:///etc/passwd').success).toBe(false);
  });

  it('accepts #rgb and #rrggbb', () => {
    expect(HexColorSchema.safeParse('#1a2B3c').success).toBe(true);
    expect(HexColorSchema.safeParse('#fff').success).toBe(true);
    expect(HexColorSchema.safeParse('1a2b3c').success).toBe(false);
    expect(HexColorSchema.safeParse('#1a2b3c80').success).toBe(false);
  });
});

describe('countCharacters', () => {
  it('counts user-perceived characters, not UTF-16 units or code points', () => {
    const combiningAcute = String.fromCodePoint(0x301);
    const family = [0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467]
      .map((cp) => String.fromCodePoint(cp))
      .join('');
    expect(countCharacters('新功能')).toBe(3);
    expect(countCharacters('🚀ok')).toBe(3);
    expect(countCharacters(`cafe${combiningAcute}`)).toBe(4);
    expect(countCharacters(family)).toBe(1);
  });
});

describe('BrandKitSchema', () => {
  const brand = {
    id: 'brand_1',
    colors: ['#111111'],
    font: { family: 'Inter', source: 'google' },
    origin: 'url',
  };

  it('accepts 1–3 colors and rejects 0 or 4', () => {
    expect(BrandKitSchema.safeParse(brand).success).toBe(true);
    expect(BrandKitSchema.safeParse({ ...brand, colors: [] }).success).toBe(false);
    expect(
      BrandKitSchema.safeParse({ ...brand, colors: ['#111', '#222', '#333', '#444'] }).success,
    ).toBe(false);
  });

  it('requires a license attestation for uploaded fonts (PRD F-1)', () => {
    const uploaded = { ...brand, font: { family: 'Custom Sans', source: 'uploaded' } };
    expect(BrandKitSchema.safeParse(uploaded).success).toBe(false);
    const attested = { ...brand, font: { ...uploaded.font, licenseAttested: true } };
    expect(BrandKitSchema.safeParse(attested).success).toBe(true);
  });
});

describe('StyleParamsSchema', () => {
  it('accepts captured style parameters', () => {
    const params = {
      palette: ['#0f0f10', '#5e6ad2'],
      fontClass: 'sans',
      theme: 'dark',
      radius: 'small',
      density: 'regular',
    };
    expect(StyleParamsSchema.safeParse(params).success).toBe(true);
    expect(StyleParamsSchema.safeParse({ ...params, theme: 'sepia' }).success).toBe(false);
  });
});

describe('ProductUnderstandingSchema', () => {
  const moment = { assetId: 'rec_1', atMs: 1000, box: [0, 0, 1, 1], reason: 'New panel opens' };
  const understanding = (count: number) => ({
    summary: 'Adds one-click export',
    audienceGuess: 'existing_users',
    keyMoments: Array.from({ length: count }, () => moment),
  });

  it('accepts 3–5 key moments, or none for L0', () => {
    for (const count of [0, 3, 5]) {
      expect(ProductUnderstandingSchema.safeParse(understanding(count)).success, `${count}`).toBe(
        true,
      );
    }
  });

  it('rejects 1–2 or more than 5 key moments', () => {
    for (const count of [1, 2, 6]) {
      expect(ProductUnderstandingSchema.safeParse(understanding(count)).success, `${count}`).toBe(
        false,
      );
    }
  });
});

describe('TextOutputSchema', () => {
  it('discriminates on kind', () => {
    const social = { kind: 'social', platform: 'x', locale: 'en', text: 'Exports, finally fast.' };
    const changelog = { kind: 'changelog', locale: 'en', markdown: '## Export\n\nOne click.' };
    const newsletter = {
      kind: 'newsletter',
      locale: 'zh-TW',
      markdown: '一鍵匯出',
      html: '<p>一鍵匯出</p>',
    };
    expect(TextOutputSchema.safeParse(social).success).toBe(true);
    expect(TextOutputSchema.safeParse(changelog).success).toBe(true);
    expect(TextOutputSchema.safeParse(newsletter).success).toBe(true);
  });

  it('rejects a newsletter without html and an unknown kind', () => {
    expect(
      TextOutputSchema.safeParse({ kind: 'newsletter', locale: 'en', markdown: 'Hi' }).success,
    ).toBe(false);
    expect(TextOutputSchema.safeParse({ kind: 'tweet', locale: 'en', text: 'Hi' }).success).toBe(
      false,
    );
  });
});
