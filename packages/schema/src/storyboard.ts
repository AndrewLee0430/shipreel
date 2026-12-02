import { z } from 'zod';

import { StyleModeSchema, StyleParamsSchema } from './brand.js';
import { BoxSchema, IdSchema, LocaleSchema, NonEmptyTextSchema } from './primitives.js';
import { belowSource, ViewBoxSchema } from './framing.js';
import { ShotChoiceSchema, TransitionLevelSchema } from './shots.js';

// ARCHITECTURE §6 — Scene, Storyboard (PRD F-5, F-6).

/**
 * 'kinetic-text' is Phase 1.5: text-only video, so no scene may carry product footage. 'changelog' (Q3) groups the
 * key moments into numbered chapters, modelled on the founder's Opus benchmark.
 */
export const TemplateIdSchema = z.enum([
  'feature-drop',
  'improvements',
  'integration',
  'changelog',
  'kinetic-text',
]);
export type TemplateId = z.infer<typeof TemplateIdSchema>;

/** 'chapter': a changelog chapter card (numeral, title, one-line description) before that chapter's showcases. */
export const SceneKindSchema = z.enum(['hook', 'showcase', 'claim', 'cta', 'chapter']);
export type SceneKind = z.infer<typeof SceneKindSchema>;

export const SceneSourceSchema = z
  .object({
    assetId: IdSchema,
    startMs: z.int().min(0),
    endMs: z.int().min(0),
  })
  .refine((source) => source.endMs >= source.startMs, {
    error: 'endMs must not be before startMs',
    path: ['endMs'],
  });
export type SceneSource = z.infer<typeof SceneSourceSchema>;

export const ZoomKeyframeSchema = z.object({
  atMs: z.int().min(0),
  /** The view (T46: a full-bleed view may reach below the recording, `ViewBoxSchema`). */
  box: ViewBoxSchema,
});
export type ZoomKeyframe = z.infer<typeof ZoomKeyframeSchema>;

export const SceneZoomSchema = z
  .object({ keyframes: z.array(ZoomKeyframeSchema).min(1) })
  .refine(
    (zoom) =>
      zoom.keyframes.every((frame, i, all) => i === 0 || frame.atMs > (all[i - 1]?.atMs ?? -1)),
    { error: 'Zoom keyframes must be in strictly increasing atMs order', path: ['keyframes'] },
  );
export type SceneZoom = z.infer<typeof SceneZoomSchema>;

export const SceneSchema = z
  .object({
    id: IdSchema,
    kind: SceneKindSchema,
    /** At 30 fps (VIDEO_FPS). */
    durationFrames: z.int().positive(),
    source: SceneSourceSchema.optional(),
    /** Zoom boxes are regions of the source footage, so zoom needs a source. */
    zoom: SceneZoomSchema.optional(),
    /** Opaque or pixelated, never reversible (PRD F-5). Masks cover source footage, so they need a source. */
    masks: z.array(BoxSchema).optional(),
    captions: z.partialRecord(LocaleSchema, NonEmptyTextSchema),
    /**
     * Changelog lines (Q3): the small line above the main text (the intro's "<brand> · CHANGELOG", a showcase's
     * chapter name) and the line under it (the intro subtitle, a chapter's description, the outro tagline).
     */
    eyebrow: z.partialRecord(LocaleSchema, NonEmptyTextSchema).optional(),
    subtitle: z.partialRecord(LocaleSchema, NonEmptyTextSchema).optional(),
    /**
     * Q4: the outro subtitle is a tagline quoted verbatim from the user's own website (founder 2026-10-23), so
     * guardrail 1 and EVALS A01 treat it as backed. Only on the cta scene.
     */
    subtitleSource: z.literal('own-site').optional(),
    /** Changelog: the chapter (1-based) a chapter card opens or a showcase belongs to. */
    chapter: z.int().min(1).max(9).optional(),
    /**
     * The scene's key still: a settled frame of its source asset, in ms from the asset start, not from the scene
     * start, so a late-settling moment can still get a clean still outside its clip (ARCHITECTURE §8; BACKLOG D11).
     * Carousel pages and image cards show this frame; the cover and preview stills take the scene frame nearest it.
     */
    still: z.object({ atMs: z.int().min(0) }).optional(),
    /** Shot library picks (ARCHITECTURE §8, ADR 21). Without them the template defaults apply. */
    shot: ShotChoiceSchema.optional(),
  })
  .superRefine((scene, ctx) => {
    if (scene.shot?.camera !== undefined && scene.source === undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'a camera move needs a source',
        path: ['shot', 'camera'],
      });
    }
    if (
      scene.subtitleSource !== undefined &&
      (scene.kind !== 'cta' || scene.subtitle === undefined)
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'only the outro (cta) subtitle can be an own-site tagline',
        path: ['subtitleSource'],
      });
    }
    if (
      scene.zoom?.keyframes.some((frame) => belowSource(frame.box) > 0) === true &&
      (scene.shot?.framing !== 'bleed' || scene.shot.captionBand !== 'bottom')
    ) {
      ctx.addIssue({
        code: 'custom',
        message:
          'only a full-bleed showcase with its caption at the bottom may reach below the recording',
        path: ['zoom'],
      });
    }
    if (scene.kind === 'chapter' && scene.source !== undefined) {
      ctx.addIssue({ code: 'custom', message: 'a chapter card has no footage', path: ['source'] });
    }
    if (scene.source !== undefined) {
      return;
    }
    if (scene.still !== undefined) {
      ctx.addIssue({ code: 'custom', message: 'still needs a source', path: ['still'] });
    }
    if (scene.zoom !== undefined) {
      ctx.addIssue({ code: 'custom', message: 'zoom needs a source', path: ['zoom'] });
    }
    if (scene.masks !== undefined && scene.masks.length > 0) {
      ctx.addIssue({ code: 'custom', message: 'masks need a source', path: ['masks'] });
    }
  });
export type Scene = z.infer<typeof SceneSchema>;

/**
 * Storyboards saved before Q2 carry the UX3.1 motion level instead: 'bold' becomes 'varied' transitions, 'standard'
 * (never written, but valid) the default, which leaves the field out.
 */
function migrateMotion(input: unknown): unknown {
  if (typeof input !== 'object' || input === null || !('motion' in input)) {
    return input;
  }
  const { motion, ...rest } = input as Record<string, unknown>;
  return motion === 'bold' && !('transitions' in rest) ? { ...rest, transitions: 'varied' } : rest;
}

const StoryboardObjectSchema = z
  .object({
    kitId: IdSchema,
    version: z.int().min(1),
    templateId: TemplateIdSchema,
    templateVersion: NonEmptyTextSchema,
    /** 'creative' picks bolder shots (PRD F-15, MVP since PRD v1.7). */
    variant: StyleModeSchema,
    style: StyleParamsSchema.optional(),
    brandKitId: IdSchema,
    scenes: z.array(SceneSchema).min(1),
    audio: z
      .object({
        musicTrackId: IdSchema.optional(),
        sfx: z.boolean(),
      })
      .optional(),
    /** Absent = 'default'; only 'fewer' and 'varied' are ever written (see TransitionLevelSchema). */
    transitions: TransitionLevelSchema.optional(),
    /** The kit's release month (kit metadata, not a claim): the changelog intro's "<Month YYYY> release" pill. */
    release: z
      .object({ year: z.int().min(2000).max(2100), month: z.int().min(1).max(12) })
      .optional(),
  })
  .superRefine((storyboard, ctx) => {
    const seen = new Set<string>();
    storyboard.scenes.forEach((scene, i) => {
      if (seen.has(scene.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `Duplicate scene id "${scene.id}"`,
          path: ['scenes', i, 'id'],
        });
      }
      seen.add(scene.id);

      if (storyboard.templateId === 'kinetic-text' && scene.source !== undefined) {
        ctx.addIssue({
          code: 'custom',
          message: 'kinetic-text scenes must not have a source (no product footage)',
          path: ['scenes', i, 'source'],
        });
      }
    });
  });

export const StoryboardSchema = z.preprocess(migrateMotion, StoryboardObjectSchema);
export type Storyboard = z.infer<typeof StoryboardSchema>;

/** EVALS A08 / PRD F-7: videos are 15–30 s at 30 fps. */
export const VIDEO_MIN_FRAMES = 450;
export const VIDEO_MAX_FRAMES = 900;
/** Q3 (founder 2026-10-22): a 16:9 video may run up to 40 s; 9:16 and 4:5 stay ≤ 30 s (BACKLOG D22). */
export const VIDEO_MAX_FRAMES_WIDE = 1200;
/** The changelog template's 16:9 length: 25–40 s by chapter count. */
export const CHANGELOG_MIN_FRAMES = 750;
/** EVALS A07 / PRD F-6: with footage, product footage appears within 3 s. */
export const FIRST_FOOTAGE_MAX_FRAME = 90;
/** Changelog: the intro and the first chapter card come first, so footage starts by 5 s (BACKLOG D22). */
export const CHANGELOG_FIRST_FOOTAGE_MAX_FRAME = 150;
/**
 * The storyboard lands each showcase zoom this long before its key moment, so the moment plays zoomed in. A still
 * of the moment (carousel detail page) is therefore taken at the last zoom keyframe + ZOOM_LEAD_MS.
 */
export const ZOOM_LEAD_MS = 300;
/** Carousel pages and image cards never enlarge product footage more than this (PRD F-7 v1.7). */
export const STILL_UPSCALE_MAX = 1.3;
/** Recordings narrower than this are upscaled in 1080p videos; the CLI and web warn (PRD F-7 v1.7). */
export const SHARP_RECORDING_WIDTH = 1920;

/** EVALS A09: caption reading speed, characters per second (spaces not counted). */
export const READING_RATE: Readonly<Record<'en' | 'zh-TW', number>> = { en: 17, 'zh-TW': 9 };

/**
 * Operator masks per asset (PRD F-5), normalized to the asset frame. Until OCR suggestions exist (BACKLOG T3)
 * the operator provides them; the storyboard copies them into every scene that shows the asset, and GIF and
 * silent MP4 use the same boxes.
 */
export const AssetMasksSchema = z.record(IdSchema, z.array(BoxSchema));
export type AssetMasks = z.infer<typeof AssetMasksSchema>;

/**
 * The scene the music's drop lands on: the claim, or the outro (cta) of a storyboard without one (the changelog's
 * "Live now", Q3). The scene count when there is neither.
 */
export function dropSceneIndex(scenes: readonly { readonly kind: SceneKind }[]): number {
  const claim = scenes.findIndex((scene) => scene.kind === 'claim');
  if (claim >= 0) {
    return claim;
  }
  const cta = scenes.findIndex((scene) => scene.kind === 'cta');
  return cta >= 0 ? cta : scenes.length;
}
