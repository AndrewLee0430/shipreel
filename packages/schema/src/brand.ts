import { z } from 'zod';

import { HexColorSchema, HttpUrlSchema, IdSchema, NonEmptyTextSchema } from './primitives.js';

// ARCHITECTURE §6 — BrandKit, StyleOptions, StyleParams (PRD F-1, F-15).

export const BrandFontSchema = z
  .object({
    family: NonEmptyTextSchema,
    source: z.enum(['google', 'fallback', 'uploaded']),
    licenseAttested: z.boolean().optional(),
  })
  .refine((font) => font.source !== 'uploaded' || font.licenseAttested === true, {
    error: 'Uploaded fonts require licenseAttested: true (PRD F-1)',
    path: ['licenseAttested'],
  });
export type BrandFont = z.infer<typeof BrandFontSchema>;

/**
 * How the logo file reads (Q3, closes I2), measured by `prepareLogo` in packages/media: transparent around it (as
 * captured, or with its flat background cut out) and light or dark, or still on an opaque background it could not
 * lose (`plate`). Scenes draw a rounded plate behind it when `plate` is set or its tone clashes with the scene.
 */
export const LogoStyleSchema = z.object({
  tone: z.enum(['light', 'dark']),
  plate: z.boolean(),
  /** Width / height of the logo's visible pixels. */
  aspect: z.number().positive(),
});
export type LogoStyle = z.infer<typeof LogoStyleSchema>;

export const BrandKitSchema = z.object({
  id: IdSchema,
  /** Empty when there is no logo. */
  logoUrl: z.url().optional(),
  /** Absent on kits made before Q3: the logo is drawn as is. */
  logoStyle: LogoStyleSchema.optional(),
  /** 1–3 hex colors. */
  colors: z.array(HexColorSchema).min(1).max(3),
  font: BrandFontSchema,
  origin: z.enum(['url', 'screenshot', 'manual', 'reference', 'default']),
});
export type BrandKit = z.infer<typeof BrandKitSchema>;

export const StyleModeSchema = z.enum(['close', 'creative']);
export type StyleMode = z.infer<typeof StyleModeSchema>;

export const StyleOptionsSchema = z
  .object({
    referenceUrl: HttpUrlSchema.optional(),
    /** 'creative' moved into the MVP in PRD v1.7. */
    mode: StyleModeSchema,
    /** Defaults to false; the app sets it to true when the workspace has no brand of its own (PRD F-15). */
    useReferencePalette: z.boolean().default(false),
  })
  .refine((options) => !options.useReferencePalette || options.referenceUrl !== undefined, {
    error: 'useReferencePalette needs a referenceUrl',
    path: ['useReferencePalette'],
  });
export type StyleOptions = z.infer<typeof StyleOptionsSchema>;

/** Produced by `ingest.reference` from the reference site's computed styles. */
export const StyleParamsSchema = z.object({
  palette: z.array(HexColorSchema).min(1),
  fontClass: z.enum(['serif', 'sans', 'mono']),
  theme: z.enum(['light', 'dark']),
  radius: z.enum(['none', 'small', 'large']),
  density: z.enum(['compact', 'regular', 'airy']),
});
export type StyleParams = z.infer<typeof StyleParamsSchema>;
