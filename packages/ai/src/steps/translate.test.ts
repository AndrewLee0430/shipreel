import type { Brief, SceneText } from '@shipreel/schema';
import { readingLength, readingLimit } from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import { findSimplifiedChinese } from '../guardrails/index.js';
import { createReplayClient, DEFAULT_FIXTURES_DIR } from '../replay.js';
import { applyTextEdits } from './text-edits.js';

// translate/v1 offline (T16.1): one recorded LLM_MODEL_CHEAP reply (fixtures/llm/translate/v1, recorded 2026-11-02)
// carries an English preview edit into zh-TW. The reply must stay within each line's zh-TW limit and the claim's
// 15 characters, and write Traditional Chinese only (guardrail 4); the replay checks it as the gateway does.

const brief: Brief = {
  audience: 'existing_users',
  claim: 'Export any report to CSV',
  cta: { label: 'Try the CSV export', url: 'https://acme.example/reports' },
  hooks: {},
  userProvidedFacts: [],
  flags: [],
};

const scene = (
  id: string,
  kind: 'hook' | 'showcase' | 'claim' | 'cta',
  frames: number,
  en: string,
  zh: string,
  momentIndex?: number,
): SceneText['scenes'][number] => ({
  id,
  kind,
  durationFrames: frames,
  ...(momentIndex === undefined ? {} : { momentIndex }),
  captions: { en, 'zh-TW': zh },
  limits: {
    captions: { en: readingLimit(frames, 'en'), 'zh-TW': readingLimit(frames, 'zh-TW') },
  },
});

const sceneText: SceneText = {
  templateId: 'feature-drop',
  promptVersion: 'storyboard/v1',
  variant: 'close',
  locales: ['en', 'zh-TW'],
  scenes: [
    scene('hook', 'hook', 60, 'Exports just got easy', '匯出變簡單了'),
    scene('showcase-1', 'showcase', 120, 'Open Export on any report', '在任一報表打開匯出', 0),
    scene('claim', 'claim', 90, 'Export any report to CSV', '報表一鍵匯出 CSV'),
    scene('cta', 'cta', 75, 'Try the CSV export', '試用 CSV 匯出'),
  ],
  flags: [],
};

/** The English edit the fixture was recorded for. Changing it changes the replay key. */
const TRANSLATE_EDIT = {
  claim: 'Every report now exports straight to CSV',
  scenes: {
    hook: { captions: { en: 'Your reports, one click to CSV' } },
    'showcase-1': { captions: { en: 'Open the Export menu from the toolbar of any report' } },
  },
};

describe('translate/v1 (recorded reply)', () => {
  it('stays within the zh-TW limits and writes Traditional Chinese only', async () => {
    const client = createReplayClient({ fixturesDir: DEFAULT_FIXTURES_DIR });
    const { data, calls } = await applyTextEdits(
      {
        brief,
        sceneText,
        original: { brief, sceneText },
        edits: TRANSLATE_EDIT,
        locales: ['en', 'zh-TW'],
      },
      { client },
    );
    expect(calls.map((call) => [call.task, call.role, call.mocked])).toEqual([
      ['translate', 'cheap', true],
    ]);
    expect(data.rejected).toEqual([]);
    for (const id of ['hook', 'showcase-1', 'claim']) {
      const line = data.sceneText?.scenes.find((candidate) => candidate.id === id);
      const zh = line?.captions['zh-TW'] ?? '';
      expect(zh).not.toBe(
        sceneText.scenes.find((candidate) => candidate.id === id)?.captions['zh-TW'],
      );
      expect(zh).toMatch(/\p{Script=Han}/u);
      expect(readingLength(zh)).toBeLessThanOrEqual(line?.limits.captions?.['zh-TW'] ?? 0);
      expect(findSimplifiedChinese(zh)).toEqual([]);
    }
    // No guardrail flagged the translation (rules 1, 2, 4, 5, 7).
    expect(data.sceneText?.flags).toEqual([]);
  });
});
