import { z } from 'zod';

import { BriefFlagSchema } from './brief.js';
import { HttpUrlSchema, NonEmptyTextSchema, RatioSchema, uniqueArray } from './primitives.js';
import { AudienceSchema } from './understanding.js';

// ARCHITECTURE §6 v1.7 — LaunchAngles (PRD v1.8 F-4 Research mode, §9 exception): a bounded report from the
// product page, up to 3 competitor pages and the user's notes. Evidence lines are verbatim page text (EVALS A19).
// UX3.1 (founder decision, BACKLOG D13): without a website the report comes from the notes and the recording only
// (`basis: 'notes'`, no productUrl, no competitors); its evidence lines quote the notes verbatim or name a recording
// moment ("Recording 4.0 s: …").

export const LAUNCH_ANGLES_COUNT = 3;

export const LaunchAngleSchema = z.object({
  /** One sentence; the claim a kit built on this angle would make. */
  claim: NonEmptyTextSchema,
  /** An opening line for the social post. */
  hook: NonEmptyTextSchema,
  /** Voice in a few words ("calm and technical", "playful"). */
  tone: NonEmptyTextSchema,
  suggestedRatios: uniqueArray(z.array(RatioSchema).min(1)),
  /** Verbatim passages of the captured page text (for `basis: 'notes'`: of the notes) that support the angle. */
  evidence: z.array(NonEmptyTextSchema).min(1),
});
export type LaunchAngle = z.infer<typeof LaunchAngleSchema>;

/**
 * "Use this angle" (PRD F-4, D33 decision 4, T30): the chosen angle's claim, hook and tone, a typed input of `brief`
 * and `copy`. The claim becomes the brief's claim word for word when it fits the F-4 limit, the hook becomes option 1
 * of every selected hook platform, the tone joins the tone line. None of it is a fact: guardrails check its numbers and
 * comparisons against `userProvidedFacts` like any other text (PRD §2 principle 4).
 */
export const AnglePrefillSchema = z.object({
  /** The chosen angle: the research report's id and the card number, `<research id>#<1–3>`. */
  source: NonEmptyTextSchema.max(200),
  claim: NonEmptyTextSchema.max(500),
  hook: NonEmptyTextSchema.max(500),
  tone: NonEmptyTextSchema.max(200),
});
export type AnglePrefill = z.infer<typeof AnglePrefillSchema>;

/** How `brief` used a chosen angle; saved on the generated brief version (`BriefVersion.angle`). */
export const AngleUseSchema = AnglePrefillSchema.extend({
  /** 'verbatim': the angle's claim is the brief's claim; 'rewritten': it was over the F-4 limit, so it was guidance. */
  claimUse: z.enum(['verbatim', 'rewritten']),
  /** Why the claim was rewritten ('rewritten' only): "The angle's claim is 13 words; the limit is 10 words (PRD F-4)". */
  reason: NonEmptyTextSchema.optional(),
}).refine((use) => (use.claimUse === 'rewritten') === (use.reason !== undefined), {
  error: "a 'rewritten' claim needs its reason, a 'verbatim' one has none",
  path: ['reason'],
});
export type AngleUse = z.infer<typeof AngleUseSchema>;

/** Where the angles come from: the captured website (and competitors), or the user's notes and recording only. */
export const AnglesBasisSchema = z.enum(['website', 'notes']);
export type AnglesBasis = z.infer<typeof AnglesBasisSchema>;

export const LaunchAnglesSchema = z
  .object({
    basis: AnglesBasisSchema.default('website'),
    /** Absent when `basis` is 'notes'. */
    productUrl: HttpUrlSchema.optional(),
    audience: z.object({
      kind: AudienceSchema,
      note: NonEmptyTextSchema,
      evidence: z.array(NonEmptyTextSchema),
    }),
    /** What each captured competitor already says: phrasing a kit should avoid. Blocked URLs are not listed. */
    competitorPhrases: z.array(
      z.object({ url: HttpUrlSchema, phrases: z.array(NonEmptyTextSchema) }),
    ),
    angles: z.array(LaunchAngleSchema).length(LAUNCH_ANGLES_COUNT),
    /** URLs (product, competitors, reference) whose capture came back `blocked`. */
    blocked: z.array(HttpUrlSchema),
    /** Guardrail results on claims and hooks (competitor names removed, reference leaks removed). */
    flags: z.array(BriefFlagSchema),
  })
  .refine((report) => report.basis === 'notes' || report.productUrl !== undefined, {
    error: 'a website-based report needs its productUrl',
    path: ['productUrl'],
  })
  .refine((report) => report.basis === 'website' || report.competitorPhrases.length === 0, {
    error: 'a notes-only report captures no competitors',
    path: ['competitorPhrases'],
  });
export type LaunchAngles = z.infer<typeof LaunchAnglesSchema>;
