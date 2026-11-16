import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { LlmClient, LlmRequest } from '@shipreel/ai';
import { AiError, describeIssues } from '@shipreel/ai';
import type { LlmCall, UrlCapture } from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import { researchOptionsFromTurn } from './form';
import type { ResearchSnapshot, ResearchStore } from './research';
import { getResearch, startResearch } from './research';

// The Research job store against the real `runResearch` with fake captures and a canned writer answer.

const page = (url: string, text: string): UrlCapture => ({
  status: 'ok',
  url,
  pages: [{ url, title: 'Page', text, screenshots: { desktop: 'd', mobile: 'm', fullPage: 'f' } }],
  brand: { colors: ['#123456'], font: { family: 'Inter', source: 'google' }, origin: 'url' },
  skipped: [],
});

const answer = {
  audience: { kind: 'existing_users', note: 'Teams already on the product', evidence: [] },
  competitorPhrases: [{ url: 'https://rival.example', phrases: ['the fastest search'] }],
  angles: ['one', 'two', 'three'].map((n) => ({
    claim: `Angle ${n}`,
    hook: `Hook ${n}`,
    tone: 'calm',
    suggestedRatios: ['16:9', '4:5'],
    evidence: ['answers with sources from your own documents'],
  })),
};

const client: LlmClient = {
  complete<T>(request: LlmRequest<T>) {
    const parsed = request.schema.safeParse(answer);
    if (!parsed.success) {
      return Promise.reject(new AiError('invalid_output', describeIssues(parsed.error)));
    }
    const call: LlmCall = {
      task: request.task,
      role: request.role,
      model: 'fake/writer',
      promptVersion: request.promptVersion,
      inputTokens: 10,
      outputTokens: 5,
      costUsd: 0.001,
      latencyMs: 1,
      attempts: 1,
      mocked: false,
    };
    return Promise.resolve({ data: parsed.data, call });
  },
};

async function waitFor(id: string, store: ResearchStore): Promise<ResearchSnapshot> {
  for (let i = 0; i < 600; i += 1) {
    const job = getResearch(id, store);
    if (job?.state === 'done' || job?.state === 'failed') {
      return job;
    }
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error('research never finished');
}

describe('research job', () => {
  it('captures, writes the angles and exposes the inputs for the Quick hand-over', async () => {
    const store: ResearchStore = new Map();
    const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-web-'));
    const options = await researchOptionsFromTurn(
      { text: '', productUrl: 'vela.example', referenceUrl: 'ref.example', language: 'auto' },
      ['rival.example'],
      outRoot,
    );
    const captured: string[] = [];
    const first = startResearch(
      options,
      {
        client,
        mockLlm: false,
        capture: (url) => {
          captured.push(url);
          return Promise.resolve(
            page(
              url,
              url.includes('rival')
                ? 'the fastest search'
                : 'answers with sources from your own documents',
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
            text: 'Reference text for tone only.',
          }),
      },
      store,
    );
    expect(first.state).toBe('running');
    expect(first.inputs).toEqual({
      productUrl: 'https://vela.example',
      referenceUrl: 'https://ref.example',
      competitorUrls: ['https://rival.example'],
      locale: 'en',
    });
    const done = await waitFor(first.id, store);
    expect(done.state).toBe('done');
    expect(captured).toEqual(['https://vela.example', 'https://rival.example']);
    expect(done.angles?.angles.map((angle) => angle.claim)).toEqual([
      'Angle one',
      'Angle two',
      'Angle three',
    ]);
    expect(done.angles?.competitorPhrases[0]?.phrases).toEqual(['the fastest search']);
    expect(done.cost?.llm.calls).toBe(1);
    expect(getResearch('nope', store)).toBeUndefined();
  });

  it('fails cleanly when every page is blocked', async () => {
    const store: ResearchStore = new Map();
    const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-web-'));
    const options = await researchOptionsFromTurn(
      { text: '', productUrl: 'blocked.example', referenceUrl: '', language: 'auto' },
      [],
      outRoot,
    );
    const first = startResearch(
      options,
      {
        client,
        mockLlm: false,
        capture: (url) => Promise.resolve({ status: 'blocked', url, reason: 'challenge' }),
      },
      store,
    );
    const done = await waitFor(first.id, store);
    expect(done.state).toBe('failed');
    expect(done.error).toMatch(/blocked or unreachable/);
  });
});
