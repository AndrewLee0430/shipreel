import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { LlmRequest } from './client.js';
import { AiError, askAll, askAlongside } from './client.js';
import { enforceAll } from './guardrails/index.js';
import type { HandoffRequest } from './handoff.js';
import { createHandoffClient, handoffFiles } from './handoff.js';
import { fingerprintHash } from './json-schema.js';

// Handoff mode (ARCHITECTURE §9.3, D48): questions go to files, answers come back through the request's schema.

const Answer = z.object({ title: z.string().min(1), score: z.int().min(0).max(10) });

function request(overrides: Partial<LlmRequest<z.infer<typeof Answer>>> = {}) {
  return {
    task: 'analyze',
    promptVersion: 'v9',
    role: 'vision',
    system: 'Describe the frame.',
    user: [
      { type: 'text', text: 'Frame 1 at 0.0 s' },
      { type: 'image', path: 'frames/f1.jpg' },
    ],
    schema: Answer,
    schemaName: 'demo',
    fingerprint: { frames: ['rec-1@0'], text: 'notes' },
    ...overrides,
  } satisfies LlmRequest<z.infer<typeof Answer>>;
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'shipreel-handoff-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const files = handoffFiles('analyze', 1);
const readRequest = async (): Promise<HandoffRequest> =>
  JSON.parse(await readFile(join(dir, files.request), 'utf8')) as HandoffRequest;
const answer = (value: unknown, fingerprint = fingerprintHash(request().fingerprint)) =>
  writeFile(join(dir, files.answer), JSON.stringify({ fingerprint, answer: value }));
const ask = (overrides: Partial<LlmRequest<z.infer<typeof Answer>>> = {}) =>
  createHandoffClient({ dir }).complete(request(overrides));

async function expectAnswerNeeded(promise: Promise<unknown>): Promise<void> {
  await expect(promise).rejects.toMatchObject({ name: 'AiError', code: 'answer_needed' });
}

describe('createHandoffClient', () => {
  it('writes the request with the schema, absolute image paths and no error when no answer exists', async () => {
    await expectAnswerNeeded(ask());
    const written = await readRequest();
    expect(written).toMatchObject({
      kind: 'shipreel.handoff.request',
      task: 'analyze',
      promptVersion: 'v9',
      role: 'vision',
      call: 1,
      attempt: 1,
      maxAttempts: 3,
      fingerprint: fingerprintHash(request().fingerprint),
      answerFile: files.answer,
      system: 'Describe the frame.',
      lastError: null,
    });
    expect(written.images).toHaveLength(1);
    expect(isAbsolute(written.images[0] ?? '')).toBe(true);
    expect(written.user[1]).toEqual({ type: 'image', path: written.images[0] });
    expect(written.responseSchema).toMatchObject({
      type: 'object',
      required: ['title', 'score'],
      additionalProperties: false,
    });
  });

  it('returns a valid answer as data, with an agent call that costs nothing', async () => {
    await answer({ title: 'Exports', score: 7 });
    const calls: unknown[] = [];
    const result = await createHandoffClient({ dir, onCall: (call) => calls.push(call) }).complete(
      request(),
    );
    expect(result.data).toEqual({ title: 'Exports', score: 7 });
    expect(result.call).toMatchObject({
      source: 'agent',
      model: 'agent',
      mocked: false,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      attempts: 1,
    });
    expect(calls).toHaveLength(1);
  });

  it('asks again with the validation error for an invalid answer, keeping the rejected one', async () => {
    await answer({ title: '', score: 11 });
    await expectAnswerNeeded(ask());
    const written = await readRequest();
    expect(written.attempt).toBe(2);
    expect(written.lastError).toContain('title');
    expect(written.lastError).toContain('score');
    const names = await readdir(dir);
    expect(names).toContain('analyze-1.answer.rejected-1.json');
    expect(names).not.toContain(files.answer);
  });

  it('fails the step after the third invalid answer (2 retries, ARCHITECTURE §9)', async () => {
    for (const attempt of [1, 2]) {
      await answer({ title: '', score: attempt });
      await expectAnswerNeeded(ask());
    }
    expect((await readRequest()).attempt).toBe(3);
    await answer({ title: '', score: 3 });
    const failed = ask();
    await expect(failed).rejects.toBeInstanceOf(AiError);
    await expect(failed).rejects.toMatchObject({ code: 'invalid_output' });
  });

  it('keeps a third answer that passes the D36 fallback', async () => {
    const fallback = z.object({ title: z.string(), score: z.int() });
    for (const attempt of [1, 2]) {
      await answer({ title: '', score: attempt });
      await expectAnswerNeeded(ask({ fallback }));
    }
    await answer({ title: '', score: 3 });
    const result = await ask({ fallback });
    expect(result.data).toEqual({ title: '', score: 3 });
    expect(result.call.attempts).toBe(3);
  });

  it('treats an answer written for other inputs as stale: never applied, asked again', async () => {
    await expectAnswerNeeded(ask());
    await answer({ title: 'Old', score: 1 }, 'not-this-request');
    await expectAnswerNeeded(ask());
    const written = await readRequest();
    expect(written.attempt).toBe(1);
    expect(written.lastError).toBeNull();
    expect(await readdir(dir)).toContain('analyze-1.answer.stale.json');
  });

  it('counts an answer that is not JSON as an invalid attempt', async () => {
    await expectAnswerNeeded(ask());
    await writeFile(join(dir, files.answer), '{ not json');
    await expectAnswerNeeded(ask());
    expect((await readRequest()).lastError).toContain('not valid JSON');
  });

  it('finds a question’s files by fingerprint, whatever order the run asks in (T42)', async () => {
    const first = createHandoffClient({ dir });
    await expectAnswerNeeded(first.complete(request({ fingerprint: 'line-a' })));
    await expectAnswerNeeded(first.complete(request({ fingerprint: 'line-b' })));
    const fingerprintB = fingerprintHash('line-b');
    await writeFile(
      join(dir, handoffFiles('analyze', 2).answer),
      JSON.stringify({ fingerprint: fingerprintB, answer: { title: 'B', score: 2 } }),
    );
    // The next run asks b first, then a new question c, then a: b keeps 2, c takes 3, a keeps 1.
    const next = createHandoffClient({ dir });
    expect((await next.complete(request({ fingerprint: 'line-b' }))).data.title).toBe('B');
    await expectAnswerNeeded(next.complete(request({ fingerprint: 'line-c' })));
    await expectAnswerNeeded(next.complete(request({ fingerprint: 'line-a' })));
    const read = async (n: number) =>
      (
        JSON.parse(
          await readFile(join(dir, handoffFiles('analyze', n).request), 'utf8'),
        ) as HandoffRequest
      ).fingerprint;
    expect([await read(1), await read(2), await read(3)]).toEqual([
      fingerprintHash('line-a'),
      fingerprintB,
      fingerprintHash('line-c'),
    ]);
  });

  it('gives a changed question a new number and leaves the old files alone', async () => {
    await expectAnswerNeeded(ask());
    await answer({ title: 'Old', score: 1 });
    await expectAnswerNeeded(ask({ fingerprint: { frames: ['rec-1@0'], text: 'new notes' } }));
    expect((await readdir(dir)).sort()).toEqual([
      'analyze-1.answer.json',
      'analyze-1.request.json',
      'analyze-2.request.json',
    ]);
  });

  it('numbers each task’s first questions in run order', async () => {
    const client = createHandoffClient({ dir });
    await expectAnswerNeeded(client.complete(request()));
    await expectAnswerNeeded(client.complete(request({ fingerprint: 'second' })));
    await expectAnswerNeeded(client.complete(request({ task: 'brief', fingerprint: 'third' })));
    expect((await readdir(dir)).sort()).toEqual([
      'analyze-1.request.json',
      'analyze-2.request.json',
      'brief-1.request.json',
    ]);
  });
});

describe('batched questions (T42)', () => {
  it('askAll asks every question before stopping once, naming them all', async () => {
    const client = createHandoffClient({ dir });
    const run = askAll(
      ['a', 'b', 'c'].map((fingerprint) => () => client.complete(request({ fingerprint }))),
    );
    await expect(run).rejects.toMatchObject({ code: 'answer_needed' });
    await expect(run).rejects.toThrow(/analyze-1.*analyze-2.*analyze-3/s);
    expect((await readdir(dir)).sort()).toEqual([
      'analyze-1.request.json',
      'analyze-2.request.json',
      'analyze-3.request.json',
    ]);
  });

  it('askAll stops at once on any other error and returns results in order otherwise', async () => {
    const order: number[] = [];
    await expect(
      askAll([
        () => Promise.reject(new AiError('http_error', 'down')),
        () => {
          order.push(2);
          return Promise.resolve(2);
        },
      ]),
    ).rejects.toMatchObject({ code: 'http_error' });
    expect(order).toEqual([]);
    expect(await askAll([() => Promise.resolve(1), () => Promise.resolve(2)])).toEqual([1, 2]);
  });

  it('askAlongside asks the side question first and stops only with the main one', async () => {
    const side = () => Promise.reject(new AiError('answer_needed', 'copy-1'));
    expect(await askAlongside(() => Promise.resolve('board'), side)).toBe('board');
    await expect(
      askAlongside(() => Promise.reject(new AiError('answer_needed', 'storyboard-1')), side),
    ).rejects.toThrow(/storyboard-1.*copy-1/s);
  });

  it('enforceAll shortens every text over its limit pass by pass, as enforceMeasure would', async () => {
    const seen: string[] = [];
    const job = (text: string, limit: number) => ({
      text,
      measureOf: (current: string) => ({
        count: current.length,
        limit,
        unit: 'characters' as const,
        ok: current.length <= limit,
      }),
      shorten: (current: string) => {
        seen.push(current);
        return Promise.resolve(current.slice(0, current.length - 2));
      },
    });
    const results = await enforceAll([job('aaaaa', 3), job('ok', 3), job('bbbbbbb', 3)]);
    expect(seen).toEqual(['aaaaa', 'bbbbbbb', 'bbbbb']);
    expect(results.map((result) => [result.text, result.passes, result.measure.ok])).toEqual([
      ['aaa', 1, true],
      ['ok', 0, true],
      ['bbb', 2, true],
    ]);
  });
});
