import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import type { AiConfig } from '@shipreel/config';
import type { LlmCall } from '@shipreel/schema';

import type { LlmClient, LlmRequest, LlmResult } from './client.js';
import { AiError } from './client.js';
import { describeIssues } from './json-schema.js';
import type { OpenRouterOptions, RecordedFixture } from './openrouter.js';
import { createOpenRouterClient, fixturePath } from './openrouter.js';

// MOCK_LLM=true replays recorded fixtures (ARCHITECTURE §9, backend rules). Nothing touches the network.

/** Default fixture directory: packages/ai/fixtures/llm (works from src/ and dist/). */
export const DEFAULT_FIXTURES_DIR = fileURLToPath(new URL('../fixtures/llm/', import.meta.url));

export function createReplayClient(options: {
  fixturesDir: string;
  onCall?: (call: LlmCall) => void;
}): LlmClient {
  return {
    async complete<T>(request: LlmRequest<T>): Promise<LlmResult<T>> {
      const path = fixturePath(
        options.fixturesDir,
        request.task,
        request.promptVersion,
        request.role,
        request.fingerprint,
      );
      let fixture: RecordedFixture;
      try {
        fixture = JSON.parse(await readFile(path, 'utf8')) as RecordedFixture;
      } catch {
        throw new AiError(
          'mock_fixture_missing',
          `MOCK_LLM: no recorded fixture for ${request.task}/${request.promptVersion} (${path}). Record it with a real run first.`,
        );
      }
      const strict = request.schema.safeParse(fixture.response);
      // D36: a recorded reply that only breaks the strict checks replays through the request's fallback, as live.
      const fallback = strict.success ? undefined : request.fallback?.safeParse(fixture.response);
      const validated = fallback?.success === true ? fallback : strict;
      if (!validated.success) {
        throw new AiError(
          'invalid_output',
          `MOCK_LLM fixture ${path} no longer matches the schema:\n${describeIssues(validated.error)}`,
        );
      }
      const call: LlmCall = {
        task: request.task,
        role: request.role,
        model: fixture.model,
        promptVersion: request.promptVersion,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        latencyMs: 0,
        attempts: 1,
        mocked: true,
        source: 'mock',
      };
      options.onCall?.(call);
      return { data: validated.data, call };
    },
  };
}

/**
 * The client a process should use: replay when MOCK_LLM=true, otherwise OpenRouter with the configured
 * models. Extra options (record directory, call logging) are passed through.
 */
export function createLlmClient(
  config: AiConfig,
  extra: Omit<OpenRouterOptions, 'apiKey' | 'models'> & { fixturesDir?: string } = {},
): LlmClient {
  if (config.mock) {
    return createReplayClient({
      fixturesDir: extra.fixturesDir ?? DEFAULT_FIXTURES_DIR,
      ...(extra.onCall === undefined ? {} : { onCall: extra.onCall }),
    });
  }
  return createOpenRouterClient({
    ...extra,
    apiKey: config.apiKey,
    models: { ...config.models, judge: undefined },
  });
}
