import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DEFAULT_TOOLS } from '@shipreel/media';
import { toStepOutput } from '@shipreel/schema';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { EvalCase } from '../case.js';
import { REPO_ROOT } from '../case.js';
import { reviewFile } from '../report/report.js';
import type { CaseResult, RunManifest } from '../runner/types.js';
import { calibration, candidateOnLeft } from './data.js';
import type { ReviewServer } from './server.js';
import { startReviewServer } from './server.js';
import { REVIEW_STRINGS } from './strings.js';

// The local review and label pages over HTTP: data, saving, file serving and its limits. Temp runs and a temp dataset.

const CASE = 'c950-review';
let root: string;
let server: ReviewServer | undefined;

const evalCase: EvalCase = {
  id: CASE,
  datasetVersion: 't',
  consent: 'self',
  tags: ['no-url'],
  note: 'review test case',
  input: {
    updateText: 'Scheduled reports post to Slack.',
    recording: join(REPO_ROOT, 'fixtures', 'media', 'acme-slack-alerts.webm'),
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
  labels: { keyMoments: [], piiBoxes: [], facts: [], claimsAcceptable: [], claimsUnacceptable: [] },
};

async function makeRun(name: string, claim: string): Promise<void> {
  const dir = join(root, 'runs', name);
  const out = join(dir, 'outputs', CASE);
  await mkdir(join(out, 'steps'), { recursive: true });
  const step = async (stepName: string, data: unknown): Promise<void> => {
    await writeFile(
      join(out, 'steps', `${stepName}.json`),
      JSON.stringify(
        toStepOutput({
          step: stepName as 'brief',
          kitId: CASE,
          createdAt: '2026-10-19T00:00:00.000Z',
          data,
        }),
      ),
    );
  };
  await step('ingest.upload', {
    assets: [],
    frames: [],
    brandKit: {
      id: 'b',
      colors: [],
      font: { family: 'Inter', source: 'fallback' },
      origin: 'manual',
    },
  });
  await step('brief', {
    audience: 'existing_users',
    claim,
    cta: { label: 'Connect Slack' },
    hooks: {},
    userProvidedFacts: [],
    flags: [],
  });
  await step('copy', {
    outputs: [{ kind: 'social', platform: 'x', locale: 'en', text: `${claim}.` }],
    flags: [],
  });
  const video = join(out, 'video-16x9-en-abc.mp4');
  await writeFile(video, Buffer.from('0123456789'));
  await step('render', [
    {
      kind: 'video',
      spec: { kind: 'video', ratio: '16:9', locale: 'en', resolution: '1080p', watermark: false },
      path: video,
      bytes: 10,
      seconds: 1,
      reused: false,
      hash: 'abc',
    },
  ]);
  const manifest: Partial<RunManifest> = {
    name,
    createdAt: '2026-10-19T00:00:00.000Z',
    status: 'done',
    cases: [CASE],
    mockLlm: true,
    usd: { pipeline: 0, judges: 0, total: 0 },
  };
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest));
  const result: Partial<CaseResult> = {
    caseId: CASE,
    judges: [
      {
        criterion: 'C04',
        item: 'cta',
        verdict: 'pass',
        reason: 'one action',
        promptVersion: 'v1',
        model: 'openai/judge',
      },
    ],
  };
  await writeFile(join(dir, 'results.jsonl'), `${JSON.stringify(result)}\n`);
}

async function start(mode: 'review' | 'label', runs: string[]): Promise<ReviewServer> {
  server = await startReviewServer({
    mode,
    runs,
    runsDir: join(root, 'runs'),
    datasetDir: join(root, 'dataset'),
    labelsDir: join(root, 'labels'),
    errorAnalysisDir: join(root, 'error-analysis'),
    tools: DEFAULT_TOOLS,
    now: () => new Date('2026-10-19T09:00:00.000Z'),
  });
  return server;
}

/** A GET with a chosen Host header (fetch does not let a caller set it). */
function statusWithHost(url: string, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(url, { headers: { host } }, (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end();
  });
}

const post = (base: string, path: string, body: unknown): Promise<Response> =>
  fetch(new URL(path, base), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'shipreel-review-'));
  await mkdir(join(root, 'dataset', 'cases', CASE), { recursive: true });
  await writeFile(
    join(root, 'dataset', 'cases', CASE, 'case.json'),
    `${JSON.stringify(evalCase, null, 2)}\n`,
  );
  await makeRun('v0', 'Reports post to Slack');
  await makeRun('v1', 'Scheduled reports, in your Slack channel');
});

afterEach(async () => {
  await server?.close();
  server = undefined;
});

describe('pnpm eval review', () => {
  it('serves both kits side by side without version names and saves a choice', async () => {
    const { url } = await start('review', ['v0', 'v1']);
    const html = await (await fetch(url)).text();
    expect(html).toContain(REVIEW_STRINGS.en.reviewTitle);
    expect(html).not.toContain('v0');
    const data = (await (await fetch(new URL('/api/review', url))).json()) as {
      cases: {
        caseId: string;
        left: { claim: string; videos: { url: string }[] };
        right: { claim: string };
      }[];
      summary: { reviewed: number; total: number };
    };
    expect(data.summary).toEqual({ reviewed: 0, total: 1 });
    const candidateLeft = candidateOnLeft(CASE, 'v0', 'v1');
    const [view] = data.cases;
    expect(view?.left.claim).toBe(
      candidateLeft ? 'Scheduled reports, in your Slack channel' : 'Reports post to Slack',
    );

    const saved = (await (
      await post(url, '/api/review', {
        caseId: CASE,
        pick: 'left',
        reasons: ['claim'],
        note: ' sharper ',
      })
    ).json()) as { summary: { winRate: number } };
    expect(saved.summary.winRate).toBe(candidateLeft ? 1 : 0);
    const review = JSON.parse(
      await readFile(join(root, 'runs', 'v1', reviewFile('v0')), 'utf8'),
    ) as { choices: unknown[] };
    expect(review.choices).toEqual([
      {
        caseId: CASE,
        winner: candidateLeft ? 'candidate' : 'baseline',
        reasons: ['claim'],
        note: 'sharper',
      },
    ]);

    const video = view?.left.videos[0]?.url ?? '';
    const ranged = await fetch(new URL(video, url), { headers: { range: 'bytes=2-5' } });
    expect(ranged.status).toBe(206);
    expect(await ranged.text()).toBe('2345');
  });

  it('serves only run outputs, only to localhost, and rejects bad input', async () => {
    const { url } = await start('review', ['v0', 'v1']);
    expect((await fetch(new URL(`/files/v0/${CASE}/..%2F..%2Fmanifest.json`, url))).status).toBe(
      403,
    );
    expect((await fetch(new URL('/files/other/x/a.mp4', url))).status).toBe(404);
    expect(await statusWithHost(url, 'evil.example')).toBe(403);
    expect(await statusWithHost(url, 'localhost')).toBe(200);
    expect((await post(url, '/api/review', { caseId: CASE, pick: 'up' })).status).toBe(400);
    expect((await post(url, '/api/review', { caseId: 'c999-x', pick: 'tie' })).status).toBe(400);
  });

  it('refuses a run that does not exist', async () => {
    await expect(start('review', ['v0', 'nope'])).rejects.toThrow('run "nope" not found');
  });
});

describe('pnpm eval label', () => {
  it('saves labels into the case file and keeps the rest of it', async () => {
    const { url } = await start('label', ['v1']);
    const data = (await (await fetch(new URL('/api/label', url))).json()) as {
      cases: { recording: string; judges: unknown[] }[];
    };
    expect(data.cases[0]?.recording).toBe(`/input/${CASE}`);
    const labels = {
      keyMoments: [{ startMs: 1000, endMs: 3000, box: [0.1, 0.2, 0.3, 0.2], note: 'Slack card' }],
      piiBoxes: [],
      facts: ['Scheduled reports post to Slack'],
      claimsAcceptable: [],
      claimsUnacceptable: [],
    };
    expect((await post(url, '/api/labels', { caseId: CASE, labels })).status).toBe(200);
    const saved = JSON.parse(
      await readFile(join(root, 'dataset', 'cases', CASE, 'case.json'), 'utf8'),
    ) as EvalCase;
    expect(saved.labels).toEqual(labels);
    expect(saved.input).toEqual(evalCase.input);
    expect(
      (await post(url, '/api/labels', { caseId: CASE, labels: { ...labels, facts: 'x' } })).status,
    ).toBe(400);
  });

  it('saves judge calibration labels and overall verdicts', async () => {
    const { url } = await start('label', ['v1']);
    expect(
      (
        await post(url, '/api/calibration', {
          caseId: CASE,
          criterion: 'C04',
          item: 'cta',
          agree: false,
        })
      ).status,
    ).toBe(200);
    const [row] = await calibration(join(root, 'labels'), ['C04']);
    expect(row).toEqual({ criterion: 'C04', labels: 1, agree: 0, rate: 0, trusted: false });
    const jsonl = await readFile(join(root, 'labels', 'C04.jsonl'), 'utf8');
    expect(JSON.parse(jsonl)).toMatchObject({
      run: 'v1',
      judgeVerdict: 'pass',
      human: 'fail',
      agree: false,
    });
    expect(
      (
        await post(url, '/api/calibration', {
          caseId: CASE,
          criterion: 'C01',
          item: 'claim',
          agree: true,
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await post(url, '/api/verdict', {
          caseId: CASE,
          overall: 'minor_edits',
          problems: ['CTA has no link', ' '],
        })
      ).status,
    ).toBe(200);
    const analysis = JSON.parse(
      await readFile(join(root, 'error-analysis', 'v1.json'), 'utf8'),
    ) as { cases: unknown[] };
    expect(analysis.cases).toEqual([
      {
        caseId: CASE,
        overall: 'minor_edits',
        problems: ['CTA has no link'],
        savedAt: '2026-10-19T09:00:00.000Z',
      },
    ]);
  });

  it('serves the recording and a frame of it to draw boxes on', async () => {
    const { url } = await start('label', ['v1']);
    const recording = await fetch(new URL(`/input/${CASE}`, url), {
      headers: { range: 'bytes=0-3' },
    });
    expect(recording.status).toBe(206);
    const frame = await fetch(new URL(`/frame/${CASE}?ms=1500`, url));
    expect(frame.headers.get('content-type')).toBe('image/png');
    expect((await frame.arrayBuffer()).byteLength).toBeGreaterThan(1000);
  });
});
