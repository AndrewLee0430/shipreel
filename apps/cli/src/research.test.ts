import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { LlmClient, LlmRequest } from '@shipreel/ai';
import { AiError, describeIssues } from '@shipreel/ai';
import type { LlmCall, UrlCapture } from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import { parseResearchArgs } from './args.js';
import { KitStop } from './kit.js';
import { runResearch } from './research.js';

// `pnpm cli research` with fake captures and a canned writer answer: the runner captures the product, the competitors
// (2 pages each) and the reference, calls `angles` once and writes steps/angles.json plus cost.json.

const page = (url: string, title: string, text: string): UrlCapture => ({
  status: 'ok',
  url,
  pages: [
    {
      url,
      title,
      text,
      screenshots: { desktop: 'd.png', mobile: 'm.png', fullPage: 'f.png' },
    },
  ],
  brand: {
    colors: ['#123456'],
    font: { family: 'Inter', source: 'google' },
    origin: 'url',
  },
  skipped: [],
});

const answer = {
  audience: {
    kind: 'role',
    note: 'Support teams',
    evidence: ['Built for support teams who answer the same questions every day.'],
  },
  competitorPhrases: [
    { url: 'https://rivalytics.com', phrases: ['fastest AI search'] },
    { url: 'https://blockedco.com', phrases: [] },
  ],
  angles: ['one', 'two', 'three'].map((n) => ({
    claim: `Angle ${n} claim`,
    hook: `Angle ${n} hook`,
    tone: 'calm',
    suggestedRatios: ['16:9'],
    evidence: ['get an answer with sources from your own documents'],
  })),
};

function fakeClient(): LlmClient & { requests: LlmRequest<unknown>[] } {
  const requests: LlmRequest<unknown>[] = [];
  return {
    requests,
    complete<T>(request: LlmRequest<T>) {
      requests.push(request);
      const parsed = request.schema.safeParse(answer);
      if (!parsed.success) {
        return Promise.reject(new AiError('invalid_output', describeIssues(parsed.error)));
      }
      const call: LlmCall = {
        task: request.task,
        role: request.role,
        model: 'fake/writer',
        promptVersion: request.promptVersion,
        inputTokens: 900,
        outputTokens: 300,
        costUsd: 0.012,
        latencyMs: 5,
        attempts: 1,
        mocked: false,
      };
      return Promise.resolve({ data: parsed.data, call });
    },
  };
}

describe('pnpm cli research', () => {
  it('captures product, competitors and reference, runs angles once and writes the step and cost files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-research-'));
    await writeFile(join(dir, 'notes.md'), 'We answer in under 3 seconds.\n');
    const options = parseResearchArgs(
      [
        '--url',
        'vela.example',
        '--notes',
        'notes.md',
        '--competitor',
        'rivalytics.com',
        '--competitor',
        'https://blockedco.com',
        '--reference',
        'https://ref.example',
        '--locale',
        'zh-TW',
        '--out',
        '.',
      ],
      dir,
    );
    expect(options).toMatchObject({
      kitId: 'research-vela-example',
      productUrl: 'https://vela.example',
      competitorUrls: ['https://rivalytics.com', 'https://blockedco.com'],
      referenceUrl: 'https://ref.example',
      locale: 'zh-TW',
    });
    const captured: [string, number | undefined][] = [];
    const lines: string[] = [];
    const steps: string[] = [];
    const client = fakeClient();
    const report = await runResearch(options, {
      client,
      mockLlm: false,
      log: (line) => lines.push(line),
      now: () => new Date('2026-10-15T00:00:00.000Z'),
      onStep: (step, state) => steps.push(`${step}:${state}`),
      capture: (url, outDir, extra) => {
        captured.push([url, extra?.maxPages]);
        expect(outDir.startsWith(join(dir, 'work'))).toBe(true);
        if (url === 'https://blockedco.com') {
          return Promise.resolve({
            status: 'blocked',
            url,
            reason: 'http_status',
            httpStatus: 403,
          });
        }
        if (url === 'https://rivalytics.com') {
          return Promise.resolve(
            page(url, 'Rivalytics', 'The fastest AI search for your company knowledge.'),
          );
        }
        return Promise.resolve(
          page(
            url,
            'Vela',
            'Ask a question, get an answer with sources from your own documents. Built for support teams who answer the same questions every day.',
          ),
        );
      },
      captureReference: (url) =>
        Promise.resolve({
          status: 'ok',
          url,
          title: 'Ref',
          style: {
            palette: ['#000000'],
            fontClass: 'sans',
            theme: 'light',
            radius: 'small',
            density: 'regular',
          },
          text: 'Reference wording that must not be reused anywhere in the report.',
        }),
    });
    expect(captured).toEqual([
      ['https://vela.example', undefined],
      ['https://rivalytics.com', 2],
      ['https://blockedco.com', 2],
    ]);
    expect(steps).toEqual(['ingest.url:start', 'ingest.url:done', 'angles:start', 'angles:done']);
    expect(lines).toContain('  Competitor https://blockedco.com blocked; skipped (no bypass).');
    expect(report.angles).toMatchObject({
      productUrl: 'https://vela.example',
      blocked: ['https://blockedco.com'],
      competitorPhrases: [{ url: 'https://rivalytics.com', phrases: ['fastest AI search'] }],
    });
    expect(report.angles.angles).toHaveLength(3);
    const request = client.requests[0];
    expect(request).toMatchObject({ task: 'angles', role: 'writer' });
    expect(request?.system).toContain('Traditional Chinese');
    expect(request?.system).toContain('We answer in under 3 seconds.');
    expect(
      request?.user.some((item) => item.type === 'text' && item.text.includes('Reference site')),
    ).toBe(true);
    expect((await readdir(join(dir, 'steps'))).sort()).toEqual(['angles.json']);
    const envelope = JSON.parse(await readFile(join(dir, 'steps', 'angles.json'), 'utf8')) as {
      step: string;
      kitId: string;
      promptVersions: string[];
      models: string[];
      usage: { llmCalls: { costUsd: number }[] };
    };
    expect(envelope).toMatchObject({
      step: 'angles',
      kitId: 'research-vela-example',
      promptVersions: ['angles/v1'],
      models: ['fake/writer'],
    });
    expect(envelope.usage.llmCalls[0]?.costUsd).toBe(0.012);
    expect(report.cost).toMatchObject({
      kitId: 'research-vela-example',
      mockLlm: false,
      llm: { calls: 1, inputTokens: 900, outputTokens: 300, usd: 0.012, models: ['fake/writer'] },
      usd: { llm: 0.012, total: 0.012 },
    });
    expect(Object.keys(report.cost.steps)).toEqual(['ingest.url', 'angles']);
    expect(JSON.parse(await readFile(join(dir, 'cost.json'), 'utf8'))).toEqual(report.cost);
  });

  it('stops with exit code 2 when every URL is blocked, and refuses --reference without a capture user agent', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-research-'));
    const blocked = (url: string): Promise<UrlCapture> =>
      Promise.resolve({ status: 'blocked', url, reason: 'challenge', title: 'Just a moment...' });
    const deps = {
      client: fakeClient(),
      mockLlm: false,
      log: () => undefined,
      now: () => new Date(),
      capture: blocked,
    };
    await expect(
      runResearch(parseResearchArgs(['--url', 'https://vela.example', '--out', '.'], dir), deps),
    ).rejects.toMatchObject({ name: 'KitStop', exitCode: 2 });
    const run = runResearch(
      parseResearchArgs(
        ['--url', 'https://vela.example', '--reference', 'https://ref.example', '--out', '.'],
        dir,
      ),
      { ...deps, capture: (url) => Promise.resolve(page(url, 'Vela', 'Ask a question.')) },
    );
    await expect(run).rejects.toBeInstanceOf(KitStop);
    await expect(run).rejects.toThrow(/CAPTURE_USER_AGENT/);
  });
});

describe('pnpm cli research without a website (UX3.1)', () => {
  const notes =
    'Reports now export to CSV in one click. CSV export keeps the filters you are looking at.';
  const notesAnswer = {
    audience: { kind: 'existing_users', note: 'Analysts who share reports', evidence: [] },
    competitorPhrases: [],
    angles: ['Export reports to CSV', 'Exports keep your filters', 'One click export'].map(
      (claim) => ({
        claim,
        hook: `${claim}.`,
        tone: 'plain',
        suggestedRatios: ['16:9'],
        evidence: ['CSV export keeps the filters you are looking at.'],
      }),
    ),
  };
  const notesClient = (): LlmClient & { requests: LlmRequest<unknown>[] } => {
    const requests: LlmRequest<unknown>[] = [];
    return {
      requests,
      complete<T>(request: LlmRequest<T>) {
        requests.push(request);
        const parsed = request.schema.safeParse(notesAnswer);
        if (!parsed.success) {
          return Promise.reject(new AiError('invalid_output', describeIssues(parsed.error)));
        }
        const call: LlmCall = {
          task: request.task,
          role: request.role,
          model: 'fake/writer',
          promptVersion: request.promptVersion,
          inputTokens: 1500,
          outputTokens: 400,
          costUsd: 0.01,
          latencyMs: 5,
          attempts: 1,
          mocked: false,
        };
        return Promise.resolve({ data: parsed.data, call });
      },
    };
  };
  const recording = fileURLToPath(
    new URL('../../../fixtures/media/acme-export-demo.webm', import.meta.url),
  );

  it('captures nothing and builds the angles from the notes and the frames of a recording or a kit folder', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-research-'));
    await writeFile(join(dir, 'notes.md'), `${notes}\n`);
    const options = parseResearchArgs(
      ['--notes', 'notes.md', '--recording', recording, '--out', '.'],
      dir,
    );
    expect(options).toMatchObject({ kitId: 'research-notes', recordings: [recording] });
    expect(options.productUrl).toBeUndefined();
    const lines: string[] = [];
    const steps: string[] = [];
    const client = notesClient();
    const report = await runResearch(options, {
      client,
      mockLlm: false,
      log: (line) => lines.push(line),
      now: () => new Date('2026-10-19T00:00:00.000Z'),
      onStep: (step, state) => steps.push(`${step}:${state}`),
    });
    expect(steps).toEqual(['angles:start', 'angles:done']);
    expect(report.angles).toMatchObject({ basis: 'notes', competitorPhrases: [], blocked: [] });
    expect(report.angles.productUrl).toBeUndefined();
    expect(report.angles.angles).toHaveLength(3);
    const request = client.requests[0];
    expect(request).toMatchObject({ task: 'angles', promptVersion: 'notes-v1' });
    const images = request?.user.filter((item) => item.type === 'image').length ?? 0;
    expect(images).toBeGreaterThanOrEqual(3);
    expect(
      lines.some((line) =>
        /^ {2}No website: angles from your notes and \d+ recording frames/.test(line),
      ),
    ).toBe(true);
    expect(Object.keys(report.cost.steps)).toEqual(['angles']);

    // A kit folder's saved frames (the thread's last kit) work the same way, with nothing extracted again.
    const kit = join(dir, 'kit');
    const frames = (await readdir(join(dir, 'work', 'frames'))).map((name, index) => ({
      assetId: 'rec-1',
      atMs: index * 2000,
      path: join(dir, 'work', 'frames', name),
      width: 768,
      height: 432,
      reason: 'interval',
    }));
    await mkdir(join(kit, 'steps'), { recursive: true });
    await writeFile(
      join(kit, 'steps', 'ingest.upload.json'),
      JSON.stringify({ data: { frames, brandKit: {} } }),
    );
    const again = notesClient();
    const fromKit = await runResearch(
      parseResearchArgs(['--kit', kit, '--notes', 'notes.md', '--out', 'from-kit'], dir),
      { client: again, mockLlm: false, log: () => undefined, now: () => new Date() },
    );
    expect(fromKit.angles.basis).toBe('notes');
    expect(again.requests[0]?.user.filter((item) => item.type === 'image')).toHaveLength(
      Math.min(12, frames.length),
    );
  });

  it('refuses a run with nothing to read, and --kit or --recording next to --url', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-research-'));
    expect(() => parseResearchArgs(['--out', '.'], dir)).toThrow(/--url <product url> is required/);
    expect(() => parseResearchArgs(['--url', 'vela.example', '--kit', 'k'], dir)).toThrow(
      /without a website/,
    );
    await writeFile(join(dir, 'empty.md'), '\n');
    await expect(
      runResearch(parseResearchArgs(['--notes', 'empty.md', '--out', '.'], dir), {
        client: notesClient(),
        mockLlm: false,
        log: () => undefined,
        now: () => new Date(),
      }),
    ).rejects.toThrow(/need your notes or a recording/);
  });
});
