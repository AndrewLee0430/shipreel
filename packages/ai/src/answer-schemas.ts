import type { z } from 'zod';

import { toResponseSchema } from './json-schema.js';
import type { BriefInput } from './steps/brief.js';
import { BRIEF_PROMPT_VERSION, briefResponseSchema } from './steps/brief.js';
import { ANALYZE_PROMPT_VERSION, analyzeResponseSchema } from './steps/analyze.js';
import { CHANGELOG_PROMPT_VERSION, changelogResponseSchema } from './steps/changelog.js';
import type { CopyInput } from './steps/copy.js';
import { COPY_PROMPT_VERSION, copyResponseSchema } from './steps/copy.js';
import { INTENT_PROMPT_VERSION, IntentWireSchema } from './steps/intent.js';
import { SHORTEN_PROMPT_VERSION, ShortenSchema } from './steps/shorten.js';
import type { StoryboardInput } from './steps/storyboard.js';
import { STORYBOARD_PROMPT_VERSION, storyboardResponseSchema } from './steps/storyboard.js';
import { TRANSLATE_PROMPT_VERSION, translatedTextsSchema } from './steps/text-edits.js';

// The answer schemas of the kit's handoff questions (T42, `pnpm cli schema answer.<name>`): what a request file's
// `responseSchema` holds. Each wire shape is the same for every kit; what depends on the kit (which platforms, frame
// and moment indexes, word-for-word hooks, facts) is checked by the Zod schema behind it when the answer comes back,
// and the request's `lastError` says what failed.

export interface AnswerSchemaEntry {
  /** The request's `schemaName`. */
  readonly schemaName: string;
  /** The request's `task` (its files are `<task>-<n>.request.json`). */
  readonly task: string;
  readonly promptVersion: string;
  /** JSON Schema of `answer`, as `toResponseSchema` writes it into the request file. */
  readonly schema: Record<string, unknown>;
}

/**
 * Inputs for the schema builders: the wire shape never reads them, only the checks behind it do (never run here). The
 * builders read the locales, the key moments and the brief's proof moment when they are built.
 */
const understanding = { summary: '', audienceGuess: 'developers', keyMoments: [] };
const brief = { claim: '', userProvidedFacts: [], flags: [], hooks: {} };
const briefInput = {
  understanding,
  updateText: '',
  hookPlatforms: [],
  locale: 'en',
  userProvidedFacts: [],
} as unknown as BriefInput;
const storyboardInput = {
  brief,
  understanding,
  locales: ['en'],
  assets: {},
} as unknown as StoryboardInput;
const copyInput = {
  brief,
  platforms: [],
  changelog: false,
  newsletter: false,
  locales: ['en'],
} as unknown as CopyInput;

const entry = (
  schemaName: string,
  task: string,
  promptVersion: string,
  schema: z.ZodType,
): AnswerSchemaEntry => ({ schemaName, task, promptVersion, schema: toResponseSchema(schema) });

/**
 * Every question `pnpm cli kit --brain agent` can ask, in pipeline order, then the one `pnpm cli edit` adds: the P3
 * translation of an edited line into a multi-locale kit's other locales (T44).
 */
export function handoffAnswerSchemas(): AnswerSchemaEntry[] {
  return [
    entry('thread_intent', 'intent', INTENT_PROMPT_VERSION, IntentWireSchema),
    entry('product_understanding', 'analyze', ANALYZE_PROMPT_VERSION, analyzeResponseSchema([])),
    entry('messaging_brief', 'brief', BRIEF_PROMPT_VERSION, briefResponseSchema(briefInput)),
    entry(
      'storyboard_text',
      'storyboard',
      STORYBOARD_PROMPT_VERSION,
      storyboardResponseSchema(storyboardInput),
    ),
    entry(
      'changelog_text',
      'storyboard',
      CHANGELOG_PROMPT_VERSION,
      changelogResponseSchema(storyboardInput),
    ),
    entry('shortened_text', 'shorten', SHORTEN_PROMPT_VERSION, ShortenSchema),
    entry('release_copy', 'copy', COPY_PROMPT_VERSION, copyResponseSchema(copyInput, 'en')),
    entry('translated_texts', 'translate', TRANSLATE_PROMPT_VERSION, translatedTextsSchema()),
  ];
}
