import { describe, expect, it } from 'vitest';

import type { Brief } from './brief.js';
import { BriefSchema, measureClaim } from './brief.js';

function validBrief(): Brief {
  return {
    audience: 'existing_users',
    claim: 'Export any report in one click',
    proofMoment: { assetId: 'rec_1', atMs: 4200, box: [0.1, 0.2, 0.5, 0.4], reason: 'Export menu' },
    cta: { label: 'Try it now', url: 'https://acme.example.com/export' },
    hooks: {
      x: { options: ['Exports, finally fast', 'One click. Done.', 'Your CSV is ready'], chosen: 1 },
      linkedin: { options: ['Hook A', 'Hook B', 'Hook C'] },
    },
    userProvidedFacts: ['Used by 40 teams in beta'],
    competitorUrls: ['https://rival.example.com'],
    flags: [],
  };
}

function withClaim(claim: string) {
  return BriefSchema.safeParse({ ...validBrief(), claim });
}

describe('BriefSchema', () => {
  it('accepts a valid brief', () => {
    expect(BriefSchema.safeParse(validBrief()).success).toBe(true);
  });

  it('accepts a text-only (L0) brief with no proof moment and no hooks', () => {
    const brief = { ...validBrief(), hooks: {} };
    delete brief.proofMoment;
    expect(BriefSchema.safeParse(brief).success).toBe(true);
  });

  describe('claim length (PRD F-4)', () => {
    it('allows 10 English words and rejects 11', () => {
      expect(withClaim('one two three four five six seven eight nine ten').success).toBe(true);
      const result = withClaim('one two three four five six seven eight nine ten eleven');
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.path).toEqual(['claim']);
      expect(result.error?.issues[0]?.message).toMatch(/11 words; the limit is 10/);
    });

    it('does not count punctuation-only tokens as words', () => {
      expect(withClaim('one two three four five — six seven eight nine ten').success).toBe(true);
    });

    it('allows 15 Chinese characters and rejects 16', () => {
      // 8 + 7 = 15 characters; the full-width comma is not counted
      expect(withClaim('一鍵匯出所有報表，從此不用再等待').success).toBe(true);
      const result = withClaim('一鍵匯出所有報表，從此不用再等待吧');
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toMatch(/16 characters; the limit is 15/);
    });

    it('rejects an empty claim', () => {
      expect(withClaim('   ').success).toBe(false);
    });
  });

  it('requires exactly three hook options per platform', () => {
    const brief = validBrief();
    const result = BriefSchema.safeParse({
      ...brief,
      hooks: { x: { options: ['only', 'two'] } },
    });
    expect(result.success).toBe(false);
  });

  it('rejects a chosen hook index outside the options', () => {
    const result = BriefSchema.safeParse({
      ...validBrief(),
      hooks: { x: { options: ['a', 'b', 'c'], chosen: 3 } },
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['hooks', 'x', 'chosen']);
  });

  it('rejects hooks for Shorts, which gets a title but no hook', () => {
    const result = BriefSchema.safeParse({
      ...validBrief(),
      hooks: { shorts: { options: ['a', 'b', 'c'] } },
    });
    expect(result.success).toBe(false);
  });

  it("requires an audienceNote when the audience is 'role'", () => {
    const brief = { ...validBrief(), audience: 'role' as const };
    expect(BriefSchema.safeParse(brief).success).toBe(false);
    expect(BriefSchema.safeParse({ ...brief, audienceNote: 'Finance admins' }).success).toBe(true);
  });

  it('allows 1–3 competitor URLs', () => {
    const urls = (n: number) =>
      Array.from({ length: n }, (_, i) => `https://rival${i}.example.com`);
    expect(BriefSchema.safeParse({ ...validBrief(), competitorUrls: urls(3) }).success).toBe(true);
    expect(BriefSchema.safeParse({ ...validBrief(), competitorUrls: urls(4) }).success).toBe(false);
    expect(BriefSchema.safeParse({ ...validBrief(), competitorUrls: [] }).success).toBe(false);
  });

  it('validates flag reasons', () => {
    const flag = { field: 'claim', text: '2x faster', reason: 'unverified_number' };
    expect(BriefSchema.safeParse({ ...validBrief(), flags: [flag] }).success).toBe(true);
    const bad = { ...flag, reason: 'too_long' };
    expect(BriefSchema.safeParse({ ...validBrief(), flags: [bad] }).success).toBe(false);
  });
});

describe('measureClaim', () => {
  it('uses the word rule for Latin text', () => {
    expect(measureClaim('Ship release videos in minutes')).toEqual({
      script: 'latin',
      count: 5,
      limit: 10,
    });
  });

  it('uses the character rule for CJK text and ignores punctuation', () => {
    expect(measureClaim('一鍵匯出，不用等。')).toEqual({ script: 'cjk', count: 7, limit: 15 });
  });

  it('counts each Latin word or number inside CJK text as one character', () => {
    // AI(1) + 自動剪輯(4) + 5(1) + 分鐘出片(4) = 10
    expect(measureClaim('AI 自動剪輯，5 分鐘出片').count).toBe(10);
    // Slack(1) + 、 + Notion(1) + 整合上線(4) = 6
    expect(measureClaim('Slack、Notion 整合上線').count).toBe(6);
    // v2.1(1) + 版(1) = 2
    expect(measureClaim('v2.1版').count).toBe(2);
    // 「(0) + Figma(1) + 」(0) + 匯入(2) = 3
    expect(measureClaim('「Figma」匯入').count).toBe(3);
  });
});
