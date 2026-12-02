import { z } from 'zod';

import { BriefFlagReasonSchema } from './brief.js';
import { CopyPlatformSchema } from './platforms.js';
import { IdSchema, LocaleSchema, NonEmptyTextSchema } from './primitives.js';

// ARCHITECTURE §6 — TextOutput (PRD F-8). Per-format length limits are guardrail 3 in packages/ai.

export const SocialTextOutputSchema = z.object({
  kind: z.literal('social'),
  platform: CopyPlatformSchema,
  locale: LocaleSchema,
  text: NonEmptyTextSchema,
  shortLinkId: IdSchema.optional(),
});

export const ChangelogTextOutputSchema = z.object({
  kind: z.literal('changelog'),
  locale: LocaleSchema,
  markdown: NonEmptyTextSchema,
  shortLinkId: IdSchema.optional(),
});

export const NewsletterTextOutputSchema = z.object({
  kind: z.literal('newsletter'),
  locale: LocaleSchema,
  markdown: NonEmptyTextSchema,
  html: NonEmptyTextSchema,
  shortLinkId: IdSchema.optional(),
});

export const TextOutputSchema = z.discriminatedUnion('kind', [
  SocialTextOutputSchema,
  ChangelogTextOutputSchema,
  NewsletterTextOutputSchema,
]);
export type TextOutput = z.infer<typeof TextOutputSchema>;

/** Stable key of a text output, e.g. "social:x:en", "changelog:zh-TW". */
export function textOutputKey(output: TextOutput): string {
  return output.kind === 'social'
    ? `social:${output.platform}:${output.locale}`
    : `${output.kind}:${output.locale}`;
}

/**
 * A guardrail finding on a text output or a storyboard caption. Kept beside the outputs (TextOutput has no
 * flags field in ARCHITECTURE §6; BACKLOG D8).
 */
export const OutputFlagSchema = z.object({
  /** textOutputKey(...) or "storyboard". */
  output: z.string().min(1),
  field: NonEmptyTextSchema,
  text: NonEmptyTextSchema,
  reason: BriefFlagReasonSchema,
});
export type OutputFlag = z.infer<typeof OutputFlagSchema>;

/** A post the kit does not write (D35): every hook option of its platform has a rule 1 or 2 flag. */
export const SkippedPostSchema = z.object({
  platform: CopyPlatformSchema,
  reason: z.literal('no_safe_hook'),
});
export type SkippedPost = z.infer<typeof SkippedPostSchema>;

/** `steps/copy.json` data: the kit's text outputs, their flags and the posts not written (D35). */
export const CopyStepSchema = z.object({
  outputs: z.array(TextOutputSchema),
  flags: z.array(OutputFlagSchema),
  /** Absent in copy steps saved before D35. */
  skipped: z.array(SkippedPostSchema).optional(),
});
export type CopyStep = z.infer<typeof CopyStepSchema>;
