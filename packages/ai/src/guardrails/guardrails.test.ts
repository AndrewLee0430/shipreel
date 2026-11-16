import { describe, expect, it } from 'vitest';

import {
  competitorTerms,
  enforceInstagramRules,
  enforceLength,
  findBannedWords,
  findReferenceLeak,
  findSimplifiedChinese,
  findUnverifiedClaims,
  hasUrl,
  measureLength,
  removeCompetitors,
  removeReferenceLeaks,
  xWeightedLength,
} from './index.js';

// Every guardrail (ARCHITECTURE §9 rules 1–7) has a failing and a passing case.

describe('guardrail 1: numbers, percentages and comparatives need userProvidedFacts', () => {
  it('flags numbers, percentages, multipliers and comparatives that no fact backs', () => {
    const findings = findUnverifiedClaims('Export 2x faster: 40% less waiting on 100,000 rows', []);
    expect(findings.map((f) => [f.reason, f.text])).toEqual([
      ['comparative', '2x'],
      ['unverified_number', '40%'],
      ['unverified_number', '100,000'],
      ['comparative', 'faster'],
    ]);
  });

  it('passes numbers and comparatives that appear in the facts, compared by value', () => {
    const facts = [
      'Exports handle up to 100,000 rows per report.',
      'Exports are 2x faster than v1',
    ];
    expect(findUnverifiedClaims('Export up to 100k rows, 2× faster', facts)).toEqual([]);
    expect(findUnverifiedClaims('One-click CSV export for every report', [])).toEqual([]);
  });

  it('handles Chinese superlatives and multipliers without flagging 最新', () => {
    expect(findUnverifiedClaims('最新功能：一鍵匯出報表', [])).toEqual([]);
    expect(findUnverifiedClaims('最快的匯出，速度提升三倍', []).map((f) => f.text)).toEqual([
      '三倍',
      '最',
    ]);
    expect(findUnverifiedClaims('匯出 10 萬筆資料', ['每份報表可匯出 100,000 筆'])).toEqual([]);
    // "up to N" is a quantity, not a superlative; the number is what gets checked.
    const facts = ['Exports handle up to 100,000 rows per report.'];
    expect(findUnverifiedClaims('每份報表最多可匯出 100,000 列資料', facts)).toEqual([]);
    expect(
      findUnverifiedClaims('每份報表最多可匯出 200,000 列資料', facts).map((f) => f.text),
    ).toEqual(['200,000']);
    expect(findUnverifiedClaims('最多人使用的報表工具', facts).map((f) => f.text)).toEqual(['最']);
  });
});

describe('guardrail 2: competitor names and domains are removed and flagged', () => {
  const terms = competitorTerms([
    'https://www.rivalytics.com/pricing',
    'https://app.chartmill.co.uk',
  ]);

  it('derives brand and domain terms', () => {
    expect(terms).toEqual(
      expect.arrayContaining(['rivalytics.com', 'rivalytics', 'chartmill.co.uk', 'chartmill']),
    );
  });

  it('removes a competitor mention', () => {
    const result = removeCompetitors('Unlike Rivalytics, exports take one click.', terms);
    expect(result.text).toBe('Unlike, exports take one click.');
    expect(result.findings).toEqual([{ rule: 2, reason: 'competitor_name', text: 'Rivalytics' }]);
  });

  it('leaves clean text alone', () => {
    expect(removeCompetitors('Exports take one click.', terms)).toEqual({
      text: 'Exports take one click.',
      findings: [],
    });
  });
});

describe('guardrail 3: per-format length limits', () => {
  it('weights X length: CJK counts 2, URLs count 23', () => {
    expect(xWeightedLength('hello')).toBe(5);
    expect(xWeightedLength('一鍵匯出')).toBe(8);
    expect(xWeightedLength('see https://acme.example/very/long/path')).toBe(4 + 23);
  });

  it('fails over-limit text and passes text within the limit', () => {
    expect(measureLength('a'.repeat(281), 'x', 'en').ok).toBe(false);
    expect(measureLength('一'.repeat(140), 'x', 'zh-TW').ok).toBe(true);
    expect(measureLength('一'.repeat(141), 'x', 'zh-TW').ok).toBe(false);
    expect(measureLength('t'.repeat(61), 'changelog_title', 'en').ok).toBe(false);
    expect(
      measureLength(Array.from({ length: 81 }, () => 'word').join(' '), 'newsletter', 'en').ok,
    ).toBe(false);
    expect(measureLength('字'.repeat(120), 'newsletter', 'zh-TW').ok).toBe(true);
    expect(measureLength('s'.repeat(100), 'shorts', 'en').ok).toBe(true);
  });

  it('shortens until the text fits, at most twice', async () => {
    let calls = 0;
    const halve = (text: string): Promise<string> => {
      calls += 1;
      return Promise.resolve(text.slice(0, Math.ceil(text.length / 2)));
    };
    const fits = await enforceLength('x'.repeat(400), 'x', 'en', halve);
    expect(fits).toMatchObject({ passes: 1, measure: { ok: true, count: 200 } });
    const stillLong = await enforceLength('x'.repeat(5000), 'x', 'en', halve);
    expect(stillLong.measure.ok).toBe(false);
    expect(stillLong.passes).toBe(2);
    expect(calls).toBe(3);
  });
});

describe('guardrail 4: simplified characters in zh-TW', () => {
  it('flags simplified characters', () => {
    expect(findSimplifiedChinese('这个功能让报表导出更简单').map((f) => f.text)).toEqual([
      '这',
      '个',
      '让',
      '报',
      '导',
      '简',
      '单',
    ]);
  });

  it('passes Traditional Chinese, including shared forms like 后, 里, 系統 and 批准', () => {
    expect(findSimplifiedChinese('這個功能讓報表匯出更簡單；皇后、鄰里、系統、批准、歡迎')).toEqual(
      [],
    );
  });
});

describe('guardrail 5: banned words', () => {
  const banned = ['revolutionary', 'game-changer', '顛覆'];

  it('flags banned words in English (whole words, any case) and Chinese', () => {
    expect(
      findBannedWords('A Revolutionary export — a real game-changer', banned).map((f) => f.text),
    ).toEqual(['Revolutionary', 'game-changer']);
    expect(findBannedWords('顛覆你的報表流程', banned).map((f) => f.text)).toEqual(['顛覆']);
  });

  it('passes text without them, and partial words do not match', () => {
    expect(findBannedWords('An evolutionary step for exports', banned)).toEqual([]);
    expect(findBannedWords('anything', [])).toEqual([]);
  });
});

describe('guardrail 6: Instagram captions carry no URL', () => {
  it('removes URLs and points to the link in bio', () => {
    const result = enforceInstagramRules(
      'Export reports in one click. Try it: https://acme.example/export',
      'en',
    );
    expect(result.removedUrls).toEqual(['https://acme.example/export']);
    expect(hasUrl(result.text)).toBe(false);
    expect(result.text).toBe('Export reports in one click. Try it\n\nLink in bio.');
    expect(enforceInstagramRules('一鍵匯出報表 acme.example/export', 'zh-TW').text).toBe(
      '一鍵匯出報表\n\n連結在個人簡介',
    );
  });

  it('keeps a compliant caption as is', () => {
    const caption = 'Export reports in one click.\n\nLink in bio.';
    expect(enforceInstagramRules(caption, 'en')).toEqual({ text: caption, removedUrls: [] });
  });
});

describe('guardrail 7: reference-site text leak', () => {
  const reference =
    'Every pane folds away until you need it, so the sentence in front of you is the only thing that matters. 讓長文寫作者擁有一個安靜的房間與寬鬆的版面設計';

  it('removes and flags 8+ shared English words or 12+ Chinese characters', () => {
    const english =
      'New export menu. Every pane folds away until you need it, so exports stay tidy.';
    expect(findReferenceLeak(english, reference)).toBe(
      'Every pane folds away until you need it, so',
    );
    const cleaned = removeReferenceLeaks(english, reference);
    expect(cleaned.findings).toHaveLength(1);
    expect(cleaned.text).toBe('New export menu. exports stay tidy.');
    expect(findReferenceLeak('全新匯出：讓長文寫作者擁有一個安靜的房間', reference)).toBe(
      '讓長文寫作者擁有一個安靜的房間',
    );
  });

  it('passes shorter overlaps (7 words, 11 characters)', () => {
    expect(findReferenceLeak('every pane folds away until you need', reference)).toBeUndefined();
    expect(findReferenceLeak('讓長文寫作者擁有一個安', reference)).toBeUndefined();
  });
});
