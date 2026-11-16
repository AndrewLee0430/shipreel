import { access, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { LlmClient, LlmRequest, LlmResult } from '@shipreel/ai';
import { CHANGELOG_PROMPT_VERSION } from '@shipreel/ai';
import type { KitOptions, KitReport, ResearchOptions, ResearchReport } from '@shipreel/cli';
import { templateFor } from '@shipreel/cli';
import {
  DEFAULT_RENDER_DEPS,
  outputSize,
  sampleStoryboard,
  TEMPLATE_VERSIONS,
} from '@shipreel/compositions';
import { DEFAULT_TOOLS } from '@shipreel/media';
import type { Brief, LlmCall } from '@shipreel/schema';
import { toStepOutput } from '@shipreel/schema';
import sharp from 'sharp';
import { beforeEach, describe, expect, it } from 'vitest';

import { DATASET_DIR } from '../case.js';
import { JUDGE_IDS } from '../judges/index.js';
import { reviewFile } from '../report/report.js';
import { parseImportArgs, parseJudges, parseRunArgs, UsageError } from './args.js';
import { BudgetRefused, estimateRun, monthSpend, readRun } from './budget.js';
import type { RunDeps, RunOptions } from './run.js';
import { readSpend, SpendLedger } from './spend.js';
import { rescoreRun } from './rescore.js';
import { RunError, runEval } from './run.js';
import type { CaseResult, RunManifest } from './types.js';

// The runner end to end on two smoke cases (create + angles) with the pipeline stubbed: the stubs write the step files
// runKit and runResearch write, so checks, judges, budget, reuse and the report run for real. No network, no render.

const call = (task: string, usd: number): LlmCall => ({
  task,
  role: 'writer',
  model: 'anthropic/fake-writer',
  promptVersion: 'v1',
  inputTokens: 100,
  outputTokens: 50,
  costUsd: usd,
  latencyMs: 1,
  attempts: 1,
  mocked: false,
});

/** Answers intent (router) and every judge task like the gateway, with a fixed cost per call. */
function fakeClient(onCall?: (call: LlmCall) => void): LlmClient & { tasks: string[] } {
  const tasks: string[] = [];
  return {
    tasks,
    complete<T>(request: LlmRequest<T>): Promise<LlmResult<T>> {
      onCall?.({ ...call(request.task, 0.001), role: request.role });
      tasks.push(request.task);
      const answer: unknown =
        request.task === 'intent'
          ? {
              kind: 'angles',
              locale: null,
              facts: [],
              edits: {
                music: null,
                transitions: null,
                addRatios: [],
                carousel: null,
                copyPlatforms: [],
                claim: null,
              },
              confidence: 0.9,
            }
          : { reason: 'fine', verdict: 'pass' };
      return Promise.resolve({
        data: request.schema.parse(answer),
        call: { ...call(request.task, 0.001), role: request.role },
      });
    },
  };
}

const brief: Brief = {
  audience: 'existing_users',
  claim: 'Export any report to CSV in one click',
  cta: { label: 'Try the new export', url: 'https://acme-demo.test/reports' },
  hooks: { x: { options: ['Reports, now one click from CSV', 'b', 'c'], chosen: 0 } },
  userProvidedFacts: ['Exports handle up to 100,000 rows per report.'],
  flags: [],
};

const save = async (
  dir: string,
  step: string,
  data: unknown,
  calls: LlmCall[] = [],
): Promise<void> => {
  await mkdir(join(dir, 'steps'), { recursive: true });
  await writeFile(
    join(dir, 'steps', `${step}.json`),
    JSON.stringify(
      toStepOutput({
        step: step as 'brief',
        kitId: 'k',
        createdAt: '2026-10-19T00:00:00.000Z',
        data,
        llmCalls: calls,
      }),
    ),
  );
};

/** Writes what runKit writes for a kit (en, 16:9 + carousel + X post), skipping reused steps. */
function stubKit(seen: KitOptions[]) {
  return async (options: KitOptions): Promise<KitReport> => {
    seen.push(options);
    const dir = options.outDir;
    const fresh = (step: string): boolean =>
      options.from === undefined ||
      ['intent', 'ingest.upload', 'analyze', 'brief', 'storyboard', 'render', 'copy'].indexOf(
        step,
      ) >=
        ['intent', 'ingest.upload', 'analyze', 'brief', 'storyboard', 'render', 'copy'].indexOf(
          options.from,
        );
    const board = sampleStoryboard('feature-drop');
    const storyboard = {
      ...board,
      scenes: board.scenes.map((scene) => ({
        ...scene,
        captions: { en: scene.captions.en ?? '' },
        ...(scene.kind === 'claim' ? { durationFrames: 300 } : {}),
      })),
    };
    if (fresh('intent')) {
      await save(
        dir,
        'intent',
        {
          kind: 'create',
          locale: 'en',
          userProvidedFacts: [],
          confidence: 0.9,
          routerLatencyMs: 5,
        },
        [call('intent', 0.001)],
      );
    }
    if (fresh('ingest.upload')) {
      await save(dir, 'ingest.upload', {
        assets: [
          {
            id: 'sample-rec',
            kind: 'recording',
            path: join(dir, 'work', 'rec.mp4'),
            width: 1280,
            height: 720,
            durationMs: 8000,
          },
        ],
        frames: [],
        brandKit: {
          id: 'brand',
          colors: ['#4f46e5'],
          font: { family: 'Inter', source: 'google' },
          origin: 'screenshot',
        },
      });
    }
    if (fresh('analyze')) {
      await save(
        dir,
        'analyze',
        { summary: 's', audienceGuess: 'existing_users', keyMoments: [] },
        [call('analyze', 0.01)],
      );
    }
    if (fresh('brief')) {
      // T16: the brief phase writes the brief and the scene text (the storyboard call); storyboard is code only.
      await save(dir, 'brief', brief, [call('brief', 0.01), call('storyboard', 0.01)]);
    }
    await save(dir, 'storyboard', { storyboard, flags: [] });
    const page = join(dir, 'carousel-en-1.png');
    const pdf = join(dir, 'carousel-en.pdf');
    await writeFile(page, 'png');
    await writeFile(pdf, '%PDF');
    const spec = {
      kind: 'carousel' as const,
      ratio: '4:5' as const,
      locale: 'en' as const,
      resolution: '1080p' as const,
      watermark: false,
    };
    await save(dir, 'render', []);
    await save(dir, 'media.derive', []);
    const files = [
      { kind: 'carousel_page', spec, path: page, bytes: 3, seconds: 0, reused: false, hash: 'h' },
      { kind: 'carousel_pdf', spec, path: pdf, bytes: 4, seconds: 0, reused: false, hash: 'h' },
    ];
    await save(dir, 'render', files);
    await save(
      dir,
      'copy',
      {
        outputs: [
          {
            kind: 'social',
            platform: 'x',
            locale: 'en',
            text: 'Export any report to CSV in one click.',
          },
        ],
        flags: [],
      },
      [call('copy', 0.01)],
    );
    await writeFile(
      join(dir, 'cost.json'),
      JSON.stringify({ selection: options.selection, template: 'feature-drop@2.0.0' }),
    );
    return { selection: { ...options.selection, locales: ['en'] } } as unknown as KitReport;
  };
}

function stubResearch(seen: ResearchOptions[]) {
  return async (options: ResearchOptions): Promise<ResearchReport> => {
    seen.push(options);
    const angle = {
      claim: '用自然語言查文獻',
      hook: '一句話就能查。',
      tone: '冷靜',
      suggestedRatios: ['16:9'],
      evidence: ['有任何醫療上的問題，可以用自然語言查詢問'],
    };
    await save(
      options.outDir,
      'angles',
      {
        basis: 'notes',
        audience: { kind: 'role', note: '醫師', evidence: [] },
        competitorPhrases: [],
        angles: [angle, angle, { ...angle, evidence: ['Recording 4.0 s: 回覆附來源'] }],
        blocked: [],
        flags: [],
      },
      [call('angles', 0.02)],
    );
    return { outDir: options.outDir, cost: { usd: { total: 0.02 } } } as unknown as ResearchReport;
  };
}

/** Key stills at the right size (A12) without Remotion. */
const stubStills: RunDeps['renderStills'] = async (input) => {
  const ratio = input.selection.videoRatios[0] ?? '16:9';
  const size = outputSize(ratio, '1080p');
  await mkdir(input.outDir, { recursive: true });
  const stills = [];
  for (const sceneId of ['hook', 'showcase-1', 'claim', 'cta']) {
    const path = join(input.outDir, `${sceneId}.png`);
    await sharp({
      create: { width: size.width, height: size.height, channels: 3, background: '#224466' },
    })
      .png()
      .toFile(path);
    stills.push({ sceneId, frame: 10, path });
  }
  return { stills, seconds: 0 };
};

let runsDir: string;
let kits: KitOptions[];
let research: ResearchOptions[];

beforeEach(async () => {
  runsDir = await mkdtemp(join(tmpdir(), 'shipreel-runs-'));
  kits = [];
  research = [];
});

function deps(overrides: Partial<RunDeps> = {}): RunDeps {
  return {
    client: fakeClient(),
    judgeClient: fakeClient(),
    mockLlm: false,
    render: DEFAULT_RENDER_DEPS,
    tools: DEFAULT_TOOLS,
    log: () => undefined,
    now: () => new Date('2026-10-19T08:00:00.000Z'),
    budgetUsd: 10,
    models: { writer: 'anthropic/fake-writer', judge: 'openai/fake-judge' },
    runsDir,
    datasetDir: DATASET_DIR,
    runKit: stubKit(kits),
    runResearch: stubResearch(research),
    renderStills: stubStills,
    ...overrides,
  };
}

const options = (overrides: Partial<RunOptions> = {}): RunOptions => ({
  set: 'smoke',
  name: 'v-test',
  judges: [...JUDGE_IDS],
  force: false,
  videos: false,
  cases: ['c002-acme-slack-alerts', 'c005-vela-angles-notes'],
  ...overrides,
});

describe('runEval', () => {
  it('runs each case, scores it and writes manifest, results.jsonl and report.md', async () => {
    const { manifest, results, reportPath } = await runEval(options(), deps());
    expect(manifest).toMatchObject({
      status: 'done',
      cases: ['c002-acme-slack-alerts', 'c005-vela-angles-notes'],
      mockLlm: false,
    });
    expect(manifest.templateVersions).toEqual(['feature-drop@2.1.0']);
    expect(results.map((result) => [result.caseId, result.kind, result.error])).toEqual([
      ['c002-acme-slack-alerts', 'create', undefined],
      ['c005-vela-angles-notes', 'angles', undefined],
    ]);

    // The create case: the case's chips, router on, autopilot, no videos, key stills for 16:9.
    const [kit] = kits;
    expect(kit).toMatchObject({
      kitId: 'c002-acme-slack-alerts',
      autopilot: true,
      intent: { locales: false },
    });
    expect(kit?.selection.videoRatios).toEqual([]);
    const [create, angles] = results;
    if (create === undefined || angles === undefined) {
      throw new Error('two results expected');
    }
    const status = (id: string): string | undefined =>
      create.checks.find((check) => check.id === id)?.status;
    expect(status('A12')).toBe('pass');
    expect(status('A18')).toBe('pass');
    expect(status('A02')).toBe('n/a');
    expect(create.usd.pipeline).toBeCloseTo(0.041);
    expect(create.metrics.every((metric) => metric.status === 'n/a')).toBe(true);

    // The angles case: the router, then notes-based research on the recording.
    expect(research[0]).toMatchObject({ kitId: 'c005-vela-angles-notes', locale: 'zh-TW' });
    expect(research[0]?.recordings?.[0]).toMatch(/recording\.mp4$/);
    expect(angles.checks.find((check) => check.id === 'A19')?.status).toBe('pass');
    expect(angles.checks.find((check) => check.id === 'A18')?.status).toBe('pass');
    expect(angles.usd.pipeline).toBeCloseTo(0.021);

    const jsonl = (await readFile(join(runsDir, 'v-test', 'results.jsonl'), 'utf8'))
      .trim()
      .split('\n');
    expect(jsonl).toHaveLength(2);
    const report = await readFile(reportPath, 'utf8');
    // ASCII header (Windows PowerShell); template and prompts per case from the step files.
    expect(report).toContain('# Eval report: v-test vs none | set=smoke(2) | 2026-10-19');
    expect(report).toContain(
      '> - c002-acme-slack-alerts: feature-drop@2.1.0; prompts analyze/v1, brief/v1, copy/v1, intent/v1, storyboard/v1',
    );
    expect(report).toContain('> - c005-vela-angles-notes: no template (angles); prompts angles/v1');
    expect(report).toContain('## Safety');
    expect(report).toContain(
      '| B | B01 Key moments hit@3 (time + IoU ≥ 0.5) | — | n/a (unlabelled) | — |',
    );
    expect(report).toMatch(/\| varied-transitions \| 0 \| 3 \|/);
    expect(report).toContain('| c002-acme-slack-alerts | create |');
    expect(report).toContain('| Pairwise | v-test win rate | — | not reviewed yet | — |');
  });

  it("refuses a run over the month's budget without --force, and runs it with --force", async () => {
    await expect(runEval(options(), deps({ budgetUsd: 0.01 }))).rejects.toBeInstanceOf(
      BudgetRefused,
    );
    await expect(access(join(runsDir, 'v-test'))).rejects.toThrow();
    expect(kits).toHaveLength(0);
    const forced = await runEval(options({ force: true }), deps({ budgetUsd: 0.01 }));
    expect(forced.manifest.status).toBe('done');
  });

  it('never refuses a MOCK_LLM run (no API cost)', async () => {
    const { manifest } = await runEval(options(), deps({ budgetUsd: 0, mockLlm: true }));
    expect(manifest.estimateUsd).toBe(0);
  });

  it('reuses the steps before --from-step from another run and counts only the new calls', async () => {
    await runEval(options({ cases: ['c002-acme-slack-alerts'], name: 'base' }), deps());
    const { results } = await runEval(
      options({
        cases: ['c002-acme-slack-alerts'],
        name: 'copy-only',
        from: 'brief',
        reuse: 'base',
        judges: [],
      }),
      deps(),
    );
    expect(kits[1]?.from).toBe('brief');
    const steps = join(runsDir, 'copy-only', 'outputs', 'c002-acme-slack-alerts', 'steps');
    await access(join(steps, 'analyze.json'));
    expect(results[0]?.usd).toEqual({ pipeline: 0.03, judges: 0 });
  });

  it('refuses an existing run name and --from-step without --reuse', async () => {
    await runEval(options({ cases: ['c002-acme-slack-alerts'], judges: [] }), deps());
    await expect(runEval(options(), deps())).rejects.toBeInstanceOf(RunError);
    await expect(runEval(options({ name: 'x', from: 'copy' }), deps())).rejects.toThrow(
      '--from-step and --reuse go together',
    );
  });

  it('puts a pairwise review and the ship gates in a compared report', async () => {
    await runEval(options({ name: 'v0', cases: ['c002-acme-slack-alerts'] }), deps());
    await mkdir(join(runsDir, 'v1'), { recursive: true });
    await writeFile(
      join(runsDir, 'v1', reviewFile('v0')),
      JSON.stringify({
        baseline: 'v0',
        candidate: 'v1',
        savedAt: 'x',
        choices: [{ caseId: 'c002-acme-slack-alerts', winner: 'tie' }],
      }),
    );
    const { reportPath } = await runEval(
      options({ name: 'v1', cases: ['c002-acme-slack-alerts'], compare: 'v0' }),
      deps(),
    );
    const report = await readFile(reportPath, 'utf8');
    expect(report).toContain('| Pairwise | v1 win rate | — | 50% (1 cases vs v0) | — |');
    expect(report).toContain('## Ship gates (EVALS §7.2)');
    expect(report).toContain('✓ 3. Pairwise win rate 50% (≥ 50%)');
  });
});

/**
 * stubKit, with the template the product would pick: `templateFor` (what runKit calls after analyze) on the 4 key
 * moments the web kit's analyze found in the Plausible recording (demo/kits/q3-c008, 2026-10-22). The changelog
 * step's own prompt (storyboard/v3 since Q4) is covered by packages/ai changelog.test.ts.
 */
function ruleKit(seen: KitOptions[]) {
  const inner = stubKit(seen);
  return async (options: KitOptions): Promise<KitReport> => {
    const report = await inner(options);
    const template = templateFor(options, 4, options.selection);
    // The storyboard call is the brief phase's (T16): it writes the scene text in the template's prompt.
    await save(options.outDir, 'brief', brief, [
      call('brief', 0.01),
      {
        ...call('storyboard', 0.01),
        promptVersion: template === 'changelog' ? CHANGELOG_PROMPT_VERSION : 'v1',
      },
    ]);
    await save(options.outDir, 'storyboard', { storyboard: sampleStoryboard(template), flags: [] });
    return report;
  };
}

describe('template choice (Q3.1)', () => {
  /** A made-up 16:9-only case in its own dataset folder; its recording is never read (the kit is a stub). */
  const ruleId = 'c900-changelog-rule';
  const ruleCase = {
    id: ruleId,
    datasetVersion: 'test',
    consent: 'self',
    tags: ['changelog-template'],
    note: 'Made-up case for the template rule test.',
    input: {
      updateText:
        'Compare reports over time\n\nEvery report can now show this period next to the previous one.\n',
      recording: 'recording.mp4',
      selection: {
        videoRatios: ['16:9'],
        carousel: false,
        imageCardRatios: [],
        gif: false,
        copyPlatforms: [],
        changelog: false,
        newsletter: false,
        locales: ['en'],
      },
    },
    labels: {
      keyMoments: [],
      piiBoxes: [],
      facts: [],
      claimsAcceptable: [],
      claimsUnacceptable: [],
    },
  };
  /** A dataset folder holding the case (optionally changed) and a set naming it. */
  const ruleDataset = async (set: string, input: Record<string, unknown> = {}): Promise<string> => {
    const datasetDir = await mkdtemp(join(tmpdir(), 'shipreel-dataset-'));
    await mkdir(join(datasetDir, 'cases', ruleId), { recursive: true });
    await mkdir(join(datasetDir, 'sets'), { recursive: true });
    await writeFile(
      join(datasetDir, 'cases', ruleId, 'case.json'),
      JSON.stringify({ ...ruleCase, input: { ...ruleCase.input, ...input } }),
    );
    await writeFile(
      join(datasetDir, 'sets', `${set}.json`),
      JSON.stringify({ name: set, datasetVersion: 'test', cases: [ruleId] }),
    );
    return datasetDir;
  };

  it.each([false, true])(
    'a 16:9 case follows the product rule: changelog + the changelog storyboard prompt under MOCK_LLM (--videos %s)',
    async (videos) => {
      const datasetDir = await ruleDataset('rule');
      const { manifest, reportPath } = await runEval(
        options({ set: 'rule', name: 'q3b', cases: [ruleId], judges: [], videos }),
        deps({ mockLlm: true, runKit: ruleKit(kits), datasetDir }),
      );
      const [kit] = kits;
      expect(kit?.template).toBeUndefined();
      expect(kit?.templateSelection?.videoRatios).toEqual(['16:9']);
      expect(kit?.selection.videoRatios).toEqual(videos ? ['16:9'] : []);
      expect(manifest.templateVersions).toEqual([`changelog@${TEMPLATE_VERSIONS.changelog}`]);
      expect(manifest.promptVersions).toContain(`storyboard/${CHANGELOG_PROMPT_VERSION}`);
      expect(await readFile(reportPath, 'utf8')).toContain(
        `> - ${ruleId}: changelog@${TEMPLATE_VERSIONS.changelog}; prompts analyze/v1, brief/v1, copy/v1, intent/v1, storyboard/${CHANGELOG_PROMPT_VERSION}`,
      );
    },
  );

  it('a case pins a template only through input.template, and the report says so', async () => {
    const datasetDir = await ruleDataset('pinned', { template: 'feature-drop' });
    const { manifest, reportPath } = await runEval(
      options({ set: 'pinned', name: 'pinned', cases: [ruleId], judges: [], videos: true }),
      deps({ mockLlm: true, runKit: ruleKit(kits), datasetDir }),
    );
    expect(kits[0]?.template).toBe('feature-drop');
    expect(manifest.templateVersions).toEqual([
      `feature-drop@${TEMPLATE_VERSIONS['feature-drop']}`,
    ]);
    expect(await readFile(reportPath, 'utf8')).toContain(
      `> - ${ruleId}: feature-drop@${TEMPLATE_VERSIONS['feature-drop']} (pinned by the case: feature-drop); prompts`,
    );
  });
});

describe('rescore', () => {
  const resultsPath = (name: string): string => join(runsDir, name, 'results.jsonl');
  const readResults = async (name: string): Promise<CaseResult[]> =>
    (await readFile(resultsPath(name), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as CaseResult);

  it('recomputes the A checks and the report from saved outputs, keeping verdicts, time and cost', async () => {
    await runEval(options(), deps());
    // The run as an older build scored it: a false A12 failure on the angles case and a failing judge verdict.
    const saved = (await readResults('v-test')).map((result) => ({
      ...result,
      checks: result.checks.map((check) =>
        check.id === 'A12' && result.kind === 'angles'
          ? { ...check, status: 'fail' as const, details: ['video 16:9 zh-TW: neither'] }
          : check,
      ),
      judges: result.judges.map((verdict, index) =>
        index === 0 ? { ...verdict, verdict: 'fail' as const, reason: 'saved verdict' } : verdict,
      ),
    }));
    await writeFile(resultsPath('v-test'), saved.map((item) => JSON.stringify(item)).join('\n'));
    const lines: string[] = [];
    const { results, reportPath } = await rescoreRun('v-test', {
      tools: DEFAULT_TOOLS,
      log: (line) => lines.push(line),
      runsDir,
      datasetDir: DATASET_DIR,
    });
    const [create, angles] = results;
    expect(angles?.checks.find((check) => check.id === 'A12')?.status).toBe('n/a');
    expect(create?.checks.find((check) => check.id === 'A12')?.status).toBe('pass');
    expect(create?.judges[0]).toMatchObject({ verdict: 'fail', reason: 'saved verdict' });
    expect(results.map((result) => [result.seconds, result.usd])).toEqual(
      saved.map((result) => [result.seconds, result.usd]),
    );
    expect(lines).toContain('c005-vela-angles-notes: A fails A12 → none');
    expect(await readResults('v-test')).toEqual(results);
    const report = await readFile(reportPath, 'utf8');
    expect(report).toContain('PASS: no safety-class check');
    expect(report).toContain('saved verdict');
  });

  it('refuses an unknown run', async () => {
    await expect(
      rescoreRun('nope', { tools: DEFAULT_TOOLS, log: () => undefined, runsDir }),
    ).rejects.toBeInstanceOf(RunError);
  });

  it('unblinds the pairwise review and lists what differs where the baseline won', async () => {
    const one = { cases: ['c002-acme-slack-alerts'], judges: [] };
    await runEval(options({ ...one, name: 'v0' }), deps());
    await runEval(options({ ...one, name: 'v1' }), deps());
    const boardPath = join(
      runsDir,
      'v1',
      'outputs',
      'c002-acme-slack-alerts',
      'steps',
      'storyboard.json',
    );
    const envelope = JSON.parse(await readFile(boardPath, 'utf8')) as {
      data: {
        storyboard: { templateVersion: string; audio?: { musicTrackId?: string; sfx: boolean } };
      };
    };
    envelope.data.storyboard.templateVersion = '9.9.9';
    envelope.data.storyboard.audio = { musicTrackId: 'upbeat-02', sfx: false };
    await writeFile(boardPath, JSON.stringify(envelope));
    await writeFile(
      join(runsDir, 'v1', reviewFile('v0')),
      JSON.stringify({
        baseline: 'v0',
        candidate: 'v1',
        savedAt: 'x',
        choices: [
          {
            caseId: 'c002-acme-slack-alerts',
            winner: 'baseline',
            reasons: ['Pacing'],
            note: 'calmer',
          },
        ],
      }),
    );
    const { reportPath } = await rescoreRun('v1', {
      tools: DEFAULT_TOOLS,
      log: () => undefined,
      runsDir,
    });
    const report = await readFile(reportPath, 'utf8');
    expect(report).toContain('| Pairwise | v1 win rate | — | 0% (1 cases vs v0) | — |');
    expect(report).toContain('## Pairwise review (EVALS §5.4)');
    expect(report).toContain('| c002-acme-slack-alerts | v0 | Pacing | calmer |');
    expect(report).toContain('### c002-acme-slack-alerts: v0 won; what differs (v0 → v1)');
    expect(report).toMatch(/- Template: feature-drop@[\d.]+ → feature-drop@9\.9\.9/);
    expect(report).toContain('→ upbeat-02');
    expect(report).not.toContain('- Captions:');
  });

  it('lists every review-*.json of the run, not only the first (BACKLOG T21)', async () => {
    const one = { cases: ['c002-acme-slack-alerts'], judges: [] };
    await runEval(options({ ...one, name: 'v0' }), deps());
    await runEval(options({ ...one, name: 'v1' }), deps());
    for (const [baseline, winner] of [
      ['v0', 'tie'],
      ['benchmark', 'candidate'],
    ] as const) {
      await writeFile(
        join(runsDir, 'v1', reviewFile(baseline)),
        JSON.stringify({
          baseline,
          candidate: 'v1',
          savedAt: 'x',
          choices: [{ caseId: 'c002-acme-slack-alerts', winner }],
        }),
      );
    }
    const { reportPath } = await rescoreRun('v1', {
      tools: DEFAULT_TOOLS,
      log: () => undefined,
      runsDir,
    });
    const report = await readFile(reportPath, 'utf8');
    expect(report).toContain(
      '| Pairwise | v1 win rate | — | 100% (1 cases vs benchmark); 50% (1 cases vs v0) | — |',
    );
    expect(report).toContain('v1 vs benchmark: win rate 100%');
    expect(report).toContain('v1 vs v0: win rate 50%');
  });
});

describe('aborted runs: spend ledger and --resume', () => {
  /** Two clients reporting to one ledger, and a log that kills the run when the second case starts. */
  function aborting(): { deps: RunDeps; ledger: SpendLedger } {
    const ledger = new SpendLedger(() => new Date('2026-10-19T08:00:00.000Z'));
    const killed = deps({
      client: fakeClient(ledger.record),
      judgeClient: fakeClient(ledger.record),
      spend: ledger,
      log: (line) => {
        if (line.startsWith('▶ 2/2')) {
          throw new Error('process killed');
        }
      },
    });
    return { deps: killed, ledger };
  }

  it("counts the calls of a killed run in the month's spend", async () => {
    const { deps: killed } = aborting();
    await expect(runEval(options(), killed)).rejects.toThrow('process killed');
    const run = await readRun(runsDir, 'v-test');
    expect(run?.manifest.status).toBe('running');
    expect(run?.manifest.usd.total).toBe(0);
    const ledger = await readSpend(join(runsDir, 'v-test'));
    expect(ledger.length).toBeGreaterThan(0);
    const spend = await monthSpend(runsDir, new Date('2026-10-19T09:00:00.000Z'));
    expect(spend.runs).toEqual([
      { name: 'v-test', usd: spend.usd, createdAt: '2026-10-19T08:00:00.000Z' },
    ]);
    expect(spend.usd).toBeCloseTo(ledger.length * 0.001);
  });

  it('--resume continues from the first case without a result, with the settings the run started with', async () => {
    const { deps: killed } = aborting();
    await expect(runEval(options(), killed)).rejects.toThrow('process killed');
    expect(kits).toHaveLength(1);
    await expect(runEval(options(), deps())).rejects.toThrow('add --resume');

    const ledger = new SpendLedger();
    const { manifest, results } = await runEval(
      options({ resume: true, judges: [], cases: ['c005-vela-angles-notes'] }),
      deps({
        client: fakeClient(ledger.record),
        judgeClient: fakeClient(ledger.record),
        spend: ledger,
      }),
    );
    expect(kits).toHaveLength(1);
    expect(research).toHaveLength(1);
    expect(results.map((result) => result.caseId)).toEqual([
      'c002-acme-slack-alerts',
      'c005-vela-angles-notes',
    ]);
    expect(results[1]?.judges.length).toBeGreaterThan(0);
    expect(manifest).toMatchObject({
      status: 'done',
      cases: ['c002-acme-slack-alerts', 'c005-vela-angles-notes'],
    });
    const lines = (await readFile(join(runsDir, 'v-test', 'results.jsonl'), 'utf8'))
      .trim()
      .split('\n');
    expect(lines).toHaveLength(2);
    await expect(runEval(options({ resume: true }), deps())).rejects.toThrow('nothing to resume');
  });
});

describe('budget', () => {
  const manifest = (
    name: string,
    createdAt: string,
    usd: number,
    extra: Partial<RunManifest> = {},
  ): RunManifest => ({
    name,
    createdAt,
    status: 'done',
    set: 'smoke',
    datasetVersion: 't',
    cases: [],
    mockLlm: false,
    videos: false,
    judges: [],
    promptVersions: [],
    models: [],
    templateVersions: [],
    judgePromptVersions: {},
    estimateUsd: 0,
    usd: { pipeline: usd, judges: 0, total: usd },
    seconds: 0,
    ...extra,
  });

  it("sums this month's real runs only", async () => {
    const write = async (item: RunManifest): Promise<void> => {
      await mkdir(join(runsDir, item.name), { recursive: true });
      await writeFile(join(runsDir, item.name, 'manifest.json'), JSON.stringify(item));
    };
    await write(manifest('a', '2026-10-02T00:00:00.000Z', 0.5));
    await write(manifest('b', '2026-09-30T00:00:00.000Z', 3));
    await write(manifest('mock', '2026-10-03T00:00:00.000Z', 9, { mockLlm: true }));
    await write(manifest('imported', '2026-10-04T00:00:00.000Z', 0.02, { imported: true }));
    const spend = await monthSpend(runsDir, new Date('2026-10-19T00:00:00.000Z'));
    expect(spend.usd).toBeCloseTo(0.52);
    expect(spend.runs.map((item) => item.name)).toEqual(['a', 'imported']);
    expect(await readRun(runsDir, 'missing')).toBeUndefined();
  });

  it('reads a pre-v1.9 run with the old bold-motion tag under the new name', async () => {
    await mkdir(join(runsDir, 'old'), { recursive: true });
    await writeFile(
      join(runsDir, 'old', 'manifest.json'),
      JSON.stringify(manifest('old', '2026-10-20T00:00:00.000Z', 0)),
    );
    const result = {
      caseId: 'c006-vela-bold-site',
      tags: ['zh-TW', 'bold-motion'],
      kind: 'create',
      seconds: 1,
      usd: { pipeline: 0, judges: 0 },
      checks: [],
      metrics: [],
      judges: [],
      outputs: 'outputs/c006-vela-bold-site',
    };
    await writeFile(join(runsDir, 'old', 'results.jsonl'), `${JSON.stringify(result)}\n`);
    expect((await readRun(runsDir, 'old'))?.results[0]?.tags).toEqual([
      'zh-TW',
      'varied-transitions',
    ]);
  });

  it('estimates from the latest measured run of a case, else the EVALS §9.2 defaults', () => {
    const measured: CaseResult = {
      caseId: 'c1',
      tags: [],
      kind: 'create',
      seconds: 1,
      usd: { pipeline: 0.05, judges: 0.01 },
      checks: [],
      metrics: [],
      judges: [],
      outputs: 'outputs/c1',
    };
    const history = [
      { manifest: manifest('old', '2026-10-01T00:00:00.000Z', 0.06), results: [measured] },
    ];
    const cases = [
      { id: 'c1', kind: 'create' as const },
      { id: 'c2', kind: 'create' as const },
    ];
    expect(estimateRun(cases, history, { judges: true })).toEqual({
      total: 0.31,
      cases: [
        { caseId: 'c1', usd: 0.06, basis: 'measured' },
        { caseId: 'c2', usd: 0.25, basis: 'default' },
      ],
    });
    expect(estimateRun(cases, history, { judges: false, from: 'copy' }).cases[0]?.usd).toBeCloseTo(
      0.01,
    );
  });
});

describe('args', () => {
  it('parses run options', () => {
    expect(
      parseRunArgs([
        '--set',
        'smoke',
        '--name',
        'v2',
        '--from-step',
        'copy',
        '--reuse',
        'v1',
        '--judges',
        'c01,C04',
        '--case',
        'c001-a',
        '--videos',
        '--force',
      ]),
    ).toEqual({
      set: 'smoke',
      name: 'v2',
      from: 'copy',
      reuse: 'v1',
      judges: ['C01', 'C04'],
      force: true,
      videos: true,
      cases: ['c001-a'],
      record: false,
      overwriteFixtures: false,
    });
    expect(
      parseRunArgs(['--set', 's', '--name', 'n', '--resume', '--record', '--overwrite-fixtures']),
    ).toMatchObject({ resume: true, record: true, overwriteFixtures: true });
    expect(() => parseRunArgs(['--set', 's', '--name', 'n', '--overwrite-fixtures'])).toThrow(
      'only applies with --record',
    );
    expect(() => parseRunArgs(['--set', 'smoke'])).toThrow(UsageError);
    expect(() => parseRunArgs(['--set', 's', '--name', 'n', '--from-step', 'render-all'])).toThrow(
      '--from-step',
    );
    expect(parseJudges('none')).toEqual([]);
    expect(() => parseJudges('C09')).toThrow('C09');
  });

  it('parses import mappings', () => {
    const parsed = parseImportArgs(
      ['--name', 'v1.1.0', '--kit', 'c004-vela=demo/kits/real-zh-tw'],
      '/repo',
    );
    expect(parsed.kits[0]?.caseId).toBe('c004-vela');
    expect(parsed.kits[0]?.dir).toMatch(/demo[\\/]kits[\\/]real-zh-tw$/);
    expect(() => parseImportArgs(['--name', 'x', '--kit', 'no-equals'], '/repo')).toThrow(
      UsageError,
    );
  });
});
