import { z } from 'zod';

import type { HookPlatform } from './platforms.js';
import { HookPlatformSchema } from './platforms.js';
import { HttpUrlSchema, NonEmptyTextSchema } from './primitives.js';
import { AudienceSchema, KeyMomentSchema } from './understanding.js';

// ARCHITECTURE §6 — Brief (PRD F-4).

/** PRD F-4: Chinese claim ≤ 15 characters. */
export const CLAIM_MAX_CJK_CHARS = 15;
/** PRD F-4: English claim ≤ 10 words. */
export const CLAIM_MAX_WORDS = 10;
/** PRD F-4: three hook options per selected platform. */
export const HOOK_OPTIONS_PER_PLATFORM = 3;

const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const CJK_CHARS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
/**
 * Punctuation and symbols (、。，！「」 etc.) separate words in CJK mode. ASCII `.`, `-` and
 * apostrophes stay, so tokens like "v2.1" or "real-time" count once.
 */
const SEPARATOR_PUNCTUATION = /(?![.'’-])[\p{P}\p{S}]/gu;
const HAS_LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

export interface ClaimMeasure {
  /** 'cjk' when the claim contains any CJK character, else 'latin'. */
  readonly script: 'cjk' | 'latin';
  /** CJK: CJK characters plus Latin words or numbers. Latin: words. Punctuation is not counted. */
  readonly count: number;
  readonly limit: number;
}

function countWords(text: string): number {
  return text.split(/\s+/u).filter((token) => HAS_LETTER_OR_DIGIT.test(token)).length;
}

/**
 * Measures a claim against the PRD F-4 limit. The brief has no locale field, so the script decides
 * the rule: any CJK character means the 15-character rule, otherwise the 10-word rule.
 * In CJK mode each embedded Latin word or number ("AI", "5", "v2.1") counts as one character.
 */
export function measureClaim(claim: string): ClaimMeasure {
  if (CJK_CHAR.test(claim)) {
    const cjkCount = claim.match(CJK_CHARS)?.length ?? 0;
    const rest = claim.replace(CJK_CHARS, ' ').replace(SEPARATOR_PUNCTUATION, ' ');
    return { script: 'cjk', count: cjkCount + countWords(rest), limit: CLAIM_MAX_CJK_CHARS };
  }
  return { script: 'latin', count: countWords(claim), limit: CLAIM_MAX_WORDS };
}

/** How far a claim is over the PRD F-4 limit ("13 words; the limit is 10 words"); undefined when it fits. */
export function claimOverLimit(claim: string): string | undefined {
  const measure = measureClaim(claim.trim());
  if (measure.count <= measure.limit) {
    return undefined;
  }
  const unit = measure.script === 'cjk' ? 'characters' : 'words';
  return `${String(measure.count)} ${unit}; the limit is ${String(measure.limit)} ${unit}`;
}

export const ClaimSchema = NonEmptyTextSchema.superRefine((claim, ctx) => {
  const over = claimOverLimit(claim);
  if (over !== undefined) {
    ctx.addIssue({ code: 'custom', message: `Claim is ${over} (PRD F-4)` });
  }
});

export const HookSetSchema = z
  .object({
    options: z.array(NonEmptyTextSchema).length(HOOK_OPTIONS_PER_PLATFORM),
    /** Index into `options` once the user picks one. */
    chosen: z.int().min(0).optional(),
  })
  .refine((hooks) => hooks.chosen === undefined || hooks.chosen < hooks.options.length, {
    error: 'chosen must be an index into options',
    path: ['chosen'],
  });
export type HookSet = z.infer<typeof HookSetSchema>;

/**
 * ARCHITECTURE §6 lists the first three. The rest carry the other guardrail findings (§9 rules 3, 4, 5, 7);
 * see BACKLOG Doc sync D6.
 */
export const BriefFlagReasonSchema = z.enum([
  'unverified_number',
  'comparative',
  'competitor_name',
  'reference_leak',
  'banned_word',
  'simplified_chinese',
  'length',
]);
export type BriefFlagReason = z.infer<typeof BriefFlagReasonSchema>;

export const BriefFlagSchema = z.object({
  field: NonEmptyTextSchema,
  text: NonEmptyTextSchema,
  reason: BriefFlagReasonSchema,
});
export type BriefFlag = z.infer<typeof BriefFlagSchema>;

/**
 * Guardrail findings of ARCHITECTURE §9 rules 1 and 2 (an unbacked number or comparison, a competitor name): an open
 * one in the 20 s preview pauses the countdown, and a hook with one is never used or offered (D35).
 */
export const RED_FLAG_REASONS: ReadonlySet<BriefFlagReason> = new Set([
  'unverified_number',
  'comparative',
  'competitor_name',
]);

export const isRedFlag = (flag: { readonly reason: BriefFlagReason }): boolean =>
  RED_FLAG_REASONS.has(flag.reason);

/** PRD F-4: 1–3 optional competitor URLs. */
export const COMPETITOR_URLS_MAX = 3;

export const BriefSchema = z
  .object({
    audience: AudienceSchema,
    /** Required when audience is 'role' (PRD F-4: "特定角色（附說明）"). */
    audienceNote: NonEmptyTextSchema.optional(),
    claim: ClaimSchema,
    /** Empty for text-only (L0) kits. */
    proofMoment: KeyMomentSchema.optional(),
    cta: z.object({
      label: NonEmptyTextSchema,
      url: HttpUrlSchema.optional(),
    }),
    /** Only for the selected hook platforms. */
    hooks: z.partialRecord(HookPlatformSchema, HookSetSchema),
    /** The only allowed source of numbers, comparatives and customer names in any output. */
    userProvidedFacts: z.array(NonEmptyTextSchema),
    /** Used only to avoid echoing competitors; never named in outputs. */
    competitorUrls: z.array(HttpUrlSchema).min(1).max(COMPETITOR_URLS_MAX).optional(),
    flags: z.array(BriefFlagSchema),
  })
  .refine((brief) => brief.audience !== 'role' || brief.audienceNote !== undefined, {
    error: "audience 'role' needs an audienceNote describing the role (PRD F-4)",
    path: ['audienceNote'],
  });
export type Brief = z.infer<typeof BriefSchema>;

/** Indexes of a platform's hook options with no rule 1 or 2 flag (D35): the only ones used or offered. */
export function safeHookIndexes(brief: Brief, platform: HookPlatform): number[] {
  const set = brief.hooks[platform];
  if (set === undefined) {
    return [];
  }
  return set.options
    .map((_, index) => index)
    .filter(
      (index) =>
        !brief.flags.some(
          (flag) => flag.field === `hooks.${platform}.${String(index)}` && isRedFlag(flag),
        ),
    );
}

/**
 * The hook option a platform uses (D35): the chosen one when it is safe, else the first safe one. Undefined when
 * every option is flagged: that platform gets no post (`no_safe_hook`).
 */
export function chosenHookIndex(brief: Brief, platform: HookPlatform): number | undefined {
  const safe = safeHookIndexes(brief, platform);
  const chosen = brief.hooks[platform]?.chosen;
  return chosen !== undefined && safe.includes(chosen) ? chosen : safe[0];
}
