import type { LlmCall, Locale } from '@shipreel/schema';
import { z } from 'zod';

import type { LlmClient } from '../client.js';
import type { LengthMeasure } from '../guardrails/index.js';
import { loadPrompt, renderPrompt } from '../prompts.js';

// Guardrail 3 (ARCHITECTURE §9): LLM_MODEL_CHEAP rewrites a text that is over its length limit (prompt shorten/v1);
// the caller measures it again (`enforceLength` / `enforceMeasure`, ≤ 2 passes). Posts and newsletter paragraphs
// (`copy`) and, since S7-W1.2, scene lines over their reading limit (`sceneText`) use it.

export const SHORTEN_PROMPT_VERSION = 'v1';

export const ShortenSchema = z.object({ text: z.string().min(1) });

export interface ShortenerOptions {
  /** The prompt's note on how the text is counted, e.g. "currently 38 characters, spaces not counted". */
  readonly note: (measure: LengthMeasure) => string;
  /** Added to the fixture key when set: "scene-line" keeps scene lines apart from posts of the same text. */
  readonly line?: 'scene-line';
}

/** A shortener for one locale; each call is appended to `calls`. `target` is the length to reach. */
export function shortener(
  client: LlmClient,
  calls: LlmCall[],
  locale: Locale,
  options: ShortenerOptions,
): (text: string, measure: LengthMeasure, target: number) => Promise<string> {
  return async (text, measure, target) => {
    const system = renderPrompt(await loadPrompt('shorten', SHORTEN_PROMPT_VERSION), {
      limit: String(target),
      unit: measure.unit === 'words' ? 'words' : 'characters',
      measure: options.note(measure),
    });
    const result = await client.complete({
      task: 'shorten',
      promptVersion: SHORTEN_PROMPT_VERSION,
      role: 'cheap',
      system,
      user: [{ type: 'text', text }],
      schema: ShortenSchema,
      schemaName: 'shortened_text',
      maxTokens: 2000,
      fingerprint: {
        text,
        target,
        unit: measure.unit,
        locale,
        ...(options.line === undefined ? {} : { line: options.line }),
      },
    });
    calls.push(result.call);
    return result.data.text.trim();
  };
}
