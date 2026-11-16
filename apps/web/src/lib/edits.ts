import type { KitEdits } from '@shipreel/cli';
import {
  BoxSchema,
  CopyPlatformSchema,
  HookPlatformSchema,
  IdSchema,
  ImageCardRatioSchema,
  MusicMoodSchema,
  RatioSchema,
  TextEditsSchema,
  TransitionLevelSchema,
} from '@shipreel/schema';
import { z } from 'zod';

// The body of POST /api/kits/:id/edits (S7-W2, PRD §6 結果頁): one change from the results page's polish bar or Posts
// tab — music, transitions, an added format, masks, text (claim, CTA, scene lines) or a hook switch. Template, mode and
// scene structure are not editable (PRD §2.1), so the body has no field for them.

export const ResultsEditSchema = z
  .object({
    music: MusicMoodSchema.optional(),
    transitions: TransitionLevelSchema.optional(),
    videoRatios: z.array(RatioSchema).min(1).max(3).optional(),
    carousel: z.literal(true).optional(),
    gif: z.literal(true).optional(),
    imageCardRatios: z.array(ImageCardRatioSchema).min(1).max(2).optional(),
    copyPlatforms: z.array(CopyPlatformSchema).min(1).max(5).optional(),
    changelog: z.literal(true).optional(),
    newsletter: z.literal(true).optional(),
    /** Each asset given gets this set of boxes for the whole recording (R1); an empty set removes them. */
    masks: z.record(IdSchema, z.array(BoxSchema).max(50)).optional(),
    text: TextEditsSchema.optional(),
    hooks: z.partialRecord(HookPlatformSchema, z.int().min(0).max(2)).optional(),
  })
  .strict()
  .refine((edit) => Object.keys(edit).length > 0, {
    error: 'Say what to change.',
  });
export type ResultsEdit = z.infer<typeof ResultsEditSchema>;

/** The kit edit a results-page change is. */
export function kitEditsOf(edit: ResultsEdit): KitEdits {
  return { ...edit };
}
