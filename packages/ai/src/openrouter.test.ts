import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { LlmRequest } from './client.js';
import { AiError } from './client.js';
import { createOpenRouterClient, OPENROUTER_URL, parseJsonContent } from './openrouter.js';
import { createReplayClient } from './replay.js';

const MODELS = { vision: 'v/model', writer: 'w/model', cheap: 'c/model', judge: undefined };

const AnswerSchema = z.object({ claim: z.string().min(1).max(20), words: z.int() });

function request(
  overrides: Partial<LlmRequest<z.infer<typeof AnswerSchema>>> = {},
): LlmRequest<z.infer<typeof AnswerSchema>> {
  return {
    task: 'demo',
    promptVersion: 'v1',
    role: 'writer',
    system: 'You write claims.',
    user: [{ type: 'text', text: 'Reports export to CSV.' }],
    schema: AnswerSchema,
    schemaName: 'claim',
    fingerprint: { text: 'Reports export to CSV.' },
    ...overrides,
  };
}

interface Captured {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

/** Fake fetch that replays responses in order and captures every request. */
function fakeFetch(responses: (Response | Error)[]): {
  fetchImpl: typeof fetch;
  captured: Captured[];
} {
  const captured: Captured[] = [];
  const fetchImpl: typeof fetch = (input, init) => {
    captured.push({
      url: input instanceof Request ? input.url : input.toString(),
      headers: new Headers(init?.headers),
      body: JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
        string,
        unknown
      >,
    });
    const next = responses.shift();
    if (next === undefined) {
      return Promise.reject(new Error('no more fake responses'));
    }
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  return { fetchImpl, captured };
}

function completion(
  content: string,
  usage = { prompt_tokens: 100, completion_tokens: 20, cost: 0.001 },
): Response {
  return new Response(
    JSON.stringify({
      model: 'w/model',
      provider: 'Azure',
      choices: [{ finish_reason: 'stop', message: { content } }],
      usage,
    }),
    { status: 200 },
  );
}

const noSleep = (): Promise<void> => Promise.resolve();

describe('createOpenRouterClient', () => {
  it('sends a structured-output request that denies data collection', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-ai-'));
    const image = join(dir, 'frame.jpg');
    await writeFile(image, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const { fetchImpl, captured } = fakeFetch([completion('{"claim":"Export to CSV","words":3}')]);
    const client = createOpenRouterClient({
      apiKey: 'test-key',
      models: MODELS,
      fetchImpl,
      sleep: noSleep,
    });
    const result = await client.complete(
      request({
        role: 'vision',
        user: [
          { type: 'text', text: 'Frame 0' },
          { type: 'image', path: image },
        ],
      }),
    );
    expect(result.data).toEqual({ claim: 'Export to CSV', words: 3 });
    expect(result.call).toMatchObject({
      model: 'v/model',
      role: 'vision',
      attempts: 1,
      inputTokens: 100,
      costUsd: 0.001,
      mocked: false,
    });

    const sent = captured[0];
    expect(sent?.url).toBe(OPENROUTER_URL);
    expect(sent?.headers.get('authorization')).toBe('Bearer test-key');
    expect(sent?.body).toMatchObject({
      model: 'v/model',
      provider: { data_collection: 'deny', require_parameters: true },
      usage: { include: true },
      response_format: { type: 'json_schema', json_schema: { name: 'claim', strict: true } },
    });
    const messages = sent?.body.messages as { role: string; content: unknown }[];
    expect(messages[0]).toEqual({ role: 'system', content: 'You write claims.' });
    expect(JSON.stringify(messages[1])).toContain('data:image/jpeg;base64,/9j/2Q==');
    expect(sent?.body).not.toHaveProperty('temperature');
    // No web search unless a request asks for it.
    expect(sent?.body).not.toHaveProperty('plugins');
  });

  it('adds the web search plugin only when the request asks for it (S7-W4 experiment)', async () => {
    const { fetchImpl, captured } = fakeFetch([
      completion('{"claim":"Export to CSV","words":3}', {
        prompt_tokens: 900,
        completion_tokens: 40,
        cost: 0.0125,
      }),
    ]);
    const client = createOpenRouterClient({
      apiKey: 'k',
      models: MODELS,
      fetchImpl,
      sleep: noSleep,
    });
    const result = await client.complete(
      request({ webSearch: { engine: 'exa', maxResults: 5, excludeDomains: ['acme.com'] } }),
    );
    expect(captured[0]?.body).toMatchObject({
      plugins: [{ id: 'web', engine: 'exa', max_results: 5, exclude_domains: ['acme.com'] }],
      provider: { data_collection: 'deny', require_parameters: true },
    });
    // The search is billed with the call: OpenRouter's reported cost is the call's.
    expect(result.call.costUsd).toBe(0.0125);
  });

  it('feeds validation errors back and retries at most twice, summing usage', async () => {
    const { fetchImpl, captured } = fakeFetch([
      completion('not json'),
      completion('{"claim":"A claim that is far too long for the limit","words":11}'),
      completion('{"claim":"Export to CSV","words":3}'),
    ]);
    const client = createOpenRouterClient({
      apiKey: 'k',
      models: MODELS,
      fetchImpl,
      sleep: noSleep,
    });
    const result = await client.complete(request());
    expect(result.call).toMatchObject({
      attempts: 3,
      inputTokens: 300,
      outputTokens: 60,
      costUsd: 0.003,
    });
    const third = captured[2]?.body.messages as { role: string; content: string }[];
    expect(third.at(-1)?.content).toMatch(/did not pass validation:\n- claim: /);
    expect(third.at(-3)?.content).toMatch(/not valid JSON/);
  });

  it('fails after the third invalid answer', async () => {
    const { fetchImpl } = fakeFetch([completion('{}'), completion('{}'), completion('{}')]);
    const client = createOpenRouterClient({
      apiKey: 'k',
      models: MODELS,
      fetchImpl,
      sleep: noSleep,
    });
    const error = await client.complete(request()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiError);
    expect((error as AiError).code).toBe('invalid_output');
  });

  it('keeps the last answer through the fallback when only the strict checks fail (D36), recorded as it came', async () => {
    const strict = AnswerSchema.refine((answer) => !/\d/.test(answer.claim), {
      error: 'no numbers',
    });
    const answer = '{"claim":"Export 3x faster","words":3}';
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-ai-'));
    const { fetchImpl, captured } = fakeFetch([
      completion(answer),
      completion(answer),
      completion(answer),
    ]);
    const client = createOpenRouterClient({
      apiKey: 'k',
      models: MODELS,
      fetchImpl,
      sleep: noSleep,
      recordDir: dir,
    });
    const kept = await client.complete(request({ schema: strict, fallback: AnswerSchema }));
    expect(captured).toHaveLength(3);
    expect(kept.data.claim).toBe('Export 3x faster');
    expect(kept.call.attempts).toBe(3);
    // The replay keeps it the same way; without a fallback it fails, live and replayed.
    const replay = createReplayClient({ fixturesDir: dir });
    expect(
      (await replay.complete(request({ schema: strict, fallback: AnswerSchema }))).data,
    ).toEqual(kept.data);
    await expect(replay.complete(request({ schema: strict }))).rejects.toMatchObject({
      code: 'invalid_output',
    });
    const again = fakeFetch([completion(answer), completion(answer), completion(answer)]);
    const strictOnly = createOpenRouterClient({
      apiKey: 'k',
      models: MODELS,
      fetchImpl: again.fetchImpl,
      sleep: noSleep,
    });
    await expect(strictOnly.complete(request({ schema: strict }))).rejects.toMatchObject({
      code: 'invalid_output',
    });
    // A fallback never rescues an answer that breaks the structure too.
    const broken = fakeFetch([completion('{}'), completion('{}'), completion('{}')]);
    const lenient = createOpenRouterClient({
      apiKey: 'k',
      models: MODELS,
      fetchImpl: broken.fetchImpl,
      sleep: noSleep,
    });
    await expect(
      lenient.complete(request({ schema: strict, fallback: AnswerSchema })),
    ).rejects.toMatchObject({ code: 'invalid_output' });
  });

  it('stops on a credit-limit error without retrying', async () => {
    const { fetchImpl, captured } = fakeFetch([
      new Response(JSON.stringify({ error: { code: 402, message: 'Insufficient credits' } }), {
        status: 402,
      }),
    ]);
    const client = createOpenRouterClient({
      apiKey: 'k',
      models: MODELS,
      fetchImpl,
      sleep: noSleep,
    });
    await expect(client.complete(request())).rejects.toMatchObject({ code: 'credit_limit' });
    expect(captured).toHaveLength(1);
  });

  it('retries 429, 5xx and network errors, then succeeds', async () => {
    const { fetchImpl, captured } = fakeFetch([
      new Response('busy', { status: 429 }),
      new Error('ECONNRESET'),
      completion('{"claim":"Export to CSV","words":3}'),
    ]);
    const client = createOpenRouterClient({
      apiKey: 'k',
      models: MODELS,
      fetchImpl,
      sleep: noSleep,
    });
    expect((await client.complete(request())).data.words).toBe(3);
    expect(captured).toHaveLength(3);
  });

  it('reports other HTTP errors without leaking the key', async () => {
    const { fetchImpl } = fakeFetch([
      new Response(
        JSON.stringify({
          error: { code: 400, message: 'No endpoints found matching your data policy' },
        }),
        {
          status: 400,
        },
      ),
    ]);
    const client = createOpenRouterClient({
      apiKey: 'secret-key',
      models: MODELS,
      fetchImpl,
      sleep: noSleep,
    });
    const error = (await client.complete(request()).catch((e: unknown) => e)) as AiError;
    expect(error.code).toBe('http_error');
    expect(error.message).toMatch(/data policy/);
    expect(error.message).not.toContain('secret-key');
  });

  it('refuses a role without a model', async () => {
    const client = createOpenRouterClient({
      apiKey: 'k',
      models: MODELS,
      fetchImpl: fakeFetch([]).fetchImpl,
    });
    await expect(client.complete(request({ role: 'judge' }))).rejects.toMatchObject({
      code: 'missing_model',
    });
  });
});

describe('recording and MOCK_LLM replay', () => {
  it('records a fixture and replays it without any network', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-fixtures-'));
    const { fetchImpl } = fakeFetch([completion('{"claim":"Export to CSV","words":3}')]);
    const recorder = createOpenRouterClient({
      apiKey: 'k',
      models: MODELS,
      fetchImpl,
      recordDir: dir,
      sleep: noSleep,
    });
    await recorder.complete(request());

    const replay = createReplayClient({ fixturesDir: dir });
    const replayed = await replay.complete(request());
    expect(replayed.data).toEqual({ claim: 'Export to CSV', words: 3 });
    expect(replayed.call).toMatchObject({ mocked: true, model: 'w/model', costUsd: 0 });

    await expect(
      replay.complete(request({ fingerprint: { text: 'something else' } })),
    ).rejects.toMatchObject({
      code: 'mock_fixture_missing',
    });
  });

  it('keeps an existing fixture with keepExistingFixtures and overwrites it without', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-fixtures-'));
    const record = async (claim: string, keepExistingFixtures: boolean): Promise<void> => {
      const { fetchImpl } = fakeFetch([completion(`{"claim":"${claim}","words":1}`)]);
      await createOpenRouterClient({
        apiKey: 'k',
        models: MODELS,
        fetchImpl,
        recordDir: dir,
        keepExistingFixtures,
        sleep: noSleep,
      }).complete(request());
    };
    const replayed = async (): Promise<unknown> =>
      (await createReplayClient({ fixturesDir: dir }).complete(request())).data;
    await record('First', true);
    await record('Second', true);
    expect(await replayed()).toEqual({ claim: 'First', words: 1 });
    await record('Third', false);
    expect(await replayed()).toEqual({ claim: 'Third', words: 1 });
  });
});

describe('parseJsonContent', () => {
  it('accepts plain and fenced JSON', () => {
    expect(parseJsonContent('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonContent('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(() => parseJsonContent('nope')).toThrow();
  });
});
