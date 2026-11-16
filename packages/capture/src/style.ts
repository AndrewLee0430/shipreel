import { isNeutralColor, toHex } from '@shipreel/media';
import type { BrandFont, StyleParams } from '@shipreel/schema';

// Pure helpers that turn computed-style samples into brand colors, a brand font and StyleParams
// (PRD F-1, F-15; ARCHITECTURE §5 `ingest.url`, `ingest.reference`).

export type Rgb = readonly [number, number, number];

export interface ColorSample {
  /** Already normalized to sRGB by the in-page sampler. */
  readonly rgb: Rgb;
  readonly weight: number;
}

/** Popular Google Fonts families. A site using one of these gets `source: 'google'`. */
const GOOGLE_FONTS = new Set(
  [
    'inter',
    'roboto',
    'open sans',
    'lato',
    'montserrat',
    'poppins',
    'noto sans',
    'noto sans tc',
    'noto serif',
    'noto serif tc',
    'source sans 3',
    'source serif 4',
    'nunito',
    'nunito sans',
    'raleway',
    'work sans',
    'ibm plex sans',
    'ibm plex serif',
    'ibm plex mono',
    'dm sans',
    'dm serif display',
    'manrope',
    'plus jakarta sans',
    'space grotesk',
    'space mono',
    'merriweather',
    'playfair display',
    'lora',
    'pt serif',
    'pt sans',
    'jetbrains mono',
    'fira code',
    'fira sans',
    'roboto mono',
    'outfit',
    'figtree',
    'geist',
    'geist mono',
    'rubik',
    'karla',
    'barlow',
    'mulish',
    'fraunces',
    'crimson pro',
  ].map((name) => name.toLowerCase()),
);

const GENERIC_FAMILIES = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-sans-serif',
  'ui-serif',
  'ui-monospace',
  '-apple-system',
  'blinkmacsystemfont',
]);

const MONO_NAMES = /mono|courier|consolas|menlo|monaco|code/i;
const SERIF_NAMES =
  /georgia|times|garamond|merriweather|playfair|lora|baskerville|cambria|didot|bodoni|caslon|crimson|fraunces|serif display|pt serif|noto serif|source serif|ibm plex serif/i;

/** Font family names from a CSS font-family value, without quotes. */
export function parseFontFamilies(value: string): string[] {
  return value
    .split(',')
    .map((part) => part.trim().replace(/^["']|["']$/g, ''))
    .filter((part) => part.length > 0);
}

/** serif / sans / mono from a CSS font-family list; the first decisive family wins. */
export function classifyFont(value: string): StyleParams['fontClass'] {
  for (const family of parseFontFamilies(value)) {
    const lower = family.toLowerCase();
    if (lower === 'monospace' || lower === 'ui-monospace' || MONO_NAMES.test(family)) {
      return 'mono';
    }
    if (lower === 'sans-serif' || lower === 'ui-sans-serif' || /\bsans\b/i.test(family)) {
      return 'sans';
    }
    if (lower === 'serif' || lower === 'ui-serif' || SERIF_NAMES.test(family)) {
      return 'serif';
    }
  }
  return 'sans';
}

/**
 * The brand font: the first named family. Google Fonts families keep their name (`source: 'google'`);
 * anything else maps to the closest open font by class (`source: 'fallback'`, PRD F-1).
 */
export function chooseBrandFont(
  fontFamilyValue: string,
  googleFamiliesOnPage: readonly string[],
): BrandFont {
  const named = parseFontFamilies(fontFamilyValue).find(
    (family) => !GENERIC_FAMILIES.has(family.toLowerCase()),
  );
  const loaded = new Set(googleFamiliesOnPage.map((family) => family.toLowerCase()));
  if (
    named !== undefined &&
    (loaded.has(named.toLowerCase()) || GOOGLE_FONTS.has(named.toLowerCase()))
  ) {
    return { family: named, source: 'google' };
  }
  const fontClass = classifyFont(fontFamilyValue);
  const family =
    fontClass === 'serif' ? 'Noto Serif' : fontClass === 'mono' ? 'JetBrains Mono' : 'Inter';
  return { family, source: 'fallback' };
}

/** Family names requested from fonts.googleapis.com (css and css2 URLs). */
export function googleFamiliesFromUrls(urls: readonly string[]): string[] {
  const families: string[] = [];
  for (const raw of urls) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    if (url.hostname !== 'fonts.googleapis.com') {
      continue;
    }
    for (const value of url.searchParams.getAll('family')) {
      for (const part of value.split('|')) {
        const name = part.split(':')[0]?.replace(/\+/g, ' ').trim();
        if (name !== undefined && name.length > 0) {
          families.push(name);
        }
      }
    }
  }
  return families;
}

function colorDistance(a: Rgb, b: Rgb): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** Colored samples closer than this (RGB units) count as one brand color. */
const MERGE_DISTANCE = 40;
/**
 * A merged color needs at least this share of all colored weight (P0-5.2). Decorations such as CSS-drawn
 * window-control dots (usefathom.com: ~0.007 % of the screenshot) fall below it; an accent spread thin across
 * many links or badges still merges into one group above it.
 */
const MIN_BRAND_SHARE = 0.01;

/** Up to `max` brand colors: clearly colored samples, merged when close, heaviest first, negligible ones dropped. */
export function pickBrandColors(samples: readonly ColorSample[], max = 3): string[] {
  const groups: { rgb: Rgb; weight: number }[] = [];
  let total = 0;
  for (const sample of samples) {
    if (sample.weight <= 0 || isNeutralColor(...sample.rgb)) {
      continue;
    }
    total += sample.weight;
    const group = groups.find(
      (existing) => colorDistance(existing.rgb, sample.rgb) < MERGE_DISTANCE,
    );
    if (group === undefined) {
      groups.push({ rgb: sample.rgb, weight: sample.weight });
    } else {
      group.weight += sample.weight;
    }
  }
  return groups
    .filter((group) => group.weight >= total * MIN_BRAND_SHARE)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, max)
    .map((group) => toHex(...group.rgb));
}

/** WCAG relative luminance, 0–1. */
export function luminance([r, g, b]: Rgb): number {
  const channel = (value: number): number => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function median(values: readonly number[]): number | undefined {
  if (values.length === 0) {
    return undefined;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

export interface ReferenceSamples {
  readonly background: Rgb;
  readonly text: Rgb;
  readonly accents: readonly ColorSample[];
  readonly headingFont: string;
  readonly bodyFont: string;
  /** border-radius in px of buttons, inputs and cards. */
  readonly radii: readonly number[];
  /** Vertical padding + margin in px of containers: sections, articles, headers, footers and cards. */
  readonly spacings: readonly number[];
}

/**
 * StyleParams from reference-page samples. Cutoffs (conservative defaults, to be checked by EVALS B08):
 * radius 0 → none, ≤ 8 px → small, otherwise large; median container spacing < 40 px → compact,
 * ≤ 120 px → regular, otherwise airy; background luminance < 0.4 → dark.
 */
export function deriveStyleParams(samples: ReferenceSamples): StyleParams {
  const palette = [toHex(...samples.background), toHex(...samples.text)];
  for (const accent of pickBrandColors(samples.accents, 3)) {
    if (!palette.includes(accent)) {
      palette.push(accent);
    }
  }
  const radius = median(samples.radii);
  const spacing = median(samples.spacings);
  return {
    palette,
    fontClass: classifyFont(
      samples.headingFont.length > 0 ? samples.headingFont : samples.bodyFont,
    ),
    theme: luminance(samples.background) < 0.4 ? 'dark' : 'light',
    radius: radius === undefined ? 'small' : radius < 1 ? 'none' : radius <= 8 ? 'small' : 'large',
    density:
      spacing === undefined
        ? 'regular'
        : spacing < 40
          ? 'compact'
          : spacing <= 120
            ? 'regular'
            : 'airy',
  };
}
