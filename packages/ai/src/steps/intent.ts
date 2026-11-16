import type { Intent, IntentEdits, IntentKind, Locale } from '@shipreel/schema';
import {
  CopyPlatformSchema,
  IntentKindSchema,
  IntentSchema,
  LocaleSchema,
  MusicMoodSchema,
  RatioSchema,
  TransitionLevelSchema,
  uniqueArray,
} from '@shipreel/schema';
import { z } from 'zod';

import { AiError } from '../client.js';
import { findUnverifiedClaims } from '../guardrails/index.js';
import { loadPrompt, renderPrompt } from '../prompts.js';
import type { StepConfig, StepResult } from './common.js';

// `intent` (UX3 router; ARCHITECTURE §5 step 0, BACKLOG D12): the cheap model says what one thread turn is —
// create, edit, angles or ask — and copies out the passages that carry numbers or comparisons. Chips are
// authoritative for formats and music, so the router never parses those from the text. Deterministic rules
// around the call: an empty text with footage or a website is a create (no call), an "edit" without a previous
// kit becomes a create or an ask, facts are kept only when verbatim and completed with any numbered sentence
// the model skipped, and an answer that never validates falls back to a create (confidence 0).

export const INTENT_PROMPT_VERSION = 'v4';

export interface IntentInput {
  /** The user's text, verbatim. */
  readonly text: string;
  /** The thread already holds a kit that an "edit" could change. */
  readonly hasPreviousKit: boolean;
  /** Something to make a kit from besides the text (a recording, screenshots or a website). */
  readonly hasVisuals: boolean;
  /** Locale when the text neither asks for one nor is written in Chinese (the UI language). */
  readonly defaultLocale?: Locale;
}

const nullable = <T extends z.ZodType>(schema: T) => schema.nullable();

/** What the model writes: null = not asked for. */
export const IntentWireSchema = z.object({
  kind: IntentKindSchema,
  locale: nullable(LocaleSchema),
  facts: z.array(z.string()),
  edits: z.object({
    music: nullable(MusicMoodSchema),
    transitions: nullable(TransitionLevelSchema),
    addRatios: uniqueArray(z.array(RatioSchema)),
    carousel: nullable(z.boolean()),
    copyPlatforms: uniqueArray(z.array(CopyPlatformSchema)),
    claim: nullable(z.string()),
  }),
  confidence: z.number().min(0).max(1),
});
export type IntentWire = z.infer<typeof IntentWireSchema>;

const HAN = /\p{Script=Han}/gu;
const LATIN_WORD = /\p{Script=Latin}+/gu;

/**
 * The language a text is written in (UX3.1: the kit follows the language of the user's text): zh-TW when its Chinese
 * characters are at least as many as its Latin words (product names inside Chinese text do not flip it), en when it
 * has Latin words, else the given default, else English.
 */
export function detectLocale(text: string, fallback?: Locale): Locale {
  const han = text.match(HAN)?.length ?? 0;
  const latin = text.match(LATIN_WORD)?.length ?? 0;
  if (han > 0 && han >= latin) {
    return 'zh-TW';
  }
  return latin > 0 ? 'en' : (fallback ?? 'en');
}

/** The text names a language, so a locale the router read from it may differ from the text's own language. */
export function asksForLanguage(text: string): boolean {
  return /\b(?:english|chinese|mandarin|zh-tw|taiwanese)\b|英文|英語|中文|繁中|繁體|國語|華語|中譯|英譯/iu.test(
    text,
  );
}

const squash = (value: string): string => value.replace(/\s+/g, ' ').trim();

/** Format tokens that look like numbers but are not facts: ratios (4:5), resolutions (1080p), fps. */
const REQUEST_TOKENS = /\b\d+\s*[:x×]\s*\d+\b|\b\d+\s*(?:p|fps)\b/giu;

const SENTENCE_BREAK = /(?<=[.!?。！？;；])\s+|\n+/u;

/**
 * Sentences of the text that carry a number, multiplier or comparative the given facts do not already cover,
 * so every quantitative statement the user wrote is allowed in the copy (PRD §2 principle 4) and nothing else.
 */
export function factsFromText(text: string, facts: readonly string[] = []): string[] {
  const found: string[] = [];
  for (const raw of text.split(SENTENCE_BREAK)) {
    const sentence = squash(raw);
    if (sentence === '' || facts.includes(sentence) || found.includes(sentence)) {
      continue;
    }
    const checked = sentence.replace(REQUEST_TOKENS, ' ');
    if (findUnverifiedClaims(checked, [...facts, ...found]).length > 0) {
      found.push(sentence);
    }
  }
  return found;
}

/** Keeps the model's facts that appear verbatim in the text (EVALS A18), then adds any numbered sentence it missed. */
export function reconcileFacts(text: string, proposed: readonly string[]): string[] {
  const haystack = squash(text);
  const kept: string[] = [];
  for (const fact of proposed) {
    const cleaned = squash(fact);
    if (cleaned !== '' && haystack.includes(cleaned) && !kept.includes(cleaned)) {
      kept.push(cleaned);
    }
  }
  return [...kept, ...factsFromText(text, kept)];
}

/** The kind a turn has without a model: empty text is a create when there is footage, else an ask. */
export function kindWithoutText(input: IntentInput): IntentKind | undefined {
  if (input.text.trim() !== '') {
    return undefined;
  }
  return input.hasVisuals ? 'create' : 'ask';
}

/** The deterministic result for a turn that needs no model, or whose model answer never validated. */
export function fallbackIntent(input: IntentInput, latencyMs = 0): Intent {
  return {
    kind: kindWithoutText(input) ?? 'create',
    locale: detectLocale(input.text, input.defaultLocale),
    userProvidedFacts: factsFromText(input.text),
    confidence: 0,
    routerLatencyMs: latencyMs,
  };
}

/** Deterministic assembly of the canonical Intent from the wire object. */
export function toIntent(wire: IntentWire, input: IntentInput, latencyMs: number): Intent {
  let kind = wire.kind;
  if (kind === 'edit' && !input.hasPreviousKit) {
    // Nothing to edit yet: a text that describes something is a create, a bare request is a question.
    kind = squash(input.text).length >= 20 ? 'create' : 'ask';
  }
  const edits: IntentEdits = {
    ...(wire.edits.music === null ? {} : { music: wire.edits.music }),
    ...(wire.edits.transitions === null ? {} : { transitions: wire.edits.transitions }),
    ...(wire.edits.addRatios.length === 0 ? {} : { addRatios: wire.edits.addRatios }),
    ...(wire.edits.carousel === null ? {} : { carousel: wire.edits.carousel }),
    ...(wire.edits.copyPlatforms.length === 0 ? {} : { copyPlatforms: wire.edits.copyPlatforms }),
    ...(wire.edits.claim === null || squash(wire.edits.claim) === ''
      ? {}
      : { claim: squash(wire.edits.claim) }),
  };
  // The kit follows the language of the text unless the text asks for another one (a model locale without a
  // language named in the text is ignored).
  const asked = wire.locale !== null && asksForLanguage(input.text) ? wire.locale : undefined;
  return IntentSchema.parse({
    kind,
    locale: asked ?? detectLocale(input.text, input.defaultLocale),
    userProvidedFacts: reconcileFacts(input.text, wire.facts),
    ...(kind === 'edit' && Object.keys(edits).length > 0 ? { edits } : {}),
    confidence: Math.round(wire.confidence * 100) / 100,
    routerLatencyMs: Math.round(latencyMs),
  });
}

export async function intent(input: IntentInput, config: StepConfig): Promise<StepResult<Intent>> {
  if (kindWithoutText(input) !== undefined) {
    return { data: fallbackIntent(input), calls: [] };
  }
  const system = renderPrompt(await loadPrompt('intent', INTENT_PROMPT_VERSION), {
    previous: input.hasPreviousKit
      ? 'the thread has a kit already'
      : 'the thread has no kit yet, so nothing can be edited',
  });
  const started = Date.now();
  try {
    const result = await config.client.complete({
      task: 'intent',
      promptVersion: INTENT_PROMPT_VERSION,
      role: 'cheap',
      system,
      user: [{ type: 'text', text: input.text }],
      schema: IntentWireSchema,
      schemaName: 'thread_intent',
      maxTokens: 1500,
      fingerprint: { text: input.text, hasPreviousKit: input.hasPreviousKit },
    });
    return {
      data: toIntent(result.data, input, result.call.latencyMs || Date.now() - started),
      calls: [result.call],
    };
  } catch (error: unknown) {
    // The router is a convenience: when the model never produces a valid object, the turn is a create on the
    // defaults. Transport, credit and missing-fixture errors still fail the step.
    if (error instanceof AiError && error.code === 'invalid_output') {
      return { data: fallbackIntent(input, Date.now() - started), calls: [] };
    }
    throw error;
  }
}
