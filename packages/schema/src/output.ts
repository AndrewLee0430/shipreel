import { z } from 'zod';

import type { InputLevel } from './kit-input.js';
import { CopyPlatformSchema } from './platforms.js';
import type { Locale, Ratio } from './primitives.js';
import { LocaleSchema, RATIO_ORDER, RatioSchema, uniqueArray } from './primitives.js';

// ARCHITECTURE §6 — OutputSelection, OutputSpec (PRD F-7); plan tiers from BUSINESS_OVERVIEW §7.1.

export const ImageCardRatioSchema = RatioSchema.extract(['16:9', '4:5']);
export type ImageCardRatio = z.infer<typeof ImageCardRatioSchema>;

const OutputSelectionFieldsSchema = z.object({
  /** Empty = no video (credit rules in BUSINESS_OVERVIEW §7.2). */
  videoRatios: uniqueArray(z.array(RatioSchema)),
  carousel: z.boolean(),
  imageCardRatios: uniqueArray(z.array(ImageCardRatioSchema)),
  /** GIF plus a silent MP4 of the same clip. */
  gif: z.boolean(),
  copyPlatforms: uniqueArray(z.array(CopyPlatformSchema)),
  changelog: z.boolean(),
  newsletter: z.boolean(),
  /** At least one. The first locale is the primary one. */
  locales: uniqueArray(z.array(LocaleSchema).min(1)),
});

type SelectionFlags = Omit<z.infer<typeof OutputSelectionFieldsSchema>, 'locales'>;

/** The user's format selection. The workspace remembers the last one as the next default. */
export const OutputSelectionSchema = OutputSelectionFieldsSchema.refine(
  (selection) => hasVisualOutputs(selection) || hasTextOutputs(selection),
  { error: 'Select at least one output format (PRD F-7)' },
);
export type OutputSelection = z.infer<typeof OutputSelectionSchema>;

export function hasVisualOutputs(selection: SelectionFlags): boolean {
  return (
    selection.videoRatios.length > 0 ||
    selection.carousel ||
    selection.imageCardRatios.length > 0 ||
    selection.gif
  );
}

export function hasTextOutputs(selection: SelectionFlags): boolean {
  return selection.copyPlatforms.length > 0 || selection.changelog || selection.newsletter;
}

/** Text-only kit: skips storyboard and render (ARCHITECTURE §5). */
export function isTextOnlySelection(selection: SelectionFlags): boolean {
  return !hasVisualOutputs(selection) && hasTextOutputs(selection);
}

const VISUAL_FIELDS = ['videoRatios', 'carousel', 'imageCardRatios', 'gif'] as const;

/**
 * OutputSelection rules for a kit at the given input level. Without product visuals (L0) the MVP
 * allows only copyPlatforms, changelog and newsletter (PRD §5, F-7).
 */
export function outputSelectionSchemaFor(level: InputLevel): typeof OutputSelectionSchema {
  if (level !== 'L0') {
    return OutputSelectionSchema;
  }
  return OutputSelectionSchema.superRefine((selection, ctx) => {
    for (const field of VISUAL_FIELDS) {
      const value = selection[field];
      const selected = typeof value === 'boolean' ? value : value.length > 0;
      if (selected) {
        ctx.addIssue({
          code: 'custom',
          message:
            'Text-only (L0) kits can select only copyPlatforms, changelog and newsletter in the MVP',
          path: [field],
        });
      }
    }
  });
}

/**
 * First-time default from ARCHITECTURE §6: 16:9 video + carousel + X and LinkedIn copy, everything
 * else off. For L0 kits the visual formats are dropped so the default stays valid.
 */
export function defaultOutputSelection(options: {
  locale: Locale;
  level: InputLevel;
}): OutputSelection {
  const textOnly = options.level === 'L0';
  return {
    videoRatios: textOnly ? [] : ['16:9'],
    carousel: !textOnly,
    imageCardRatios: [],
    gif: false,
    copyPlatforms: ['x', 'linkedin'],
    changelog: false,
    newsletter: false,
    locales: [options.locale],
  };
}

export const OutputKindSchema = z.enum([
  'video',
  'thumbnail',
  'carousel',
  'image_card',
  'gif',
  'silent_mp4',
]);
export type OutputKind = z.infer<typeof OutputKindSchema>;

export const ResolutionSchema = z.enum(['720p', '1080p']);
export type Resolution = z.infer<typeof ResolutionSchema>;

const SOURCE_ASPECT_KINDS: readonly OutputKind[] = ['gif', 'silent_mp4'];

/** One visual output expanded from an OutputSelection. */
export const OutputSpecSchema = z
  .object({
    kind: OutputKindSchema,
    /** Omitted for gif and silent_mp4, which keep the source aspect ratio. */
    ratio: RatioSchema.optional(),
    locale: LocaleSchema,
    resolution: ResolutionSchema,
    watermark: z.boolean(),
  })
  .superRefine((spec, ctx) => {
    const sourceAspect = SOURCE_ASPECT_KINDS.includes(spec.kind);
    if (sourceAspect && spec.ratio !== undefined) {
      ctx.addIssue({
        code: 'custom',
        message: `${spec.kind} keeps the source aspect ratio; omit ratio`,
        path: ['ratio'],
      });
    }
    if (!sourceAspect && spec.ratio === undefined) {
      ctx.addIssue({ code: 'custom', message: `${spec.kind} needs a ratio`, path: ['ratio'] });
    }
    if (spec.kind === 'carousel' && spec.ratio !== undefined && spec.ratio !== '4:5') {
      ctx.addIssue({ code: 'custom', message: 'carousel is 4:5 only', path: ['ratio'] });
    }
    if (spec.kind === 'image_card' && spec.ratio === '9:16') {
      ctx.addIssue({ code: 'custom', message: 'image cards are 16:9 or 4:5', path: ['ratio'] });
    }
  });
export type OutputSpec = z.infer<typeof OutputSpecSchema>;

/** Plan tiers (BUSINESS_OVERVIEW §7.1). */
export const PlanIdSchema = z.enum(['free', 'single_kit', 'team', 'studio']);
export type PlanId = z.infer<typeof PlanIdSchema>;

/** Free plan: 720p and a watermark on every visual format (PRD F-7, BUSINESS_OVERVIEW §7.1). */
export function renderQualityForPlan(plan: PlanId): Pick<OutputSpec, 'resolution' | 'watermark'> {
  return plan === 'free'
    ? { resolution: '720p', watermark: true }
    : { resolution: '1080p', watermark: false };
}

function inRatioOrder<R extends Ratio>(selected: readonly R[]): R[] {
  return RATIO_ORDER.filter((ratio): ratio is R => (selected as readonly Ratio[]).includes(ratio));
}

/**
 * Expands a selection into the visual outputs to produce (ARCHITECTURE §5 step 7). Only selected
 * formats appear. Order is deterministic: kind, then locale, then ratio in PRD F-7 order.
 * - video: one per ratio × locale, each with one thumbnail (cover).
 * - carousel: one 4:5 set per locale. image_card: one per ratio × locale.
 * - gif: one GIF and one silent MP4 at source aspect. They carry no captions, so they are made
 *   once, under the primary (first) locale.
 * Text formats (copy, changelog, newsletter) are TextOutputs, not OutputSpecs.
 */
export function expandOutputSelection(selection: OutputSelection, plan: PlanId): OutputSpec[] {
  const { locales, carousel, gif, videoRatios, imageCardRatios } =
    OutputSelectionSchema.parse(selection);
  const quality = renderQualityForPlan(plan);
  const videos = inRatioOrder(videoRatios);
  const cards = inRatioOrder(imageCardRatios);
  const specs: OutputSpec[] = [];

  for (const locale of locales) {
    for (const ratio of videos) {
      specs.push({ kind: 'video', ratio, locale, ...quality });
    }
  }
  for (const locale of locales) {
    for (const ratio of videos) {
      specs.push({ kind: 'thumbnail', ratio, locale, ...quality });
    }
  }
  if (carousel) {
    for (const locale of locales) {
      specs.push({ kind: 'carousel', ratio: '4:5', locale, ...quality });
    }
  }
  for (const locale of locales) {
    for (const ratio of cards) {
      specs.push({ kind: 'image_card', ratio, locale, ...quality });
    }
  }
  const [primaryLocale] = locales;
  if (gif && primaryLocale !== undefined) {
    specs.push({ kind: 'gif', locale: primaryLocale, ...quality });
    specs.push({ kind: 'silent_mp4', locale: primaryLocale, ...quality });
  }
  return specs;
}
