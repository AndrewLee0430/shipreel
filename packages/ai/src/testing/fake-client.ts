import type { LlmCall } from '@shipreel/schema';
import { readingLength } from '@shipreel/schema';

import type { LlmClient, LlmRequest, LlmResult } from '../client.js';
import { AiError } from '../client.js';
import { describeIssues } from '../json-schema.js';

/** A canned wire object, or one computed from the request (e.g. `shortenToFit`). */
export type FakeAnswer = unknown;

/**
 * Test client: answers each task with a canned wire object (or a function of the request) and validates it with the
 * request schema, exactly as the gateway does. Records every request for assertions.
 */
export function createFakeClient(
  answers: Record<string, FakeAnswer>,
): LlmClient & { requests: LlmRequest<unknown>[] } {
  const requests: LlmRequest<unknown>[] = [];
  return {
    requests,
    complete<T>(request: LlmRequest<T>): Promise<LlmResult<T>> {
      requests.push(request);
      const answer = answers[request.task];
      const wire: unknown =
        typeof answer === 'function'
          ? (answer as (request: LlmRequest<unknown>) => unknown)(request)
          : answer;
      const strict = request.schema.safeParse(wire);
      // As the gateway: a reply that only breaks the strict checks passes through the fallback (D36).
      const loose = strict.success ? undefined : request.fallback?.safeParse(wire);
      const parsed = loose?.success === true ? loose : strict;
      if (!parsed.success) {
        return Promise.reject(new AiError('invalid_output', describeIssues(parsed.error)));
      }
      const call: LlmCall = {
        task: request.task,
        role: request.role,
        model: `fake/${request.role}`,
        promptVersion: request.promptVersion,
        inputTokens: 100,
        outputTokens: 50,
        costUsd: 0.001,
        latencyMs: 5,
        attempts: 1,
        mocked: true,
      };
      return Promise.resolve({ data: parsed.data, call });
    },
  };
}

/**
 * A `shorten` answer (guardrail 3) that drops words from the end (zh-TW: characters) until the text is within the
 * request's target, counted as the reading limits count (characters without whitespace).
 */
export function shortenToFit(request: LlmRequest<unknown>): { text: string } {
  const { text, target } = request.fingerprint as { text: string; target: number };
  const latin = !/\p{Script=Han}/u.test(text);
  const join = (parts: readonly string[]): string => parts.join(latin ? ' ' : '');
  let parts = latin ? text.split(/\s+/) : Array.from(text);
  while (parts.length > 1 && readingLength(join(parts)) > target) {
    parts = parts.slice(0, -1);
  }
  return { text: join(parts) };
}
