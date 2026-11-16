import { z } from 'zod';

import { BrandKitSchema } from './brand.js';
import { AssetKindSchema } from './ingest.js';
import { OutputSpecSchema } from './output.js';
import { IdSchema } from './primitives.js';
import { StoryboardSchema } from './storyboard.js';

// Composition props (ARCHITECTURE §8, frontend rules): Storyboard + BrandKit + OutputSpec, plus an asset
// manifest that tells the composition where each asset's pixels are served from and their size (needed to
// apply normalized zoom and mask boxes). The manifest is an addition to the documented props (BACKLOG D7).

export const RenderAssetSchema = z.object({
  kind: AssetKindSchema,
  /** URL the renderer can fetch: a signed storage URL in production, a local http URL in development. */
  src: z.string().min(1),
  width: z.int().positive(),
  height: z.int().positive(),
  /** 0 for screenshots. */
  durationMs: z.int().min(0),
});
export type RenderAsset = z.infer<typeof RenderAssetSchema>;

export const RenderAssetsSchema = z.record(IdSchema, RenderAssetSchema);
export type RenderAssets = z.infer<typeof RenderAssetsSchema>;

export const CompositionPropsSchema = z
  .object({
    storyboard: StoryboardSchema,
    brandKit: BrandKitSchema,
    spec: OutputSpecSchema,
    assets: RenderAssetsSchema,
    /** Background music (PRD F-9). Absent until a licensed library exists (BACKLOG H7): videos render silent. */
    music: z.object({ src: z.string().min(1) }).optional(),
  })
  .superRefine((props, ctx) => {
    props.storyboard.scenes.forEach((scene, index) => {
      if (scene.source !== undefined && !(scene.source.assetId in props.assets)) {
        ctx.addIssue({
          code: 'custom',
          message: `asset "${scene.source.assetId}" has no entry in the asset manifest`,
          path: ['storyboard', 'scenes', index, 'source', 'assetId'],
        });
      }
    });
  });
export type CompositionProps = z.infer<typeof CompositionPropsSchema>;

/** One file written by the render step (ARCHITECTURE §5 step 7). The carousel PDF is its own entry. */
export const RenderedFileSchema = z.object({
  kind: z.enum([
    'video',
    'thumbnail',
    'carousel_page',
    'carousel_pdf',
    'image_card',
    'gif',
    'silent_mp4',
  ]),
  spec: OutputSpecSchema,
  path: z.string().min(1),
  bytes: z.int().min(0),
  /** Render or encode time; 0 when an existing file with the same hash was reused. */
  seconds: z.number().min(0),
  reused: z.boolean(),
  /** Output hash (ARCHITECTURE §5: inputs → same file). */
  hash: z.string().min(1),
});
export type RenderedFile = z.infer<typeof RenderedFileSchema>;

/** Props for one carousel page (renderStill). */
export const CarouselPagePropsSchema = z.object({
  composition: CompositionPropsSchema,
  page: z.int().min(0),
});
export type CarouselPageProps = z.infer<typeof CarouselPagePropsSchema>;
