import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { LlmClient, LlmRequest, LlmResult } from '@shipreel/ai';
import type { Brief, OutputSelection, SceneText } from '@shipreel/schema';
import { toStepOutput, withBriefVersion } from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import type { KitTextOptions } from './text-edits.js';
import {
  editKitText,
  planKitTextEdit,
  readBriefStep,
  saveKitTextEdit,
  switchHook,
} from './text-edits.js';

// T16: text edits and hook switches on a kit folder, as the web job and the results page make them.

const brief: Brief = {
  audience: 'existing_users',
  claim: 'Export any report to CSV',
  cta: { label: 'Try the CSV export' },
  hooks: { x: { options: ['Reports now export to CSV.', '2x faster exports.', 'CSV is here.'] } },
  userProvidedFacts: [],
  flags: [{ field: 'hooks.x.1', text: '2x', reason: 'comparative' }],
};

const limits = { en: 40, 'zh-TW': 20 };
const sceneText: SceneText = {
  templateId: 'feature-drop',
  promptVersion: 'storyboard/v1',
  variant: 'close',
  locales: ['en', 'zh-TW'],
  scenes: [
    {
      id: 'hook',
      kind: 'hook',
      durationFrames: 75,
      captions: { en: 'Exports just got easy', 'zh-TW': '匯出變簡單了' },
      limits: { captions: limits },
    },
    {
      id: 'claim',
      kind: 'claim',
      durationFrames: 90,
      captions: { en: 'Export any report to CSV', 'zh-TW': '報表一鍵匯出 CSV' },
      limits: { captions: limits },
    },
    {
      id: 'cta',
      kind: 'cta',
      durationFrames: 75,
      captions: { en: 'Try the CSV export', 'zh-TW': '試用 CSV 匯出' },
      limits: { captions: limits },
    },
  ],
  flags: [],
};

const selection: OutputSelection = {
  videoRatios: ['16:9'],
  carousel: false,
  imageCardRatios: [],
  gif: false,
  copyPlatforms: ['x'],
  changelog: false,
  newsletter: false,
  locales: ['en', 'zh-TW'],
};

const call = {
  task: 'brief',
  role: 'writer' as const,
  model: 'fake/writer',
  promptVersion: 'v1',
  inputTokens: 1,
  outputTokens: 1,
  costUsd: 0.01,
  latencyMs: 1,
  attempts: 1,
  mocked: true,
};

async function kitFolder(): Promise<KitTextOptions> {
  const outDir = await mkdtemp(join(tmpdir(), 'shipreel-text-'));
  await mkdir(join(outDir, 'steps'));
  const data = withBriefVersion(undefined, {
    version: 1,
    source: 'generated',
    createdAt: '2026-11-02T00:00:00.000Z',
    brief,
    sceneText,
    editDistance: 0,
  });
  const envelope = toStepOutput({
    step: 'brief',
    kitId: 'kit-1',
    createdAt: '2026-11-02T00:00:00.000Z',
    data,
    llmCalls: [call],
  });
  await writeFile(join(outDir, 'steps', 'brief.json'), JSON.stringify(envelope));
  return { outDir, kitId: 'kit-1', competitorUrls: [], selection };
}

/** Counts every call; answers the translate call with fixed zh-TW text. */
function counting(): LlmClient & { requests: LlmRequest<unknown>[] } {
  const requests: LlmRequest<unknown>[] = [];
  return {
    requests,
    complete<T>(request: LlmRequest<T>): Promise<LlmResult<T>> {
      requests.push(request);
      const data = request.schema.parse({
        items: [{ key: 'claim', locale: 'zh-TW', text: '每份報表都能匯出 CSV' }],
      });
      return Promise.resolve({
        data,
        call: { ...call, task: request.task, role: request.role, costUsd: 0.0002 },
      });
    },
  };
}

const now = () => new Date('2026-11-02T01:00:00.000Z');

describe('editKitText (T16)', () => {
  it('a primary edit of a multi-locale kit makes exactly one cheap call, kept with the brief step', async () => {
    const options = await kitFolder();
    const client = counting();
    const outcome = await editKitText(
      options,
      { claim: 'Every report exports to CSV' },
      { client, now },
      'preview',
    );
    expect(client.requests.map((request) => [request.task, request.role])).toEqual([
      ['translate', 'cheap'],
    ]);
    expect(outcome.calls).toHaveLength(1);
    expect(outcome.changed).toBe(true);
    const { step, calls } = await readBriefStep(options.outDir);
    expect(step.claim).toBe('Every report exports to CSV');
    expect(step.sceneText?.scenes[1]?.captions['zh-TW']).toBe('每份報表都能匯出 CSV');
    expect(step.version).toBe(2);
    expect(step.editDistance).toBeGreaterThan(0);
    expect(step.versions.map((version) => version.source)).toEqual(['generated', 'preview']);
    // The brief step's file keeps its own call and adds the translation.
    expect(calls.map((saved) => saved.task)).toEqual(['brief', 'translate']);
    const raw = JSON.parse(await readFile(join(options.outDir, 'steps', 'brief.json'), 'utf8')) as {
      promptVersions: string[];
    };
    expect(raw.promptVersions).toEqual(['brief/v1', 'translate/v1']);
  });

  it('an edit that changes nothing saves no version and makes no call', async () => {
    const options = await kitFolder();
    const client = counting();
    const outcome = await editKitText(options, { claim: brief.claim }, { client, now }, 'results');
    expect(outcome.changed).toBe(false);
    expect(client.requests).toEqual([]);
    expect((await readBriefStep(options.outDir)).step.version).toBe(1);
  });
});

describe('switchHook (D35, PRD F-4)', () => {
  it('chooses only a hook without a rule 1 or 2 flag, as a new brief version', async () => {
    const options = await kitFolder();
    await expect(switchHook(options, 'x', 1, { now })).rejects.toThrow(/cannot be chosen/);
    await expect(switchHook(options, 'linkedin', 0, { now })).rejects.toThrow(/cannot be chosen/);
    const step = await switchHook(options, 'x', 2, { now });
    expect(step.hooks.x?.chosen).toBe(2);
    expect(step.versions.at(-1)?.source).toBe('hook');
    expect((await readBriefStep(options.outDir)).step.hooks.x?.chosen).toBe(2);
  });
});

describe('planKitTextEdit / saveKitTextEdit (T44: the CLI refuses before it saves)', () => {
  it('planning writes nothing; saving the plan is the same as editKitText', async () => {
    const options = await kitFolder();
    const before = await readFile(join(options.outDir, 'steps', 'brief.json'), 'utf8');
    const client = counting();
    const plan = await planKitTextEdit(
      options,
      { claim: 'Every report exports to CSV' },
      { client },
    );
    expect(plan.result.changed).toBe(true);
    expect(plan.calls).toHaveLength(1);
    expect(await readFile(join(options.outDir, 'steps', 'brief.json'), 'utf8')).toBe(before);
    const outcome = await saveKitTextEdit(options, plan, { now }, 'results');
    expect(outcome).toMatchObject({ changed: true, rejected: [], blockers: [] });
    const { step, calls } = await readBriefStep(options.outDir);
    expect(step.version).toBe(2);
    expect(step.claim).toBe('Every report exports to CSV');
    expect(calls.map((entry) => entry.task)).toEqual(['brief', 'translate']);
  });
});
