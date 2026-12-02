import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

import type { LlmCall, LlmRole } from '@shipreel/schema';
import { z } from 'zod';

import type { LlmClient, LlmRequest, LlmResult, UserContent } from './client.js';
import { AiError } from './client.js';
import { describeIssues, fingerprintHash, toResponseSchema } from './json-schema.js';

// The only LLM transport (ARCHITECTURE §9, CLAUDE.md): OpenRouter chat completions with structured output,
// `provider.data_collection: "deny"` on every request, ≤ 2 validation retries with the error fed back.

export const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

export interface OpenRouterOptions {
  readonly apiKey: string;
  readonly models: Readonly<Record<LlmRole, string | undefined>>;
  readonly fetchImpl?: typeof fetch;
  /** When set, every successful call is saved as a MOCK_LLM fixture under this directory. */
  readonly recordDir?: string;
  /** With recordDir: leave a fixture that already exists untouched (evals record only what is new). */
  readonly keepExistingFixtures?: boolean;
  readonly onCall?: (call: LlmCall) => void;
  /** Schema-validation retries after the first attempt (ARCHITECTURE §9: 2). */
  readonly maxValidationRetries?: number;
  /** Retries for 429, 5xx and network errors. */
  readonly maxTransportRetries?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

const ChatResponseSchema = z.object({
  model: z.string().optional(),
  provider: z.string().optional(),
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullable().optional(),
        message: z.object({ content: z.string().nullable().optional() }),
      }),
    )
    .min(1),
  usage: z
    .object({
      prompt_tokens: z.number().optional(),
      completion_tokens: z.number().optional(),
      cost: z.number().optional(),
    })
    .optional(),
});

type ChatMessage =
  | { role: 'system' | 'assistant'; content: string }
  | {
      role: 'user';
      content:
        | string
        | ({ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } })[];
    };

const realSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

async function toParts(user: readonly UserContent[]) {
  const parts: (
    { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
  )[] = [];
  for (const item of user) {
    if (item.type === 'text') {
      parts.push({ type: 'text', text: item.text });
      continue;
    }
    const mime = extname(item.path).toLowerCase() === '.png' ? 'image/png' : 'image/jpeg';
    const data = (await readFile(item.path)).toString('base64');
    parts.push({ type: 'image_url', image_url: { url: `data:${mime};base64,${data}` } });
  }
  return parts;
}

/** Parses model output as JSON, tolerating a ```json fence. */
export function parseJsonContent(content: string): unknown {
  const trimmed = content.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return JSON.parse(fenced?.[1] ?? trimmed) as unknown;
}

export interface RecordedFixture {
  readonly task: string;
  readonly promptVersion: string;
  readonly role: LlmRole;
  readonly model: string;
  readonly fingerprint: unknown;
  readonly response: unknown;
  readonly usage: { inputTokens: number; outputTokens: number; costUsd: number; latencyMs: number };
}

export function fixturePath(
  dir: string,
  task: string,
  promptVersion: string,
  role: LlmRole,
  fingerprint: unknown,
): string {
  return join(dir, task, promptVersion, `${role}-${fingerprintHash(fingerprint)}.json`);
}

export function createOpenRouterClient(options: OpenRouterOptions): LlmClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? realSleep;
  const maxValidationRetries = options.maxValidationRetries ?? 2;
  const maxTransportRetries = options.maxTransportRetries ?? 2;

  async function post(body: Record<string, unknown>): Promise<z.infer<typeof ChatResponseSchema>> {
    for (let attempt = 0; ; attempt += 1) {
      let response: Response;
      try {
        response = await fetchImpl(OPENROUTER_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${options.apiKey}`,
            'Content-Type': 'application/json',
            'X-Title': 'ShipReel',
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(180_000),
        });
      } catch (error) {
        if (attempt < maxTransportRetries) {
          await sleep(1000 * 3 ** attempt);
          continue;
        }
        throw new AiError(
          'http_error',
          `OpenRouter request failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      const text = await response.text();
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
      const errorBody = (json as { error?: { code?: unknown; message?: unknown } } | undefined)
        ?.error;
      if (response.status === 402 || errorBody?.code === 402) {
        throw new AiError('credit_limit', 'OpenRouter reports insufficient credits (HTTP 402).');
      }
      if ((response.status === 429 || response.status >= 500) && attempt < maxTransportRetries) {
        await sleep(1000 * 3 ** attempt);
        continue;
      }
      if (!response.ok || errorBody !== undefined) {
        const message =
          typeof errorBody?.message === 'string' ? errorBody.message : text.slice(0, 300);
        throw new AiError('http_error', `OpenRouter HTTP ${String(response.status)}: ${message}`);
      }
      const parsed = ChatResponseSchema.safeParse(json);
      if (!parsed.success) {
        throw new AiError(
          'provider_error',
          `Unexpected OpenRouter response: ${text.slice(0, 300)}`,
        );
      }
      return parsed.data;
    }
  }

  return {
    async complete<T>(request: LlmRequest<T>): Promise<LlmResult<T>> {
      const model = options.models[request.role];
      if (model === undefined || model === '') {
        throw new AiError('missing_model', `No model configured for role "${request.role}".`);
      }
      const messages: ChatMessage[] = [
        { role: 'system', content: request.system },
        { role: 'user', content: await toParts(request.user) },
      ];
      const responseFormat = {
        type: 'json_schema',
        json_schema: {
          name: request.schemaName,
          strict: true,
          schema: toResponseSchema(request.schema),
        },
      };
      const started = Date.now();
      let inputTokens = 0;
      let outputTokens = 0;
      let costUsd = 0;
      let lastProblem = '';
      let lastCandidate: unknown;
      let lastContentParsed = false;
      const accept = async (
        data: T,
        candidate: unknown,
        attempt: number,
      ): Promise<LlmResult<T>> => {
        const call: LlmCall = {
          task: request.task,
          role: request.role,
          model,
          promptVersion: request.promptVersion,
          inputTokens,
          outputTokens,
          costUsd: Math.round(costUsd * 1e6) / 1e6,
          latencyMs: Date.now() - started,
          attempts: attempt,
          mocked: false,
          source: 'openrouter',
        };
        options.onCall?.(call);
        if (options.recordDir !== undefined) {
          const path = fixturePath(
            options.recordDir,
            request.task,
            request.promptVersion,
            request.role,
            request.fingerprint,
          );
          const fixture: RecordedFixture = {
            task: request.task,
            promptVersion: request.promptVersion,
            role: request.role,
            model,
            fingerprint: request.fingerprint,
            response: candidate,
            usage: {
              inputTokens,
              outputTokens,
              costUsd: call.costUsd,
              latencyMs: call.latencyMs,
            },
          };
          await mkdir(join(path, '..'), { recursive: true });
          await writeFile(path, `${JSON.stringify(fixture, null, 2)}\n`, {
            flag: options.keepExistingFixtures === true ? 'wx' : 'w',
          }).catch((error: unknown) => {
            // 'wx' fails on an existing fixture: that one stays as it is.
            if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
              throw error;
            }
          });
        }
        return { data, call };
      };
      for (let attempt = 1; attempt <= maxValidationRetries + 1; attempt += 1) {
        const body = await post({
          model,
          messages,
          response_format: responseFormat,
          provider: { data_collection: 'deny', require_parameters: true },
          usage: { include: true },
          max_tokens: request.maxTokens ?? 8000,
          ...(request.webSearch === undefined
            ? {}
            : {
                plugins: [
                  {
                    id: 'web',
                    engine: request.webSearch.engine,
                    max_results: request.webSearch.maxResults,
                    ...(request.webSearch.excludeDomains === undefined
                      ? {}
                      : { exclude_domains: request.webSearch.excludeDomains }),
                  },
                ],
              }),
        });
        inputTokens += body.usage?.prompt_tokens ?? 0;
        outputTokens += body.usage?.completion_tokens ?? 0;
        costUsd += body.usage?.cost ?? 0;
        const content = body.choices[0]?.message.content ?? '';
        let candidate: unknown;
        try {
          candidate = parseJsonContent(content);
        } catch {
          lastProblem = `The reply was not valid JSON (finish reason: ${String(body.choices[0]?.finish_reason)}).`;
          messages.push(
            { role: 'assistant', content: content.slice(0, 4000) },
            {
              role: 'user',
              content: `${lastProblem} Return only the JSON object that matches the schema.`,
            },
          );
          lastContentParsed = false;
          continue;
        }
        lastCandidate = candidate;
        lastContentParsed = true;
        const validated = request.schema.safeParse(candidate);
        if (validated.success) {
          return accept(validated.data, candidate, attempt);
        }
        lastProblem = describeIssues(validated.error);
        messages.push(
          { role: 'assistant', content: content.slice(0, 8000) },
          {
            role: 'user',
            content: `That JSON did not pass validation:\n${lastProblem}\nFix these problems and return the full corrected JSON only.`,
          },
        );
      }
      // D36: a reply that only breaks the strict checks is kept when the request allows it (see `fallback`).
      const kept = lastContentParsed ? request.fallback?.safeParse(lastCandidate) : undefined;
      if (kept?.success === true) {
        return accept(kept.data, lastCandidate, maxValidationRetries + 1);
      }
      throw new AiError(
        'invalid_output',
        `${request.task}: model output still invalid after ${String(maxValidationRetries)} retries:\n${lastProblem}`,
      );
    },
  };
}
