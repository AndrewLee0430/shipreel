import { z } from 'zod';

import { BoxSchema, IdSchema, NonEmptyTextSchema } from './primitives.js';

// ARCHITECTURE §6 — KeyMoment, ProductUnderstanding (PRD F-3).

export const AudienceSchema = z.enum(['new_users', 'existing_users', 'role']);
export type Audience = z.infer<typeof AudienceSchema>;

export const KeyMomentSchema = z.object({
  assetId: IdSchema,
  atMs: z.int().min(0),
  box: BoxSchema,
  reason: NonEmptyTextSchema,
});
export type KeyMoment = z.infer<typeof KeyMomentSchema>;

export const KEY_MOMENTS_MIN = 3;
export const KEY_MOMENTS_MAX = 5;

export const ProductUnderstandingSchema = z.object({
  summary: NonEmptyTextSchema,
  audienceGuess: AudienceSchema,
  /** 3–5 moments, or none for text-only (L0) input. */
  keyMoments: z
    .array(KeyMomentSchema)
    .max(KEY_MOMENTS_MAX)
    .refine((moments) => moments.length === 0 || moments.length >= KEY_MOMENTS_MIN, {
      error: `keyMoments must have ${KEY_MOMENTS_MIN}–${KEY_MOMENTS_MAX} items, or none for text-only (L0) input`,
    }),
});
export type ProductUnderstanding = z.infer<typeof ProductUnderstandingSchema>;
