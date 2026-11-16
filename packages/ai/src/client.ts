import type { LlmCall, LlmRole } from '@shipreel/schema';
import type { z } from 'zod';

// The gateway contract (ARCHITECTURE §9). Steps depend on this interface only; the OpenRouter client and the
// MOCK_LLM replay client both implement it.

export type AiErrorCode =
  | 'http_error'
  | 'provider_error'
  | 'invalid_output'
  | 'credit_limit'
  | 'mock_fixture_missing'
  | 'missing_model';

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
