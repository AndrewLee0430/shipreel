import { z } from 'zod';

// ARCHITECTURE §6 — shared primitives.

/** Phase 1.5 adds 'ja' and 'ko'. */
export const LocaleSchema = z.enum(['en', 'zh-TW']);
export type Locale = z.infer<typeof LocaleSchema>;

export const RatioSchema = z.enum(['9:16', '16:9', '4:5']);
export type Ratio = z.infer<typeof RatioSchema>;

/** Order of ratios in the PRD F-7 selector; used wherever output order must be deterministic. */
export const RATIO_ORDER: readonly Ratio[] = ['16:9', '9:16', '4:5'];

/** Video frame rate for every composition (ARCHITECTURE §5, PRD F-7). */
export const VIDEO_FPS = 30;

/** Non-empty identifier (kit, asset, brand kit, scene, short link…). */
export const IdSchema = z.string().min(1);

/** Human-facing text: trimmed, at least one visible character. */
export const NonEmptyTextSchema = z.string().trim().min(1);

/** http(s) URL. Other schemes (file:, javascript:, data:, …) are rejected; SSRF checks happen at capture time. */
export const HttpUrlSchema = z.url({
  protocol: /^https?$/,
  error: 'Expected an http or https URL',
});

export const HexColorSchema = z
  .string()
  .regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, 'Expected a hex color such as #1a2b3c');

const BOX_TOLERANCE = 1e-6;
const unitInterval = z.number().min(0).max(1);

/**
 * `[x, y, w, h]` in 0–1 coordinates normalized to the source frame.
 * The box must have a positive size and stay inside the frame.
 */
export const BoxSchema = z
  .tuple([unitInterval, unitInterval, unitInterval, unitInterval])
  .superRefine(([x, y, w, h], ctx) => {
    if (w <= 0 || h <= 0) {
      ctx.addIssue({ code: 'custom', message: 'Box width and height must be greater than 0' });
    }
    if (x + w > 1 + BOX_TOLERANCE || y + h > 1 + BOX_TOLERANCE) {
      ctx.addIssue({
        code: 'custom',
        message: 'Box must stay inside the frame (x + w ≤ 1 and y + h ≤ 1)',
      });
    }
  });
export type Box = z.infer<typeof BoxSchema>;

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * Counts user-perceived characters (grapheme clusters), so one CJK character, one accented letter
 * or one emoji (even a multi-code-point one) counts as 1. Used for PRD "字" limits.
 */
export function countCharacters(text: string): number {
  return Array.from(graphemes.segment(text)).length;
}

/** Array schema that rejects duplicate values. */
export function uniqueArray<T extends z.ZodArray>(schema: T): T {
  return schema.refine((items) => new Set(items).size === items.length, {
    error: 'Duplicate values are not allowed',
  });
}
