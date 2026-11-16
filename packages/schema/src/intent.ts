import { z } from 'zod';

import { MusicMoodSchema } from './music.js';
import { CopyPlatformSchema } from './platforms.js';
import { LocaleSchema, NonEmptyTextSchema, RatioSchema, uniqueArray } from './primitives.js';
import { TransitionLevelSchema } from './shots.js';

// Intent router (UX3; ARCHITECTURE §6 v1.7 `Intent`, now a router — BACKLOG D12): the cheap model reads one thread
// turn and says what it is. Chips are authoritative: OutputSelection and the music mood come from the composer's
// chips, never from the text, so the router carries only the kind, the locale, the verbatim facts and the edits a
// follow-up text asks for.

export const IntentKindSchema = z.enum(['create', 'edit', 'angles', 'ask']);
export type IntentKind = z.infer<typeof IntentKindSchema>;

/** What an "edit" turn asks for; every field optional, the thread applies what is set. */
export const IntentEditsSchema = z.object({
  /** Relative to the kit's current track: calm = one step calmer, upbeat = one step livelier, none = silent. */
  music: MusicMoodSchema.optional(),
  /** Whole-video transition level (Q2): "more transitions" = varied, "轉場少一點" = fewer, "normal transitions" = default. */
  transitions: TransitionLevelSchema.optional(),
  addRatios: uniqueArray(z.array(RatioSchema)).optional(),
  carousel: z.boolean().optional(),
  copyPlatforms: uniqueArray(z.array(CopyPlatformSchema)).optional(),
  /** A new claim the text states for the kit. */
  claim: NonEmptyTextSchema.optional(),
});
export type IntentEdits = z.infer<typeof IntentEditsSchema>;

export const IntentSchema = z.object({
  kind: IntentKindSchema,
  locale: LocaleSchema,
  /**
   * The only allowed source of numbers and comparatives (PRD §2 principle 4): verbatim passages of the user's
   * own text that contain them. Every entry is a substring of the text (EVALS A18).
   */
  userProvidedFacts: z.array(NonEmptyTextSchema),
  edits: IntentEditsSchema.optional(),
  /** 0–1; 0 means the router fell back to the defaults without a model answer. */
  confidence: z.number().min(0).max(1),
  /** Wall-clock time of the router call (0 when no model was called). */
  routerLatencyMs: z.int().min(0),
});
export type Intent = z.infer<typeof IntentSchema>;
