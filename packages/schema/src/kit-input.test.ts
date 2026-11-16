import { describe, expect, it } from 'vitest';

import { inputLevel, KitInputSchema, UPDATE_TEXT_MAX_CHARS } from './kit-input.js';

function issuePaths(result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) {
  return result.error?.issues.map((issue) => issue.path.join('.')) ?? [];
}

describe('KitInputSchema', () => {
  it('accepts update text only (L0)', () => {
    const result = KitInputSchema.safeParse({ updateText: 'Dark mode is here.', assetIds: [] });
    expect(result.success).toBe(true);
  });

  it('accepts update URLs only', () => {
    const result = KitInputSchema.safeParse({
      updateUrls: ['https://github.com/acme/app/releases/tag/v2.0.0'],
      assetIds: [],
    });
    expect(result.success).toBe(true);
  });

  it('accepts a full input with uploads, product URL, CTA and style', () => {
    const result = KitInputSchema.safeParse({
      updateText: 'New export panel',
      productUrl: 'https://acme.example.com',
      assetIds: ['asset_rec_1', 'asset_shot_1'],
      ctaUrl: 'https://acme.example.com/export',
      style: { referenceUrl: 'https://linear.app', mode: 'close', useReferencePalette: true },
    });
    expect(result.success).toBe(true);
  });

  it('rejects input with neither updateText nor updateUrls', () => {
    const result = KitInputSchema.safeParse({ assetIds: ['asset_rec_1'] });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toMatch(/updateText or updateUrls/);
  });

  it('rejects blank update text and an empty updateUrls list', () => {
    expect(KitInputSchema.safeParse({ updateText: '   ', assetIds: [] }).success).toBe(false);
    expect(KitInputSchema.safeParse({ updateUrls: [], assetIds: [] }).success).toBe(false);
  });

  it('limits update text to 5,000 characters, counting CJK characters as one each', () => {
    const atLimit = '新'.repeat(UPDATE_TEXT_MAX_CHARS);
    expect(KitInputSchema.safeParse({ updateText: atLimit, assetIds: [] }).success).toBe(true);

    const overLimit = 'a'.repeat(UPDATE_TEXT_MAX_CHARS + 1);
    const result = KitInputSchema.safeParse({ updateText: overLimit, assetIds: [] });
    expect(result.success).toBe(false);
    expect(issuePaths(result)).toContain('updateText');
  });

  it('rejects non-http URLs', () => {
    for (const productUrl of ['ftp://acme.example.com', 'javascript:alert(1)', 'not a url']) {
      const result = KitInputSchema.safeParse({ updateText: 'x', productUrl, assetIds: [] });
      expect(result.success, productUrl).toBe(false);
    }
  });

  it('requires assetIds (empty array for text-only kits)', () => {
    expect(KitInputSchema.safeParse({ updateText: 'x' }).success).toBe(false);
  });

  it('defaults useReferencePalette to false', () => {
    const parsed = KitInputSchema.parse({
      updateText: 'x',
      assetIds: [],
      style: { mode: 'close' },
    });
    expect(parsed.style?.useReferencePalette).toBe(false);
  });

  it('rejects useReferencePalette without a referenceUrl', () => {
    const result = KitInputSchema.safeParse({
      updateText: 'x',
      assetIds: [],
      style: { mode: 'close', useReferencePalette: true },
    });
    expect(result.success).toBe(false);
    expect(issuePaths(result)).toContain('style.useReferencePalette');
  });
});

describe('inputLevel', () => {
  it('is L0 with text only, L1 with a product URL, L2 with uploads', () => {
    expect(inputLevel({ assetIds: [] })).toBe('L0');
    expect(inputLevel({ assetIds: [], productUrl: 'https://acme.example.com' })).toBe('L1');
    expect(inputLevel({ assetIds: ['a1'] })).toBe('L2');
    expect(inputLevel({ assetIds: ['a1'], productUrl: 'https://acme.example.com' })).toBe('L2');
  });
});
