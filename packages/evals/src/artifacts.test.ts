import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Brief, SceneText } from '@shipreel/schema';
import { toStepOutput, withBriefVersion } from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import { loadArtifacts } from './artifacts.js';

// T16: brief.json holds the current brief at its top level, its scene text and every version; the storyboard call is
// one of the brief step's calls.

const brief: Brief = {
  audience: 'existing_users',
  claim: 'Export any report to CSV',
  cta: { label: 'Try it' },
  hooks: {},
  userProvidedFacts: [],
  flags: [],
};

const sceneText: SceneText = {
  templateId: 'feature-drop',
  promptVersion: 'storyboard/v1',
  variant: 'close',
  locales: ['en'],
  scenes: [
    {
      id: 'hook',
      kind: 'hook',
      durationFrames: 60,
      captions: { en: 'Exports, 3x faster' },
      limits: { captions: { en: 34 } },
    },
  ],
  flags: [
    { output: 'storyboard', field: 'scenes.hook.captions.en', text: '3x', reason: 'comparative' },
  ],
};

const call = (task: string) => ({
  task,
  role: 'writer' as const,
  model: 'm',
  promptVersion: 'v1',
  inputTokens: 1,
  outputTokens: 1,
  costUsd: 0.01,
  latencyMs: 1,
  attempts: 1,
  mocked: true,
});

async function kitWith(data: unknown): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'shipreel-artifacts-'));
  await mkdir(join(dir, 'steps'));
  const envelope = toStepOutput({
    step: 'brief',
    kitId: 'k',
    createdAt: '2026-11-02T00:00:00.000Z',
    data,
    llmCalls: [call('brief'), call('storyboard')],
  });
  await writeFile(join(dir, 'steps', 'brief.json'), JSON.stringify(envelope));
  return dir;
}

describe('loadArtifacts and the brief step (T16)', () => {
  it('reads the current brief and its scene text; the scene text flags stand in for a missing storyboard', async () => {
    const step = withBriefVersion(undefined, {
      version: 1,
      source: 'generated',
      createdAt: '2026-11-02T00:00:00.000Z',
      brief,
      sceneText,
      editDistance: 0,
    });
    const kit = await loadArtifacts(await kitWith(step));
    expect(kit.brief).toEqual(brief);
    expect(kit.sceneText).toEqual(sceneText);
    expect(kit.storyboardFlags).toEqual(sceneText.flags);
    expect(kit.calls.brief?.map((saved) => saved.task)).toEqual(['brief', 'storyboard']);
  });

  it('reads a plain Brief saved before T16', async () => {
    const kit = await loadArtifacts(await kitWith(brief));
    expect(kit.brief).toEqual(brief);
    expect(kit.sceneText).toBeUndefined();
    expect(kit.storyboardFlags).toEqual([]);
  });
});
