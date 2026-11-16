import type { Locale } from '@shipreel/schema';
import { countCharacters } from '@shipreel/schema';

// Guardrail 3 (ARCHITECTURE §9; PRD F-7, F-8; EVALS A03): per-format length limits. Over the limit, the
// text goes to LLM_MODEL_CHEAP to shorten and is checked again, at most `maxPasses` times.

export type LengthFormat =
  'x' | 'linkedin' | 'threads' | 'instagram' | 'shorts' | 'changelog_title' | 'newsletter';

export interface LengthMeasure {
  readonly count: number;
  readonly limit: number;
  readonly unit: 'weighted' | 'characters' | 'words';
  readonly ok: boolean;
}

/** PRD F-7 / F-8 limits. Newsletter: one paragraph, ≤ 80 English words or ≤ 120 Chinese characters. */
export const LENGTH_LIMITS = {
  x: 280,
  linkedin: 1300,
  threads: 500,
  instagram: 2200,
  shorts: 100,
  changelog_title: 60,
  newsletterWords: 80,
  newsletterCjkChars: 120,
} as const;

const X_URL_WEIGHT = 23;
const URL = /\bhttps?:\/\/\S+/giu;

/** twitter-text weighting: Latin-range code points count 1, everything else (CJK, emoji) counts 2. */
function xWeight(codePoint: number): number {
  const light =
    codePoint <= 0x10ff ||
    (codePoint >= 0x2000 && codePoint <= 0x200d) ||
    (codePoint >= 0x2010 && codePoint <= 0x201f) ||
    (codePoint >= 0x2032 && codePoint <= 0x2037);
  return light ? 1 : 2;
}

/** X weighted length: URLs count 23, CJK and emoji count 2. */
export function xWeightedLength(text: string): number {
  let total = 0;
  const withoutUrls = text.normalize('NFC').replace(URL, () => {
    total += X_URL_WEIGHT;
    return '';
  });
  for (const char of withoutUrls) {
    total += xWeight(char.codePointAt(0) ?? 0);
  }
  return total;
}

function wordCount(text: string): number {
  return text.split(/\s+/u).filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
}

export function measureLength(text: string, format: LengthFormat, locale: Locale): LengthMeasure {
  if (format === 'x') {
    const count = xWeightedLength(text);
    return { count, limit: LENGTH_LIMITS.x, unit: 'weighted', ok: count <= LENGTH_LIMITS.x };
  }
  if (format === 'newsletter') {
    if (locale === 'zh-TW') {
      const count = countCharacters(text.replace(/\s/g, ''));
      return {
        count,
        limit: LENGTH_LIMITS.newsletterCjkChars,
        unit: 'characters',
        ok: count <= LENGTH_LIMITS.newsletterCjkChars,
      };
    }
    const count = wordCount(text);
    return {
      count,
      limit: LENGTH_LIMITS.newsletterWords,
      unit: 'words',
      ok: count <= LENGTH_LIMITS.newsletterWords,
    };
  }
  const limit = LENGTH_LIMITS[format];
  const count = countCharacters(text);
  return { count, limit, unit: 'characters', ok: count <= limit };
}

export type Shortener = (text: string, measure: LengthMeasure) => Promise<string>;

/**
 * Keeps shortening until the text fits or `maxPasses` is used up (bounded loop, ARCHITECTURE §9.1).
 * Returns the last text and whether it fits; the caller flags a text that still does not fit.
 */
export async function enforceLength(
  text: string,
  format: LengthFormat,
  locale: Locale,
  shorten: Shortener,
  maxPasses = 2,
): Promise<{ text: string; measure: LengthMeasure; passes: number }> {
  return enforceMeasure(
    text,
    (current) => measureLength(current, format, locale),
    shorten,
    maxPasses,
  );
}

/** `enforceLength` with any measure: a scene line against its frozen reading limit (S7-W1.2). */
export async function enforceMeasure(
  text: string,
  measureOf: (text: string) => LengthMeasure,
  shorten: Shortener,
  maxPasses = 2,
): Promise<{ text: string; measure: LengthMeasure; passes: number }> {
  let current = text;
  let measure = measureOf(current);
  let passes = 0;
  while (!measure.ok && passes < maxPasses) {
    current = await shorten(current, measure);
    measure = measureOf(current);
    passes += 1;
  }
  return { text: current, measure, passes };
}
