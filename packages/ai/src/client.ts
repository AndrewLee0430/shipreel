import type { LlmCall, LlmRole } from '@shipreel/schema';
import type { z } from 'zod';

// The gateway contract (ARCHITECTURE §9). Steps depend on this interface only; the OpenRouter client and the
// MOCK_LLM replay client and the handoff client (ARCHITECTURE §9.3) implement it.

export type AiErrorCode =
  | 'http_error'
  | 'provider_error'
  | 'invalid_output'
  | 'credit_limit'
  | 'mock_fixture_missing'
  | 'missing_model'
  /** Handoff mode (D48): a question was written for the user's agent; the CLI stops with exit code 5. */
  | 'answer_needed';

export class AiError extends Error {
  override readonly name = 'AiError';
  readonly code: AiErrorCode;

  constructor(code: AiErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export type UserContent =
  | { readonly type: 'text'; readonly text: string }
  /** A local image file (JPEG or PNG). Sent inline as a data URL; never stored in fixtures. */
  | { readonly type: 'image'; readonly path: string };

export interface LlmRequest<T> {
  /** Task name, e.g. 'analyze'. Also the prompt directory. */
  readonly task: string;
  readonly promptVersion: string;
  readonly role: LlmRole;
  readonly system: string;
  readonly user: readonly UserContent[];
  /** Schema the model must follow (wire format); the response is validated against it. */
  readonly schema: z.ZodType<T>;
  /** Name for the response_format json_schema. */
  readonly schemaName: string;
  readonly maxTokens?: number;
  /**
   * Stable description of the request inputs, used as the MOCK_LLM replay key. Steps pass identifiers
   * (asset id + timestamp, text), never image bytes, so fixtures survive re-encoding.
   */
  readonly fingerprint: unknown;
  /**
   * Checked against the last reply when `schema` still fails after the retries: a reply that passes it is returned
   * instead of failing (D36: on the 20 s preview path, text still unbacked after the strict-facts retries goes to the
   * preview with its flags). Without it the request fails as before.
   */
  readonly fallback?: z.ZodType<T>;
  /**
   * Ground the answer in a web search (OpenRouter's `web` plugin; the search is billed with the call). Only the
   * competitor-discovery experiment sets it (S7-W4 C); no pipeline step does.
   */
  readonly webSearch?: {
    readonly engine: 'exa';
    readonly maxResults: number;
    /** Domains the search leaves out (e.g. the product's own site when looking for its rivals). */
    readonly excludeDomains?: readonly string[];
  };
}

export interface LlmResult<T> {
  readonly data: T;
  readonly call: LlmCall;
}

export interface LlmClient {
  complete<T>(request: LlmRequest<T>): Promise<LlmResult<T>>;
}

const isAnswerNeeded = (error: unknown): error is AiError =>
  error instanceof AiError && error.code === 'answer_needed';

/**
 * Independent questions of one step, in order (T42): an `answer_needed` from one (handoff mode, D48) does not stop
 * the others, so every request file is written before the run stops, and one `answer_needed` then names them all.
 * Any other error stops at once. With OpenRouter or MOCK replay this is the same loop as before: one call after
 * another, in the same order.
 */
export async function askAll<T>(jobs: readonly (() => Promise<T>)[]): Promise<T[]> {
  const results: T[] = [];
  const waiting: string[] = [];
  for (const job of jobs) {
    try {
      results.push(await job());
    } catch (error) {
      if (!isAnswerNeeded(error)) {
        throw error;
      }
      waiting.push(error.message);
    }
  }
  if (waiting.length > 0) {
    throw new AiError('answer_needed', waiting.join('\n'));
  }
  return results;
}

/**
 * `main`, with `side` asked first (T42: handoff mode asks the posts while the scene text waits). A question `side`
 * leaves open stops the run only together with one of `main`'s; when `main` is answered the run goes on and asks
 * `side` again where it belongs.
 */
export async function askAlongside<T>(
  main: () => Promise<T>,
  side: () => Promise<unknown>,
): Promise<T> {
  let open: AiError | undefined;
  try {
    await side();
  } catch (error) {
    if (!isAnswerNeeded(error)) {
      throw error;
    }
    open = error;
  }
  try {
    return await main();
  } catch (error) {
    if (open !== undefined && isAnswerNeeded(error)) {
      throw new AiError('answer_needed', `${error.message}\n${open.message}`);
    }
    throw error;
  }
}
