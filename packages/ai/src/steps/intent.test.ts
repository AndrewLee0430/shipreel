import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import type { LlmClient } from '../client.js';
import { AiError } from '../client.js';
import { findUnverifiedClaims } from '../guardrails/index.js';
import { toResponseSchema } from '../json-schema.js';
import { createReplayClient, DEFAULT_FIXTURES_DIR } from '../replay.js';
import { createFakeClient } from '../testing/fake-client.js';
import type { IntentInput, IntentWire } from './intent.js';
import {
  asksForLanguage,
  detectLocale,
  factsFromText,
  intent,
  IntentWireSchema,
  kindWithoutText,
  reconcileFacts,
} from './intent.js';

const noEdits: IntentWire['edits'] = {
  music: null,
  transitions: null,
  addRatios: [],
  carousel: null,
  copyPlatforms: [],
  claim: null,
};

const create: IntentWire = {
  kind: 'create',
  locale: null,
  facts: [],
  edits: noEdits,
  confidence: 0.95,
};

const input: IntentInput = {
  text: 'Reports now export to CSV in one click. Exports handle up to 100,000 rows per report.',
  hasPreviousKit: false,
  hasVisuals: true,
};

describe('intent router', () => {
  it('routes a create, keeps the verbatim fact the model skipped and logs the latency', async () => {
    const client = createFakeClient({ intent: create });
    const result = await intent(input, { client });
    expect(result.data).toEqual({
      kind: 'create',
      locale: 'en',
      userProvidedFacts: ['Exports handle up to 100,000 rows per report.'],
      confidence: 0.95,
      routerLatencyMs: 5,
    });
    expect(result.data).not.toHaveProperty('edits');
    const request = client.requests[0];
    expect(request).toMatchObject({ task: 'intent', role: 'cheap', promptVersion: 'v4' });
    expect(request?.system).toContain('no kit yet');
    expect(request?.fingerprint).toEqual({ text: input.text, hasPreviousKit: false });
    expect(result.calls).toHaveLength(1);
  });

  it('routes an edit with its changes when the thread has a kit, and tells the model so', async () => {
    const client = createFakeClient({
      intent: {
        kind: 'edit',
        locale: null,
        facts: [],
        edits: {
          music: 'calm',
          transitions: 'varied',
          addRatios: ['9:16'],
          carousel: true,
          copyPlatforms: ['x'],
          claim: ' 新主張 ',
        },
        confidence: 0.9,
      },
    });
    const result = await intent(
      {
        text: 'Calmer music, also 9:16, add the carousel and the X post. 主張改成「新主張」',
        hasPreviousKit: true,
        hasVisuals: true,
      },
      { client },
    );
    expect(result.data).toMatchObject({
      kind: 'edit',
      // Mostly English words with one Chinese clause: the text's language is English.
      locale: 'en',
      edits: {
        music: 'calm',
        transitions: 'varied',
        addRatios: ['9:16'],
        carousel: true,
        copyPlatforms: ['x'],
        claim: '新主張',
      },
    });
    expect(client.requests[0]?.system).toContain('has a kit already');
  });

  it('turns an edit without a previous kit into a create or an ask', async () => {
    const edit: IntentWire = { ...create, kind: 'edit', edits: { ...noEdits, music: 'calm' } };
    const client = createFakeClient({ intent: edit });
    const long = await intent({ ...input, hasPreviousKit: false }, { client });
    expect(long.data.kind).toBe('create');
    expect(long.data).not.toHaveProperty('edits');
    const short = await intent(
      { text: 'calmer music', hasPreviousKit: false, hasVisuals: true },
      { client },
    );
    expect(short.data.kind).toBe('ask');
  });

  it('routes angles and ask, and takes the locale from the request or the script', async () => {
    const angles = createFakeClient({ intent: { ...create, kind: 'angles' } });
    expect(
      (await intent({ ...input, text: '幫我找角度，競品是 elicit.com' }, { client: angles })).data,
    ).toMatchObject({ kind: 'angles', locale: 'zh-TW' });
    const ask = createFakeClient({ intent: { ...create, kind: 'ask', locale: 'en' } });
    // A model locale counts only when the text asks for a language; otherwise the text's own language wins.
    expect((await intent({ ...input, text: '你好？' }, { client: ask })).data).toMatchObject({
      kind: 'ask',
      locale: 'zh-TW',
    });
    expect(
      (await intent({ ...input, text: '請用英文版：新的匯出功能' }, { client: ask })).data,
    ).toMatchObject({ locale: 'en' });
  });

  it('needs no model for an empty text: a create with footage, an ask without', async () => {
    const client = createFakeClient({});
    const withFootage = await intent(
      { text: '  ', hasPreviousKit: false, hasVisuals: true },
      { client },
    );
    expect(withFootage.data).toMatchObject({ kind: 'create', confidence: 0, routerLatencyMs: 0 });
    const bare = await intent({ text: '', hasPreviousKit: false, hasVisuals: false }, { client });
    expect(bare.data.kind).toBe('ask');
    expect(client.requests).toHaveLength(0);
    expect(
      kindWithoutText({ text: 'hi', hasPreviousKit: false, hasVisuals: false }),
    ).toBeUndefined();
  });

  it('falls back to a create when the model output never validates, and fails on a missing fixture', async () => {
    const client: LlmClient = {
      complete: () =>
        Promise.reject(new AiError('invalid_output', 'still invalid after 2 retries')),
    };
    const result = await intent(input, { client });
    expect(result.data).toMatchObject({
      kind: 'create',
      confidence: 0,
      userProvidedFacts: ['Exports handle up to 100,000 rows per report.'],
    });
    expect(result.calls).toEqual([]);
    const missing: LlmClient = {
      complete: () => Promise.reject(new AiError('mock_fixture_missing', 'no fixture')),
    };
    await expect(intent(input, { client: missing })).rejects.toMatchObject({
      code: 'mock_fixture_missing',
    });
  });

  it('rejects kinds, moods, ratios and platforms outside the schema, with a strict JSON schema', () => {
    expect(IntentWireSchema.safeParse({ ...create, kind: 'render' }).success).toBe(false);
    expect(
      IntentWireSchema.safeParse({ ...create, edits: { ...noEdits, music: 'loud' } }).success,
    ).toBe(false);
    expect(
      IntentWireSchema.safeParse({ ...create, edits: { ...noEdits, addRatios: ['1:1'] } }).success,
    ).toBe(false);
    expect(
      IntentWireSchema.safeParse({ ...create, edits: { ...noEdits, copyPlatforms: ['tiktok'] } })
        .success,
    ).toBe(false);
    const schema = toResponseSchema(IntentWireSchema) as {
      required: string[];
      additionalProperties: boolean;
    };
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(['kind', 'locale', 'facts', 'edits', 'confidence']);
  });
});

describe('MOCK_LLM fixtures (hand-written, one per kind)', () => {
  const replay = createReplayClient({ fixturesDir: DEFAULT_FIXTURES_DIR });

  it('create: the demo update text', async () => {
    const demo = fileURLToPath(
      new URL('../../../../fixtures/media/acme-export-demo.md', import.meta.url),
    );
    const text = (await readFile(demo, 'utf8')).trim();
    const result = await intent(
      { text, hasPreviousKit: false, hasVisuals: true },
      { client: replay },
    );
    expect(result.data.kind).toBe('create');
    expect(result.data.userProvidedFacts).toEqual([
      'Exports handle up to 100,000 rows per report.',
    ]);
    expect(result.calls[0]?.mocked).toBe(true);
  });

  it('create: a zh-TW update text gives a zh-TW kit (the router returns no locale; the script decides)', async () => {
    const text =
      '# 新功能：用自然語言查詢最新的醫療臨床文獻\n\n有任何醫療上的問題，可以用自然語言查詢問，Vela 會自動檢索FDA, dailyMed 的資料，\n並做出回覆，除了回覆還有可驗證的資料來源。';
    const result = await intent(
      { text, hasPreviousKit: false, hasVisuals: true },
      { client: replay },
    );
    expect(result.data).toMatchObject({ kind: 'create', locale: 'zh-TW', userProvidedFacts: [] });
    expect(result.calls[0]?.mocked).toBe(true);
  });

  it.each([
    ['轉場少一點', 'fewer'],
    ['Fewer transitions', 'fewer'],
    ['Calmer motion', 'fewer'],
    ['More transitions', 'varied'],
    ['More varied transitions', 'varied'],
    ['轉場多一點', 'varied'],
    ['More dynamic, please.', 'varied'],
    ['動態大膽一點', 'varied'],
    ['Default transitions', 'default'],
  ])('transition edits (Q2): %s → %s, the same edit as the chips', async (text, level) => {
    const result = await intent(
      { text, hasPreviousKit: true, hasVisuals: true },
      { client: replay },
    );
    expect(result.data).toMatchObject({ kind: 'edit', edits: { transitions: level } });
    expect(result.calls[0]?.promptVersion).toBe('v4');
  });

  it('edit, angles and ask', async () => {
    const edit = await intent(
      { text: 'Calmer music, and also make 9:16.', hasPreviousKit: true, hasVisuals: true },
      { client: replay },
    );
    expect(edit.data).toMatchObject({
      kind: 'edit',
      edits: { music: 'calm', addRatios: ['9:16'] },
    });
    const angles = await intent(
      {
        text: 'Not sure what to lead with next release. Find angles; competitors are elicit.com and scite.ai.',
        hasPreviousKit: true,
        hasVisuals: true,
      },
      { client: replay },
    );
    expect(angles.data.kind).toBe('angles');
    const ask = await intent(
      { text: 'What can you make?', hasPreviousKit: false, hasVisuals: false },
      { client: replay },
    );
    expect(ask.data.kind).toBe('ask');
  });
});

describe('deterministic helpers', () => {
  it('detectLocale: the language the text is written in; the default only without words (UX3.1)', () => {
    expect(detectLocale('CSV 匯出')).toBe('zh-TW');
    expect(detectLocale('CSV export')).toBe('en');
    expect(detectLocale('CSV export', 'zh-TW')).toBe('en');
    expect(detectLocale('Add 中文 captions to every export')).toBe('en');
    expect(
      detectLocale('有任何醫療上的問題，可以用自然語言查詢問，Vela 會自動檢索FDA, dailyMed 的資料'),
    ).toBe('zh-TW');
    expect(detectLocale('', 'zh-TW')).toBe('zh-TW');
    expect(detectLocale('123 ?!')).toBe('en');
    expect(asksForLanguage('Make it in English')).toBe(true);
    expect(asksForLanguage('做中文版')).toBe(true);
    expect(asksForLanguage('Calmer music please')).toBe(false);
  });

  it('factsFromText: numbered or comparative sentences, ignoring ratio and resolution tokens', () => {
    const text =
      'Render it 16:9 and 4:5 at 1080p.\n匯出速度更快了。\nNothing to see here. We serve 3 regions.';
    expect(factsFromText(text)).toEqual(['匯出速度更快了。', 'We serve 3 regions.']);
    expect(factsFromText(text, ['We serve 3 regions.'])).toEqual(['匯出速度更快了。']);
  });

  describe('T27: the notes as the fact source of guardrail 1', () => {
    /** What guardrail 1 still flags in `text` when the notes are the only facts. */
    const unbacked = (notes: string, text: string): string[] =>
      findUnverifiedClaims(text, factsFromText(notes)).map((finding) => finding.text);

    it('"up to 100,000 rows" backs 100,000, 100000 and 100k; another number stays flagged', () => {
      const notes =
        '## Export any report to CSV\n\n- New Export menu\n\nExport up to 100,000 rows per report.';
      expect(factsFromText(notes)).toEqual(['Export up to 100,000 rows per report.']);
      expect(unbacked(notes, 'Export 100,000 rows')).toEqual([]);
      expect(unbacked(notes, 'Export 100000 rows')).toEqual([]);
      expect(unbacked(notes, 'Export 100k rows at once')).toEqual([]);
      expect(unbacked(notes, 'Export 250,000 rows')).toEqual(['250,000']);
      expect(unbacked(notes, 'Up to 100,000 rows, 2 formats')).toEqual(['2']);
    });

    it('3x backs 3× and 3 倍, 40% backs 40 percent; a multiplier or percentage is not a plain number', () => {
      const notes = 'Exports are now 3x faster. Load time dropped 40%.';
      expect(unbacked(notes, '3× faster exports')).toEqual([]);
      expect(unbacked(notes, '匯出快 3 倍')).toEqual([]);
      expect(unbacked(notes, '40 percent quicker loads')).toEqual(['quicker']);
      expect(unbacked(notes, 'Load time down 40 %')).toEqual([]);
      expect(unbacked(notes, '4x faster')).toEqual(['4x']);
      expect(unbacked(notes, '3 new menus')).toEqual(['3']);
      expect(unbacked(notes, 'Exports 40x faster')).toEqual(['40x']);
    });

    it('a comparative counts only as the notes word it', () => {
      const notes = 'Exports are now faster.';
      expect(unbacked(notes, 'Faster exports')).toEqual([]);
      expect(unbacked(notes, 'Better exports')).toEqual(['Better']);
      expect(unbacked('Exports are new.', 'Faster exports')).toEqual(['Faster']);
    });

    it('zh-TW notes: "讀數範圍 0–100" backs 0 and 100', () => {
      const notes = '新的健康讀數。\n讀數範圍 0–100。';
      expect(factsFromText(notes)).toEqual(['讀數範圍 0–100。']);
      expect(unbacked(notes, '讀數 0 到 100')).toEqual([]);
      expect(unbacked(notes, '範圍 0–100 分')).toEqual([]);
      expect(unbacked(notes, '讀數 0 到 120')).toEqual(['120']);
    });

    it('B13: zh-TW notes with numbers against Han characters back the same values, and only those', () => {
      const notes =
        '新版匯出提升50%。\n最多可匯出100,000列。\n速度快3倍，只要1.5秒。\n讀數範圍0–100。\n全新v2介面。';
      expect(factsFromText(notes)).toEqual([
        '新版匯出提升50%。',
        '最多可匯出100,000列。',
        '速度快3倍，只要1.5秒。',
        '讀數範圍0–100。',
      ]);
      expect(unbacked(notes, '匯出提升 50%')).toEqual([]);
      expect(unbacked(notes, 'Export up to 100k rows')).toEqual([]);
      expect(unbacked(notes, '快三倍，1.5 秒完成')).toEqual([]);
      expect(unbacked(notes, '3x faster')).toEqual(['faster']);
      expect(unbacked(notes, '讀數0到100')).toEqual([]);
      expect(unbacked(notes, '提升60%，快4倍，2秒')).toEqual(['60%', '4倍', '2']);
      // "v2" is a name in the notes and in the copy; it backs no bare 2.
      expect(unbacked(notes, '全新v2介面')).toEqual([]);
      expect(unbacked(notes, '第2版介面')).toEqual(['2']);
    });

    it('B13: full-width digits in the notes back the same values', () => {
      const notes = '匯出速度提升５０％。\n最多可匯出１００，０００列。';
      expect(factsFromText(notes)).toEqual([
        '匯出速度提升５０％。',
        '最多可匯出１００，０００列。',
      ]);
      expect(unbacked(notes, 'Exports 50% quicker, up to 100,000 rows')).toEqual(['quicker']);
      expect(unbacked(notes, '提升50%，最多100k列')).toEqual([]);
    });
  });

  it('reconcileFacts: verbatim substrings only, whitespace squashed, duplicates removed', () => {
    const text = 'Up to  100,000 rows.\nAlso 2 regions.';
    expect(
      reconcileFacts(text, ['Up to 100,000 rows.', 'Up to 100,000 rows.', 'made up 5x']),
    ).toEqual(['Up to 100,000 rows.', 'Also 2 regions.']);
  });
});
