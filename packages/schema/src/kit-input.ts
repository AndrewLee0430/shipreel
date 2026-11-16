import { z } from 'zod';

import { StyleOptionsSchema } from './brand.js';
import { IntentSchema } from './intent.js';
import { countCharacters, HttpUrlSchema, IdSchema, NonEmptyTextSchema } from './primitives.js';

// ARCHITECTURE §6 — KitInput (PRD F-2, PRD §5 input levels).

/** PRD F-2: pasted update text is at most 5,000 characters. */
export const UPDATE_TEXT_MAX_CHARS = 5000;

export const KitInputSchema = z
  .object({
    /** The update itself; with `updateUrls`, one of the two is required. */
    updateText: NonEmptyTextSchema.refine(
      (text) => countCharacters(text) <= UPDATE_TEXT_MAX_CHARS,
      { error: `updateText must be at most ${UPDATE_TEXT_MAX_CHARS} characters (PRD F-2)` },
    ).optional(),
    /** Changelog or GitHub release URLs. */
    updateUrls: z.array(HttpUrlSchema).min(1).optional(),
    productUrl: HttpUrlSchema.optional(),
    /** Recordings and screenshots; empty for text-only (L0) kits. */
    assetIds: z.array(IdSchema),
    /** Defaults to productUrl; with neither, no short link is created. */
    ctaUrl: HttpUrlSchema.optional(),
    style: StyleOptionsSchema.optional(),
    /** Uploaded logo (png or svg); overrides the captured logo (PRD v1.8 F-1). */
    logoAssetId: IdSchema.optional(),
    /** Filled by the `intent` step; Research mode pre-fills it from the chosen angle (ARCHITECTURE §6 v1.7). */
    intent: IntentSchema.optional(),
  })
  .refine((input) => input.updateText !== undefined || input.updateUrls !== undefined, {
    error: 'Provide updateText or updateUrls (PRD F-2)',
    path: ['updateText'],
  });
export type KitInput = z.infer<typeof KitInputSchema>;

/**
 * PRD §5 input levels. L0 = text only, L1 = product URL, L2 = uploaded recording or screenshots.
 * L3 (GitHub App) is Phase 2.
 */
export const InputLevelSchema = z.enum(['L0', 'L1', 'L2']);
export type InputLevel = z.infer<typeof InputLevelSchema>;

/**
 * Level declared by the input. A product URL whose capture comes back `blocked`, with no uploads,
 * leaves the kit without product visuals; callers then treat it as L0.
 */
export function inputLevel(input: Pick<KitInput, 'assetIds' | 'productUrl'>): InputLevel {
  if (input.assetIds.length > 0) {
    return 'L2';
  }
  if (input.productUrl !== undefined) {
    return 'L1';
  }
  return 'L0';
}
