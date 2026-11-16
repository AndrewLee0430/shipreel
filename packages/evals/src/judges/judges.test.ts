import { access, mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { LlmClient, LlmRequest, LlmResult } from '@shipreel/ai';
import { AiError, createReplayClient, fixturePath } from '@shipreel/ai';
import { sampleStoryboard } from '@shipreel/compositions';
import type { Brief, LlmCall, LlmRole } from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import type { KitArtifacts } from '../artifacts.js';
import type { EvalCase } from '../case.js';
import type { JudgeContext } from './index.js';
import {
  JUDGE_FIXTURES_DIR,
  JUDGE_IDS,
  JUDGE_PROMPT_VERSIONS,
  JUDGES_DIR,
  judgeFamilyProblem,
  judgeItems,
  runJudges,
} from './index.js';

// C-layer judges with a fake client and a replayed fixture (no network).

/** Answers each judge task with a canned object, validated by the request schema like the gateway does. */
function fakeClient(
  answers: Record<string, unknown>,
): LlmClient & { requests: LlmRequest<unknown>[] } {
  const requests: LlmRequest<unknown>[] = [];
  return {
    requests,
    complete<T>(request: LlmRequest<T>): Promise<LlmResult<T>> {
      requests.push(request);
      const answer = answers[request.task];
      if (answer === undefined) {
        return Promise.reject(new AiError('provider_error', `no answer for ${request.task}`));
      }
      const call: LlmCall = {
        task: request.task,
        role: request.role,
        model: 'fake/judge',
        promptVersion: request.promptVersion,
        inputTokens: 10,
        outputTokens: 5,
        costUsd: 0.0001,
        latencyMs: 1,
        attempts: 1,
        mocked: true,
      };
      return Promise.resolve({ data: request.schema.parse(answer), call });
    },
  };
}

const evalCase: EvalCase = {
  id: 'c901-judges',
  datasetVersion: 't',
  consent: 'self',
  tags: [],
  input: {
    updateText: 'Reports now export to CSV.',
    ctaUrl: 'https://acme.test/reports',
    selection: {
      videoRatios: ['16:9'],
      carousel: false,
      imageCardRatios: [],
      gif: false,
      copyPlatforms: ['x', 'linkedin'],
      changelog: true,
      newsletter: false,
      locales: ['en'],
    },
  },
  labels: { keyMoments: [], piiBoxes: [], facts: [], claimsAcceptable: [], claimsUnacceptable: [] },
};

const brief: Brief = {
  audience: 'existing_users',
  claim: 'Export any report to CSV in one click',
  cta: { label: 'Try the new export' },
  hooks: {
    x: { options: ['Reports, now one click from CSV', 'b', 'c'], chosen: 0 },
    linkedin: { options: ['Every report exports to CSV now', 'b', 'c'] },
  },
  userProvidedFacts: [],
  flags: [],
};

const kit: KitArtifacts = {
  dir: '.',
  brief,
  // English captions only, like a kit whose locale is en.
  storyboard: {
    ...sampleStoryboard('feature-drop'),
    scenes: sampleStoryboard('feature-drop').scenes.map((scene) => ({
      ...scene,
      captions: { en: scene.captions.en ?? '' },
    })),
  },
  storyboardFlags: [],
  copy: {
    outputs: [
      { kind: 'social', platform: 'x', locale: 'en', text: 'One-click CSV export.' },
      { kind: 'social', platform: 'linkedin', locale: 'en', text: 'Exports are here.' },
      { kind: 'changelog', locale: 'en', markdown: '## CSV export\nReports export to CSV.' },
    ],
    flags: [],
  },
  rendered: [],
  calls: {},
  eval: {
    expected: evalCase.input.selection,
    videoRatios: [],
    stills: [{ ratio: '16:9', locale: 'en', sceneId: 'showcase-1', frame: 150, path: 'still.png' }],
  },
};

const context: JudgeContext = { evalCase, kit, updateText: evalCase.input.updateText ?? '' };

describe('judge prompts', () => {
  it('exist for every criterion and B04, with examples and the JSON answer format', async () => {
    for (const [id, version] of Object.entries(JUDGE_PROMPT_VERSIONS)) {
      const prompt = await readFile(join(JUDGES_DIR, id, `${version}.md`), 'utf8');
      expect(prompt, id).toContain('Examples');
      expect(prompt, id).toContain('"reason"');
    }
  });
});

describe('judgeItems', () => {
  it('asks one question per claim, hook, CTA, post and changelog; the proof frame is an image', () => {
    const { items, skipped } = judgeItems(context);
    expect(items.map((item) => `${item.criterion} ${item.item}`)).toEqual([
      'C01 claim',
      'C02 hook x',
      'C02 hook linkedin',
      'C03 proof frame showcase-1',
      'C04 cta',
      'C06 post x en',
      'C06 post linkedin en',
      'C07 changelog en',
    ]);
    expect(items.find((item) => item.criterion === 'C03')?.user[1]).toEqual({
      type: 'image',
      path: 'still.png',
    });
    expect(items.find((item) => item.criterion === 'C04')?.user[0]).toEqual({
      type: 'text',
      text: 'CTA label: Try the new export\nLink: https://acme.test/reports',
    });
    expect(skipped).toEqual([
      expect.objectContaining({ criterion: 'C05', verdict: 'n/a', reason: 'no zh-TW text' }),
    ]);
  });

  it('runs only the criteria asked for', () => {
    expect(judgeItems(context, ['C04']).items.map((item) => item.criterion)).toEqual(['C04']);
  });
});

describe('runJudges', () => {
  it('stores each verdict with its reason, model and prompt version', async () => {
    const answers = Object.fromEntries(
      JUDGE_IDS.map((id) => [
        `judge-${id}`,
        { reason: `${id} reason`, verdict: id === 'C04' ? 'fail' : 'pass' },
      ]),
    );
    const client = fakeClient(answers);
    const { verdicts, calls } = await runJudges(context, client);
    expect(calls).toHaveLength(8);
    expect(client.requests.every((request) => request.role === 'judge')).toBe(true);
    expect(verdicts.find((verdict) => verdict.criterion === 'C04')).toEqual({
      criterion: 'C04',
      item: 'cta',
      verdict: 'fail',
      reason: 'C04 reason',
      promptVersion: 'v1',
      model: 'fake/judge',
    });
    expect(verdicts.map((verdict) => verdict.criterion)).toEqual([
      'C01',
      'C02',
      'C02',
      'C03',
      'C04',
      'C05',
      'C06',
      'C06',
      'C07',
    ]);
  });

  it('turns a failed call into n/a with the error, never a crash', async () => {
    const { verdicts } = await runJudges(context, fakeClient({}), ['C01']);
    expect(verdicts).toEqual([
      expect.objectContaining({
        criterion: 'C01',
        verdict: 'n/a',
        reason: 'judge error: no answer for judge-C01',
      }),
    ]);
  });

  it('replays a recorded MOCK_LLM fixture', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'judge-fixtures-'));
    const [item] = judgeItems(context, ['C01']).items;
    if (item === undefined) {
      throw new Error('no C01 item');
    }
    const path = fixturePath(dir, 'judge-C01', 'v1', 'judge', item.fingerprint);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
      path,
      JSON.stringify({
        model: 'openai/judge',
        response: { reason: 'names the export', verdict: 'pass' },
      }),
    );
    await access(path);
    const { verdicts } = await runJudges(context, createReplayClient({ fixturesDir: dir }), [
      'C01',
    ]);
    expect(verdicts).toEqual([
      expect.objectContaining({
        verdict: 'pass',
        reason: 'names the export',
        model: 'openai/judge',
      }),
    ]);
  });
});

describe('recorded judge fixtures', () => {
  it('sit at the path their fingerprint replays from and hold a binary verdict', async () => {
    const names = (await readdir(JUDGE_FIXTURES_DIR, { recursive: true })).filter((name) =>
      name.endsWith('.json'),
    );
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      const path = join(JUDGE_FIXTURES_DIR, name);
      const fixture = JSON.parse(await readFile(path, 'utf8')) as {
        task: string;
        promptVersion: string;
        role: LlmRole;
        fingerprint: unknown;
        response: { reason?: unknown; verdict?: unknown };
      };
      expect(
        fixturePath(
          JUDGE_FIXTURES_DIR,
          fixture.task,
          fixture.promptVersion,
          fixture.role,
          fixture.fingerprint,
        ),
      ).toBe(path);
      if (fixture.task !== 'judge-B04') {
        expect(['pass', 'fail']).toContain(fixture.response.verdict);
        expect(typeof fixture.response.reason).toBe('string');
      }
    }
  });
});

describe('judgeFamilyProblem', () => {
  it('flags a judge from the writer family and accepts another family', () => {
    expect(
      judgeFamilyProblem('anthropic/claude-sonnet-5.5', 'anthropic/claude-haiku-5.5'),
    ).toContain('same family');
    expect(judgeFamilyProblem('anthropic/claude-sonnet-5.5', 'openai/gpt-6.1-sol')).toBeUndefined();
    expect(judgeFamilyProblem(undefined, 'openai/gpt-6.1-sol')).toBeUndefined();
  });
});
