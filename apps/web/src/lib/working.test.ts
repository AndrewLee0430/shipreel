import type { Brief, SceneText } from '@shipreel/schema';
import { readingLimit } from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import {
  clock,
  countOf,
  editsOf,
  flagsByLine,
  lineOfFlag,
  lineProblem,
  previewModel,
  workProgress,
} from './working';

// The working page model (PRD §6 製作中, F-5): the preview's lines and limits, the checks that mirror the server's,
// which line a flag belongs to, the edit sent, and the 4 steps.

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
  kind: 'hook' | 'chapter' | 'showcase' | 'claim' | 'cta',
  frames: number,
  text: string,
  extra: Partial<SceneText['scenes'][number]> = {},
): SceneText['scenes'][number] => ({
  id,
  kind,
  durationFrames: frames,
  captions: { en: text },
  limits: { captions: { en: readingLimit(frames, 'en') } },
  ...extra,
});

const sceneText: SceneText = {
  templateId: 'changelog',
  promptVersion: 'storyboard/v3',
  variant: 'close',
  locales: ['en'],
  scenes: [
    scene('intro', 'hook', 60, 'Exports just got easy', {
      subtitle: { en: 'One click to CSV' },
      limits: { captions: { en: 34 }, subtitle: { en: 34 } },
    }),
    scene('chapter-1', 'chapter', 45, 'Export menu', { chapter: 1 }),
    scene('showcase-1', 'showcase', 120, 'Open Export on any report', {
      momentIndex: 0,
      chapter: 1,
    }),
    scene('claim', 'claim', 90, 'Export any report to CSV'),
    scene('cta', 'cta', 75, 'Try the CSV export'),
  ],
  flags: [],
};

describe('working page model', () => {
  it('lists the claim, the CTA and each scene with its limit and time; the claim and CTA scenes map up', () => {
    const model = previewModel(brief, sceneText);
    expect(model.locale).toBe('en');
    expect(model.claim).toMatchObject({ text: 'Export any report to CSV', limit: 51, seconds: 3 });
    expect(model.cta).toMatchObject({ text: 'Try the CSV export', limit: 42, seconds: 2.5 });
    expect(
      model.scenes.map((row) => [
        row.number,
        row.kind,
        clock(row.startSeconds),
        clock(row.endSeconds),
      ]),
    ).toEqual([
      [1, 'hook', '0:00', '0:02'],
      [2, 'chapter', '0:02', '0:03'],
      [3, 'showcase', '0:03', '0:07'],
      [4, 'claim', '0:07', '0:10'],
      [5, 'cta', '0:10', '0:13'],
    ]);
    expect(model.scenes[0]?.lines.map((line) => [line.key, line.limit])).toEqual([
      ['scenes.intro.captions', 34],
      ['scenes.intro.subtitle', 34],
    ]);
    expect(model.scenes[3]?.lines).toEqual([]);
    expect(model.scenes[4]?.lines).toEqual([]);
  });

  it('mirrors the server: claim and CTA never empty, a text card’s main line neither, footage lines may be', () => {
    const model = previewModel(brief, sceneText);
    const [intro, chapter, showcase] = model.scenes;
    expect(lineProblem(model.claim, '  ')).toEqual({ kind: 'empty' });
    expect(lineProblem(model.cta, '')).toEqual({ kind: 'empty' });
    expect(lineProblem(chapter?.lines[0] ?? model.claim, '')).toEqual({ kind: 'empty' });
    expect(lineProblem(showcase?.lines[0] ?? model.claim, '')).toBeUndefined();
    expect(lineProblem(intro?.lines[1] ?? model.claim, '')).toBeUndefined();
    expect(lineProblem(chapter?.lines[0] ?? model.claim, 'x'.repeat(26))).toEqual({
      kind: 'over_limit',
      limit: 25,
      seconds: 1.5,
      generated: false,
    });
    expect(
      lineProblem(model.claim, 'one two three four five six seven eight nine ten eleven'),
    ).toEqual({ kind: 'claim_words', limit: 10 });
    expect(lineProblem(model.claim, 'CSV export')).toBeUndefined();
  });

  it('says when the line as generated is over its limit too: no older line fits (S7-W1.2)', () => {
    // Guardrail 3 could not shorten the intro subtitle (a `length` flag): the saved line itself is 38 / 34.
    const generated = 'Export saved reports to CSV, filters intact.';
    const flagged: SceneText = {
      ...sceneText,
      scenes: sceneText.scenes.map((entry) =>
        entry.id === 'intro' ? { ...entry, subtitle: { en: generated } } : entry,
      ),
      flags: [
        {
          output: 'storyboard',
          field: 'scenes.intro.subtitle.en',
          text: '38 > 34',
          reason: 'length',
        },
      ],
    };
    const subtitle = previewModel(brief, flagged).scenes[0]?.lines[1];
    expect(subtitle?.text).toBe(generated);
    expect(subtitle === undefined ? undefined : lineProblem(subtitle, generated)).toEqual({
      kind: 'over_limit',
      limit: 34,
      seconds: 2,
      generated: true,
    });
    expect(subtitle === undefined ? undefined : countOf(subtitle, generated)).toEqual({
      count: 38,
      limit: 34,
      unit: 'characters',
      over: true,
    });
    expect(subtitle === undefined ? undefined : lineProblem(subtitle, 'CSV, filters kept')).toBe(
      undefined,
    );
  });

  it('counts the claim against PRD F-4: words in English, characters in zh-TW', () => {
    const model = previewModel(brief, sceneText);
    expect(countOf(model.claim, 'Export any report to CSV')).toEqual({
      count: 5,
      limit: 10,
      unit: 'words',
      over: false,
    });
    expect(countOf(model.claim, 'one two three four five six seven eight nine ten eleven')).toEqual(
      { count: 11, limit: 10, unit: 'words', over: true },
    );
    // A changelog kit has no claim scene: the claim still gets its F-4 counter.
    const zh = previewModel({ ...brief, claim: '報表一鍵匯出 CSV' }, undefined);
    expect(zh.claim.limit).toBeUndefined();
    expect(countOf(zh.claim, '報表一鍵匯出 CSV')).toEqual({
      count: 7,
      limit: 15,
      unit: 'characters',
      over: false,
    });
    expect(countOf(zh.claim, '每一份報表現在都可以一鍵匯出成乾淨的檔案')).toEqual({
      count: 20,
      limit: 15,
      unit: 'characters',
      over: true,
    });
    expect(lineProblem(zh.claim, '每一份報表現在都可以一鍵匯出成乾淨的檔案')).toEqual({
      kind: 'claim_chars',
      limit: 15,
    });
    // The other lines count characters without whitespace against their scene's limit.
    expect(countOf(model.cta, 'Try the CSV export')).toEqual({
      count: 15,
      limit: 42,
      unit: 'characters',
      over: false,
    });
  });

  it('puts each red flag on its line', () => {
    const flags = [
      { field: 'claim', text: '3x', reason: 'unverified_number' as const },
      { field: 'cta.label', text: 'faster', reason: 'comparative' as const },
      {
        output: 'storyboard',
        field: 'scenes.chapter-1.captions.en',
        text: '3x',
        reason: 'unverified_number' as const,
      },
      {
        output: 'storyboard',
        field: 'scenes.claim.captions.en',
        text: 'Rival',
        reason: 'competitor_name' as const,
      },
    ];
    expect(flags.map((flag) => lineOfFlag(flag, sceneText))).toEqual([
      'claim',
      'cta',
      'scenes.chapter-1.captions',
      'claim',
    ]);
    expect(
      flagsByLine(flags, sceneText)
        .get('claim')
        ?.map((flag) => flag.text),
    ).toEqual(['3x', 'Rival']);
  });

  it('sends only changed lines the server would take, in the primary locale', () => {
    const model = previewModel(brief, sceneText);
    const drafts = new Map([
      ['claim', ''],
      ['cta', 'Try it now'],
      ['scenes.chapter-1.captions', 'x'.repeat(40)],
      ['scenes.showcase-1.captions', ''],
      ['scenes.intro.subtitle', 'One click to CSV'],
    ]);
    expect(editsOf(model, drafts)).toEqual({
      cta: 'Try it now',
      scenes: { 'showcase-1': { captions: { en: '' } } },
    });
  });

  it('maps the run onto the 4 steps, with the preview as the user’s turn', () => {
    expect(workProgress({ state: 'running', step: 'ingest.upload' })).toMatchObject({
      current: 0,
      yourTurn: false,
    });
    expect(workProgress({ state: 'running', step: 'brief' })).toMatchObject({ current: 1 });
    const preview = { state: 'counting' } as never;
    expect(workProgress({ state: 'running', step: 'previewing', preview })).toMatchObject({
      current: 1,
      yourTurn: true,
    });
    expect(workProgress({ state: 'running', step: 'storyboard' })).toMatchObject({ current: 2 });
    expect(workProgress({ state: 'running', step: 'copy' })).toMatchObject({ current: 3 });
    expect(workProgress({ state: 'done', step: 'render' })).toMatchObject({
      current: 4,
      percent: 100,
    });
  });
});
