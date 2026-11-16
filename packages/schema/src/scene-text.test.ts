import { describe, expect, it } from 'vitest';

import type { Brief } from './brief.js';
import type { SceneText } from './scene-text.js';
import {
  briefOf,
  measureReading,
  parseBriefStep,
  readingLength,
  readingLimit,
  sceneLineField,
  SceneTextSchema,
  withBriefVersion,
} from './scene-text.js';

const brief: Brief = {
  audience: 'existing_users',
  claim: 'Export any report to CSV',
  cta: { label: 'Try it' },
  hooks: {},
  userProvidedFacts: [],
  flags: [],
};

const text: SceneText = {
  templateId: 'feature-drop',
  promptVersion: 'storyboard/v1',
  variant: 'close',
  locales: ['en'],
  scenes: [
    {
      id: 'hook',
      kind: 'hook',
      durationFrames: 60,
      captions: { en: 'Exports just got easy' },
      limits: { captions: { en: 34 } },
    },
  ],
  flags: [],
};

const at = '2026-11-02T00:00:00.000Z';

describe('scene text (T16)', () => {
  it('limits are the frozen length at the A09 speed, counted without whitespace', () => {
    expect(readingLimit(60, 'en')).toBe(34);
    expect(readingLimit(60, 'zh-TW')).toBe(18);
    expect(readingLength('Exports just got easy')).toBe(18);
    expect(SceneTextSchema.parse(text)).toEqual(text);
  });

  it('measureReading is the one check: a line against the A09 speed over its whole scene (S7-W1.2)', () => {
    // The founder's opening line: 38 characters in a 2 s intro, where 34 fit (17 a second).
    expect(measureReading('Export saved reports to CSV, filters intact.', 60, 'en')).toEqual({
      length: 38,
      limit: 34,
      ok: false,
    });
    expect(measureReading('Export reports CSV, filters kept', 60, 'en')).toEqual({
      length: 28,
      limit: 34,
      ok: true,
    });
    // Same verdict as A09's characters-per-second rule, at the boundary too: 34 in 2 s is 17 / s.
    expect(measureReading('x'.repeat(34), 60, 'en').ok).toBe(true);
    expect(measureReading('x'.repeat(35), 60, 'en').ok).toBe(false);
    expect(measureReading('報表一鍵匯出', 30, 'zh-TW')).toEqual({ length: 6, limit: 9, ok: true });
    expect(sceneLineField('intro', 'subtitle', 'en')).toBe('scenes.intro.subtitle.en');
  });

  it('reads a brief.json from before T16 (a plain Brief) as version 1', () => {
    const step = parseBriefStep(brief, at);
    expect(step.version).toBe(1);
    expect(step.editDistance).toBe(0);
    expect(step.sceneText).toBeUndefined();
    expect(step.versions).toEqual([
      { version: 1, source: 'generated', createdAt: at, brief, editDistance: 0 },
    ]);
    expect(briefOf(step)).toEqual(brief);
  });

  it('appends versions; the top level is the current one and a plain Brief reader still works', () => {
    const first = withBriefVersion(undefined, {
      version: 1,
      source: 'generated',
      createdAt: at,
      brief,
      sceneText: text,
      editDistance: 0,
    });
    const second = withBriefVersion(first, {
      version: 2,
      source: 'preview',
      createdAt: at,
      brief: { ...brief, claim: 'Export every report to CSV' },
      sceneText: text,
      editDistance: 0.1,
    });
    const saved = JSON.parse(JSON.stringify(second)) as unknown;
    const read = parseBriefStep(saved, at);
    expect(read.claim).toBe('Export every report to CSV');
    expect(read.version).toBe(2);
    expect(read.editDistance).toBe(0.1);
    expect(read.versions.map((version) => version.source)).toEqual(['generated', 'preview']);
    expect(read.sceneText).toEqual(text);
    expect(briefOf(read).claim).toBe('Export every report to CSV');
  });
});
