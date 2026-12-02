import { z } from 'zod';

import { AngleUseSchema } from './angles.js';
import { StyleModeSchema } from './brand.js';
import type { Brief, BriefFlag } from './brief.js';
import { BriefSchema, isRedFlag } from './brief.js';
import type { Locale } from './primitives.js';
import {
  countCharacters,
  IdSchema,
  LocaleSchema,
  NonEmptyTextSchema,
  VIDEO_FPS,
} from './primitives.js';
import type { SceneKind } from './storyboard.js';
import { READING_RATE, SceneKindSchema, TemplateIdSchema } from './storyboard.js';
import type { OutputFlag } from './text-output.js';
import { OutputFlagSchema } from './text-output.js';

// T16 (ARCHITECTURE §5 20 秒預覽, PRD §2 principle 3): the `brief` phase writes the scene text with the brief, and the
// 20 s preview and the results page edit it. Scene count, order and lengths are frozen when the text is written; the
// `storyboard` step builds the scenes from it in code, so an edit never adds, drops, reorders or resizes a scene.

/** The text fields of a scene: the main line, the line under it, the small line above it. */
export const SceneTextFieldSchema = z.enum(['captions', 'subtitle', 'eyebrow']);
export type SceneTextField = z.infer<typeof SceneTextFieldSchema>;

const LocalizedTextSchema = z.partialRecord(LocaleSchema, NonEmptyTextSchema);

export const SceneTextSceneSchema = z.object({
  /** The storyboard scene id it becomes: hook, showcase-1, claim, cta; intro, chapter-1 (changelog). */
  id: IdSchema,
  kind: SceneKindSchema,
  /** Frozen when the text was written (30 fps). */
  durationFrames: z.int().positive(),
  /** The key moment a footage scene shows (index into ProductUnderstanding.keyMoments). */
  momentIndex: z.int().min(0).optional(),
  /** Changelog: the chapter a chapter card opens or a showcase belongs to. */
  chapter: z.int().min(1).max(9).optional(),
  captions: LocalizedTextSchema,
  subtitle: LocalizedTextSchema.optional(),
  eyebrow: LocalizedTextSchema.optional(),
  /** The outro subtitle is the site's own tagline (Scene.subtitleSource). */
  subtitleSource: z.literal('own-site').optional(),
  /**
   * Character limits (whitespace not counted) of the fields a user may edit, per locale: the frozen length at the
   * EVALS A09 reading speed (`readingLimit`). Fields without a limit are code text (the changelog brand line) or the
   * own-site tagline, and are not editable.
   */
  limits: z.partialRecord(SceneTextFieldSchema, z.partialRecord(LocaleSchema, z.int().min(0))),
});
export type SceneTextScene = z.infer<typeof SceneTextSceneSchema>;

export const SceneTextSchema = z.object({
  templateId: TemplateIdSchema,
  /** The storyboard prompt that wrote it, e.g. "storyboard/v3". */
  promptVersion: NonEmptyTextSchema,
  /** The style mode the text was written in (the prompt's tone). */
  variant: StyleModeSchema,
  /** OutputSelection.locales; the first is primary (the brief's language). */
  locales: z.array(LocaleSchema).min(1),
  scenes: z.array(SceneTextSceneSchema).min(1),
  /** Guardrail findings on the scene text (output "storyboard", field `scenes.<id>.<field>.<locale>`). */
  flags: z.array(OutputFlagSchema),
});
export type SceneText = z.infer<typeof SceneTextSchema>;

/** Characters (whitespace not counted) a scene of `frames` can show at the A09 reading speed. */
export function readingLimit(frames: number, locale: Locale): number {
  return Math.floor((frames / VIDEO_FPS) * READING_RATE[locale]);
}

/** Length of a text in the unit of `readingLimit` (and EVALS A09): characters without whitespace. */
export function readingLength(text: string): number {
  return countCharacters(text.replace(/\s+/g, ''));
}

export interface ReadingMeasure {
  /** Characters without whitespace. */
  readonly length: number;
  readonly limit: number;
  readonly ok: boolean;
}

/**
 * The one reading-limit check (S7-W1.2): a line shown for a scene of `frames` against the A09 reading speed. The
 * 20 s preview's frozen limits (`SceneTextScene.limits`), guardrail 3 on scene text and EVALS A09 all measure with it.
 * Every line of a scene gets the whole scene's length.
 */
export function measureReading(text: string, frames: number, locale: Locale): ReadingMeasure {
  const length = readingLength(text);
  const limit = readingLimit(frames, locale);
  return { length, limit, ok: length <= limit };
}

/** The flag field of a scene line: `scenes.<scene id>.<field>.<locale>` (guardrail findings, OutputFlag.field). */
export const sceneLineField = (sceneId: string, field: SceneTextField, locale: Locale): string =>
  `scenes.${sceneId}.${field}.${locale}`;

/** Where a brief version came from: the brief step, a 20 s preview edit, a results-page Apply, a hook switch. */
export const BriefVersionSourceSchema = z.enum(['generated', 'preview', 'results', 'hook']);
export type BriefVersionSource = z.infer<typeof BriefVersionSourceSchema>;

/** One version of the kit's text (P1): the brief, its scene text and the edit distance from version 1 (P4). */
export const BriefVersionSchema = z.object({
  version: z.int().min(1),
  source: BriefVersionSourceSchema,
  createdAt: z.iso.datetime(),
  brief: BriefSchema,
  /** Absent for text-only kits. */
  sceneText: SceneTextSchema.optional(),
  /** Per-field character Levenshtein, summed, over the original total length; 0 = no edit (PRD F-14). */
  editDistance: z.number().min(0),
  /** The generated version of a kit started from an angle: the angle and how the brief used it (T30). */
  angle: AngleUseSchema.optional(),
});
export type BriefVersion = z.infer<typeof BriefVersionSchema>;

/**
 * `steps/brief.json` data (T16): the current brief with its fields at the top level, so a plain Brief reader (an
 * older build, `--from` on a hand-edited file) keeps working; the current scene text as its own section; the current
 * version number and edit distance; and every version, oldest first. When the top level and the last version differ
 * (a hand edit), the top level is current.
 */
export type BriefStep = Brief & {
  readonly sceneText?: SceneText;
  readonly version: number;
  readonly editDistance: number;
  readonly versions: readonly BriefVersion[];
};

const BriefStepExtrasSchema = z.object({
  sceneText: SceneTextSchema.optional(),
  version: z.int().min(1).optional(),
  editDistance: z.number().min(0).optional(),
  versions: z.array(BriefVersionSchema).optional(),
});

/** `steps/brief.json` data as `parseBriefStep` accepts it (T42 `pnpm cli schema step.brief`). */
export const BriefStepFileSchema = z.intersection(BriefSchema, BriefStepExtrasSchema);

/**
 * Reads `steps/brief.json` data. A file saved before T16 holds a plain Brief: it becomes version 1 with no scene
 * text (`createdAt` stands in for its version's time).
 */
export function parseBriefStep(data: unknown, createdAt: string): BriefStep {
  const brief = BriefSchema.parse(data);
  const extras = BriefStepExtrasSchema.parse(data);
  const versions = extras.versions ?? [
    {
      version: 1,
      source: 'generated' as const,
      createdAt,
      brief,
      ...(extras.sceneText === undefined ? {} : { sceneText: extras.sceneText }),
      editDistance: 0,
    },
  ];
  return {
    ...brief,
    ...(extras.sceneText === undefined ? {} : { sceneText: extras.sceneText }),
    version: extras.version ?? versions.at(-1)?.version ?? 1,
    editDistance: extras.editDistance ?? 0,
    versions,
  };
}

/** The Brief of a brief step, without the step's own fields. */
export function briefOf(step: BriefStep): Brief {
  return BriefSchema.parse(step);
}

/** A brief step whose current text is `version` (appended to the history). */
export function withBriefVersion(
  step: Pick<BriefStep, 'versions'> | undefined,
  version: BriefVersion,
): BriefStep {
  return {
    ...version.brief,
    ...(version.sceneText === undefined ? {} : { sceneText: version.sceneText }),
    version: version.version,
    editDistance: version.editDistance,
    versions: [...(step?.versions ?? []), version],
  };
}

/**
 * A text edit from the 20 s preview or the results page (T16, PRD F-5): the claim and the CTA label (primary locale),
 * and scene text by scene id, field and locale. Scene count, order and lengths are not editable.
 */
export const TextEditsSchema = z.object({
  claim: z.string().max(500).optional(),
  cta: z.string().max(500).optional(),
  scenes: z
    .record(
      IdSchema,
      z.partialRecord(SceneTextFieldSchema, z.partialRecord(LocaleSchema, z.string().max(1000))),
    )
    .optional(),
});
export type TextEdits = z.infer<typeof TextEditsSchema>;

/**
 * Open rule 1 or 2 flags in the fields the 20 s preview shows: the claim, the CTA and the scene text (D35; hooks never
 * pause). Any of them pauses the countdown and disables Render now until the user edits that line.
 */
export function previewBlockers(
  brief: Brief,
  sceneText: SceneText | undefined,
): (BriefFlag | OutputFlag)[] {
  return [
    ...brief.flags.filter(
      (flag) => (flag.field === 'claim' || flag.field === 'cta.label') && isRedFlag(flag),
    ),
    ...(sceneText?.flags ?? []).filter(isRedFlag),
  ];
}

/**
 * Whether an edit may empty a scene line (D36): a footage scene's lines (its footage carries it) and any line under the
 * main one; never the main line of a text card (hook, chapter, claim, CTA). The claim and the CTA are never emptied.
 */
export function allowsEmpty(kind: SceneKind, field: SceneTextField): boolean {
  return field === 'subtitle' || kind === 'showcase';
}
