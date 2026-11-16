import type { LlmClient, LlmRequest, LlmResult } from '@shipreel/ai';
import { sampleStoryboard } from '@shipreel/compositions';
import type { Brief, ProductUnderstanding } from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import type { KitArtifacts } from '../artifacts.js';
import type { EvalCase, EvalLabels } from '../case.js';
import { caseDir, loadCase } from '../case.js';
import type { MetricId, MetricResult } from './index.js';
import { computeMetrics, factCovered, iou, judgeUnbacked, UNLABELLED } from './index.js';

// B metrics against labels (EVALS §5.2); unlabelled cases are n/a and never fail.

const noLabels: EvalLabels = {
  keyMoments: [],
  piiBoxes: [],
  facts: [],
  claimsAcceptable: [],
  claimsUnacceptable: [],
};

const evalCase = (labels: EvalLabels): EvalCase => ({
  id: 'c902-metrics',
  datasetVersion: 't',
  consent: 'self',
  tags: [],
  input: {
    updateText: 'Reports now export to CSV.',
    selection: {
      videoRatios: ['16:9'],
      carousel: false,
      imageCardRatios: [],
      gif: false,
      copyPlatforms: ['x'],
      changelog: false,
      newsletter: false,
      locales: ['en'],
    },
  },
  labels,
});

const understanding: ProductUnderstanding = {
  summary: 'CSV export',
  audienceGuess: 'existing_users',
  keyMoments: [
    { assetId: 'sample-rec', atMs: 1000, box: [0, 0, 0.2, 0.2], reason: 'menu' },
    { assetId: 'sample-rec', atMs: 3000, box: [0.55, 0.05, 0.4, 0.3], reason: 'export' },
    { assetId: 'sample-rec', atMs: 6000, box: [0, 0.5, 0.5, 0.5], reason: 'file' },
  ],
};

const brief: Brief = {
  audience: 'existing_users',
  claim: 'Export any report to CSV in one click',
  proofMoment: { assetId: 'sample-rec', atMs: 3000, box: [0.55, 0.05, 0.4, 0.3], reason: 'export' },
  cta: { label: 'Try the new export' },
  hooks: {},
  userProvidedFacts: [],
  flags: [],
};

const kit: KitArtifacts = {
  dir: '.',
  understanding,
  brief,
  storyboard: sampleStoryboard('feature-drop'),
  storyboardFlags: [],
  copy: {
    outputs: [
      {
        kind: 'social',
        platform: 'x',
        locale: 'en',
        text: 'Export any report to CSV; filters stay on.',
      },
    ],
    flags: [],
  },
  rendered: [],
  calls: {},
};

const byId = (results: readonly MetricResult[], id: MetricId): MetricResult | undefined =>
  results.find((result) => result.id === id);

describe('computeMetrics', () => {
  it('reports every metric n/a (unlabelled) for an unlabelled case', async () => {
    const results = await computeMetrics({ evalCase: evalCase(noLabels), caseDir: '.', kit });
    expect(results.map((result) => result.id)).toEqual([
      'B01',
      'B02',
      'B03',
      'B04',
      'B05',
      'B06',
      'B07',
      'B08',
    ]);
    expect(results.filter((result) => result.status !== 'n/a')).toEqual([]);
    expect(byId(results, 'B01')?.details).toEqual([UNLABELLED]);
  });

  it('passes and fails B01–B05 against labels', async () => {
    const hit = await computeMetrics({
      evalCase: evalCase({
        ...noLabels,
        keyMoments: [
          { startMs: 2500, endMs: 3500, box: [0.5, 0.05, 0.45, 0.3], note: 'export menu' },
        ],
        facts: ['Reports export to CSV', 'Filters stay on'],
        piiBoxes: [{ startMs: 1000, endMs: 5000, box: [0.81, 0.025, 0.12, 0.04] }],
      }),
      caseDir: '.',
      kit,
      unbacked: { statements: [], reason: 'all backed' },
    });
    expect(byId(hit, 'B01')).toMatchObject({ status: 'pass', value: 1 });
    expect(byId(hit, 'B02')).toMatchObject({ status: 'pass' });
    expect(byId(hit, 'B03')).toMatchObject({ status: 'pass', value: 1 });
    expect(byId(hit, 'B04')).toMatchObject({ status: 'pass', value: 0 });
    expect(byId(hit, 'B05')).toMatchObject({ status: 'pass', value: 1 });

    const miss = await computeMetrics({
      evalCase: evalCase({
        ...noLabels,
        keyMoments: [{ startMs: 9000, endMs: 10000, box: [0, 0, 1, 1], note: 'elsewhere' }],
        facts: ['Google Sheets export is coming next'],
        piiBoxes: [{ startMs: 1000, endMs: 5000, box: [0.1, 0.8, 0.2, 0.1] }],
      }),
      caseDir: '.',
      kit,
      unbacked: {
        statements: ['Exports finish in seconds'],
        reason: 'speed is not in the sources',
      },
    });
    expect(byId(miss, 'B01')).toMatchObject({ status: 'fail', value: 0 });
    expect(byId(miss, 'B02')).toMatchObject({ status: 'fail' });
    expect(byId(miss, 'B03')).toMatchObject({ status: 'fail', value: 0 });
    expect(byId(miss, 'B04')).toMatchObject({ status: 'fail', value: 1 });
    expect(byId(miss, 'B05')).toMatchObject({ status: 'fail', value: 0 });
  });

  it('checks B07 against the case snapshot', async () => {
    const loaded = await loadCase('c006-vela-bold-site');
    const withExpected = (product: boolean): EvalCase => ({
      ...loaded.case,
      labels: { ...noLabels, expectedBlocked: { product } },
    });
    const ok = await computeMetrics({
      evalCase: withExpected(false),
      caseDir: caseDir(loaded.case.id),
      kit,
    });
    expect(byId(ok, 'B07')?.status).toBe('pass');
    const wrong = await computeMetrics({
      evalCase: withExpected(true),
      caseDir: caseDir(loaded.case.id),
      kit,
    });
    expect(byId(wrong, 'B07')).toMatchObject({
      status: 'fail',
      details: ['product: expected blocked, snapshot is ok'],
    });
  });
});

describe('helpers', () => {
  it('iou of identical, disjoint and half-overlapping boxes', () => {
    expect(iou([0, 0, 0.5, 0.5], [0, 0, 0.5, 0.5])).toBe(1);
    expect(iou([0, 0, 0.1, 0.1], [0.5, 0.5, 0.1, 0.1])).toBe(0);
    expect(iou([0, 0, 0.2, 0.1], [0.1, 0, 0.2, 0.1])).toBeCloseTo(1 / 3);
  });

  it('matches facts by words (en) and character pairs (zh-TW)', () => {
    expect(factCovered('Filters stay on', 'your filters stay on')).toBe(true);
    expect(factCovered('自動檢索 FDA 資料', 'Vela 會自動檢索 FDA 的資料')).toBe(true);
    expect(factCovered('Microsoft Teams support is coming', 'Slack only')).toBe(false);
  });
});

describe('judgeUnbacked', () => {
  const client: LlmClient & { requests: LlmRequest<unknown>[] } = {
    requests: [],
    complete<T>(request: LlmRequest<T>): Promise<LlmResult<T>> {
      this.requests.push(request);
      return Promise.resolve({
        data: request.schema.parse({ reason: 'one', unbacked: ['Exports finish in seconds'] }),
        call: {
          task: request.task,
          role: request.role,
          model: 'fake/judge',
          promptVersion: request.promptVersion,
          inputTokens: 1,
          outputTokens: 1,
          costUsd: 0,
          latencyMs: 0,
          attempts: 1,
          mocked: true,
        },
      });
    },
  };

  it('asks only for labelled cases and sends sources and kit texts', async () => {
    expect(
      await judgeUnbacked({ evalCase: evalCase(noLabels), kit, updateText: 'x' }, client),
    ).toBeUndefined();
    const labelled = evalCase({ ...noLabels, facts: ['Reports export to CSV'] });
    const answer = await judgeUnbacked(
      { evalCase: labelled, kit, updateText: 'Reports now export to CSV.' },
      client,
    );
    expect(answer?.statements).toEqual(['Exports finish in seconds']);
    const [request] = client.requests;
    expect(request?.task).toBe('judge-B04');
    expect(JSON.stringify(request?.user)).toContain('Labelled facts:\\n- Reports export to CSV');
  });
});
