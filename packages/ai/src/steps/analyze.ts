import type { Frame, Locale, ProductUnderstanding } from '@shipreel/schema';
import { AudienceSchema, ProductUnderstandingSchema } from '@shipreel/schema';
import { z } from 'zod';

import type { UserContent } from '../client.js';
import { LANGUAGE_NAMES, loadPrompt, renderPrompt } from '../prompts.js';
import type { StepConfig, StepResult } from './common.js';
import { toBox, WireBoxSchema } from './common.js';

// `analyze` (ARCHITECTURE §5 step 2, PRD F-3): the vision model reads frames and the update text and returns
// ProductUnderstanding with 3–5 key moments; text-only (L0) kits get none.

export const ANALYZE_PROMPT_VERSION = 'v1';
const PAGE_TEXT_LIMIT = 3000;

export interface AnalyzeInput {
  /** The update itself: the only source of facts (PRD F-2). */
  readonly updateText: string;
  /** Frames from ingest.upload, in time order. Empty for L0. */
  readonly frames: readonly Frame[];
  /** Captured product page text, used as context only. */
  readonly pageText?: string;
  /** Language for summary and reasons. */
  readonly locale: Locale;
}

/** What the model writes; frameIndex is resolved to asset id + timestamp, so the model never invents times. */
export function analyzeResponseSchema(frames: readonly Frame[]) {
  return z
    .object({
      summary: z.string(),
      audienceGuess: AudienceSchema,
      keyMoments: z.array(
        z.object({ frameIndex: z.int(), box: WireBoxSchema, reason: z.string() }),
      ),
    })
    .transform((wire, ctx) => {
      if (frames.length === 0) {
        return { summary: wire.summary, audienceGuess: wire.audienceGuess, keyMoments: [] };
      }
      const keyMoments = [];
      for (const [index, moment] of wire.keyMoments.entries()) {
        const frame = frames[moment.frameIndex];
        if (frame === undefined) {
          ctx.addIssue({
            code: 'custom',
            message: `frameIndex ${String(moment.frameIndex)} does not exist; use 0–${String(frames.length - 1)}`,
            path: ['keyMoments', index, 'frameIndex'],
          });
          return z.NEVER;
        }
        keyMoments.push({
          assetId: frame.assetId,
          atMs: frame.atMs,
          box: toBox(moment.box),
          reason: moment.reason,
        });
      }
      keyMoments.sort((a, b) => a.atMs - b.atMs);
      return { summary: wire.summary, audienceGuess: wire.audienceGuess, keyMoments };
    })
    .pipe(ProductUnderstandingSchema);
}

function userContent(input: AnalyzeInput): UserContent[] {
  const content: UserContent[] = [
    {
      type: 'text',
      text: `Update text (the only source of facts):\n"""\n${input.updateText}\n"""`,
    },
  ];
  if (input.pageText !== undefined && input.pageText.trim() !== '') {
    content.push({
      type: 'text',
      text: `Product page text (context only, never a source of claims):\n"""\n${input.pageText.slice(0, PAGE_TEXT_LIMIT)}\n"""`,
    });
  }
  if (input.frames.length === 0) {
    content.push({ type: 'text', text: 'There is no product footage for this kit (text only).' });
    return content;
  }
  content.push({
    type: 'text',
    text: `Frames from the team's screen recording, in time order (${String(input.frames.length)} frames):`,
  });
  input.frames.forEach((frame, index) => {
    content.push({
      type: 'text',
      text: `Frame ${String(index)} (${(frame.atMs / 1000).toFixed(1)} s):`,
    });
    content.push({ type: 'image', path: frame.path });
  });
  return content;
}

export async function analyze(
  input: AnalyzeInput,
  config: StepConfig,
): Promise<StepResult<ProductUnderstanding>> {
  const system = renderPrompt(await loadPrompt('analyze', ANALYZE_PROMPT_VERSION), {
    language: LANGUAGE_NAMES[input.locale],
    keyMomentRule:
      input.frames.length === 0
        ? 'there is no footage for this kit, so return an empty list.'
        : 'pick 3 to 5 moments that best prove the update.',
  });
  const result = await config.client.complete({
    task: 'analyze',
    promptVersion: ANALYZE_PROMPT_VERSION,
    role: 'vision',
    system,
    user: userContent(input),
    schema: analyzeResponseSchema(input.frames),
    schemaName: 'product_understanding',
    maxTokens: 16_000,
    fingerprint: {
      updateText: input.updateText,
      pageText: input.pageText ?? null,
      frames: input.frames.map((frame) => ({ assetId: frame.assetId, atMs: frame.atMs })),
      locale: input.locale,
    },
  });
  return { data: result.data, calls: [result.call] };
}
