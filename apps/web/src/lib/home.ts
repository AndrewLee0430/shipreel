import type { Ratio } from '@shipreel/schema';
import {
  AnglePrefillSchema,
  COMPETITOR_URLS_MAX,
  HexColorSchema,
  UPLOAD_LIMITS,
} from '@shipreel/schema';
import { z } from 'zod';

// The UX4 home (PRD §6 首頁, design/ux4-home.html) as data, shared by the page, its routes and their tests. Pure: no
// Node imports, so client components use it too. The 5 format chips are authoritative (ADR 24, PRD F-7); music and
// transitions are not asked here (upbeat and default, changed on results).

export const FORMAT_KEYS = ['16:9', '9:16', '4:5', 'carousel', 'posts'] as const;
export const FormatKeySchema = z.enum(FORMAT_KEYS);
export type FormatKey = z.infer<typeof FormatKeySchema>;

/** First default (PRD F-7): a 16:9 video, the carousel and the X + LinkedIn posts. */
export const DEFAULT_FORMATS: readonly FormatKey[] = ['16:9', 'carousel', 'posts'];

/** Formats a text-only kit (L0) cannot make: it has no product pixels (PRD §5). */
const VISUAL_FORMATS: ReadonlySet<FormatKey> = new Set(['16:9', '9:16', '4:5', 'carousel']);

/** "What did you ship?" is required, at most 5,000 characters (PRD F-2). */
export const TEXT_MAX = 5000;

/** Adds `https://` when the scheme is missing (PRD §6 brand bar, F-2); '' stays ''. */
export function normalizeUrl(value: string): string {
  const trimmed = value.trim();
  if (trimmed === '') {
    return '';
  }
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

/** The host of a URL for display (`vela.an-tho.com`), without scheme, `www.` or a trailing slash. */
export function hostOf(url: string): string {
  return (
    url
      .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
      .split(/[/?#]/)[0]
      ?.replace(/^www\./i, '') ?? url
  );
}

/**
 * L0 (PRD §5): nothing but text. A website counts once it is not known to be blocked: a blocked capture gives no
 * product pixels (ARCHITECTURE §6 `inputLevel` takes the URL as given, so callers drop a blocked one).
 */
export function isTextOnly(input: {
  readonly uploads: number;
  readonly website: string;
  readonly websiteBlocked: boolean;
}): boolean {
  return input.uploads === 0 && (input.website.trim() === '' || input.websiteBlocked);
}

export function isLocked(format: FormatKey, textOnly: boolean): boolean {
  return textOnly && VISUAL_FORMATS.has(format);
}

/** The chips the kit will make: locked chips drop out, in chip order. */
export function effectiveFormats(formats: readonly FormatKey[], textOnly: boolean): FormatKey[] {
  return FORMAT_KEYS.filter((format) => formats.includes(format) && !isLocked(format, textOnly));
}

export function toggleFormat(formats: readonly FormatKey[], format: FormatKey): FormatKey[] {
  return formats.includes(format)
    ? formats.filter((candidate) => candidate !== format)
    : FORMAT_KEYS.filter((candidate) => candidate === format || formats.includes(candidate));
}

/** The chips as CLI output flags (the one place inputs are validated, `parseKitArgs`). */
export function formatArgs(formats: readonly FormatKey[]): string[] {
  const ratios = formats.filter((format): format is Ratio => format.includes(':'));
  return [
    '--video',
    ratios.join(',') || 'none',
    ...(formats.includes('carousel') ? ['--carousel'] : []),
    '--copy',
    formats.includes('posts') ? 'x,linkedin' : 'none',
  ];
}

/** The primary button follows the toggle (PRD §6): Create kit ↔ Find 3 angles first. */
export type HomeAction = 'create' | 'angles';

export function primaryAction(findAngles: boolean): HomeAction {
  return findAngles ? 'angles' : 'create';
}

/** Up to 3 competitor URLs (PRD F-4; the UX4 home sends none since S7-W4 U2), normalized, blanks dropped. */
export function competitorUrls(fields: readonly string[]): string[] {
  return [...new Set(fields.map(normalizeUrl).filter((url) => url !== ''))].slice(
    0,
    COMPETITOR_URLS_MAX,
  );
}

export type HomeProblem = 'text' | 'too_long' | 'formats' | 'uploading';

/** Why the primary button is off, or undefined when it can go. */
export function homeProblem(input: {
  readonly text: string;
  readonly formats: readonly FormatKey[];
  readonly uploading: boolean;
}): HomeProblem | undefined {
  if (input.uploading) {
    return 'uploading';
  }
  if (input.text.trim() === '') {
    return 'text';
  }
  if (input.text.length > TEXT_MAX) {
    return 'too_long';
  }
  return input.formats.length === 0 ? 'formats' : undefined;
}

/** Screenshots allowed in one kit (PRD F-2). */
export const SCREENSHOTS_MAX = UPLOAD_LIMITS.screenshotsMax;

/** The upload kind a dropped file goes to, by extension; undefined for anything else. */
export function uploadKindOf(name: string): 'recording' | 'screenshot' | undefined {
  const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
  if ((UPLOAD_LIMITS.recordingExtensions as readonly string[]).includes(extension)) {
    return 'recording';
  }
  if ((UPLOAD_LIMITS.screenshotExtensions as readonly string[]).includes(extension)) {
    return 'screenshot';
  }
  return undefined;
}

/** Recordings narrower than this get the "zoomed shots may look soft" hint (PRD §6). */
export const SHARP_WIDTH = 1920;

/** What the home sends to start a kit or the angles research. */
export const HomeRequestSchema = z.object({
  text: z.string().trim().min(1).max(TEXT_MAX),
  website: z.string().trim().default(''),
  referenceUrl: z.string().trim().default(''),
  uploadIds: z
    .array(z.string().min(1))
    .max(SCREENSHOTS_MAX + 1)
    .default([]),
  logoId: z.string().min(1).optional(),
  /** The main color set by hand first, then the captured ones (PRD F-1: the brand kit is editable). */
  brandColors: z.array(HexColorSchema).min(1).max(3).optional(),
  formats: z.array(FormatKeySchema).min(1),
  competitorUrls: z.array(z.string().trim().min(1)).max(COMPETITOR_URLS_MAX).default([]),
});
export type HomeRequest = z.input<typeof HomeRequestSchema>;

/**
 * "Use this angle" (PRD §6 角度頁, F-4): the angle's source (`<research id>#<card>`), claim, hook and tone, the
 * brief's typed angle input (T30); the formats stay as on home.
 */
export const KitRequestSchema = HomeRequestSchema.extend({ angle: AnglePrefillSchema.optional() });
export type KitRequest = z.input<typeof KitRequestSchema>;
