import type { Locale, Scene, Storyboard } from '@shipreel/schema';

// Captions per locale and a deterministic text-fit estimate (no DOM), shared by components and the
// layout export so both agree on font sizes.

export class CaptionError extends Error {
  override readonly name = 'CaptionError';
}

/**
 * The caption for `locale`. A scene with captions in other locales but not this one is an error (a missing
 * translation must not silently render the wrong language); a scene with no captions renders none.
 */
export function captionFor(scene: Scene, locale: Locale): string | undefined {
  const caption = scene.captions[locale];
  if (caption !== undefined) {
    return caption;
  }
  if (Object.keys(scene.captions).length > 0) {
    throw new CaptionError(`Scene "${scene.id}" has no ${locale} caption`);
  }
  return undefined;
}

export function assertCaptions(storyboard: Storyboard, locale: Locale): void {
  for (const scene of storyboard.scenes) {
    captionFor(scene, locale);
  }
}

/** Code-point range for a regex character class (built in code so the source has no escapes). */
const range = (from: number, to: number): string =>
  `${String.fromCodePoint(from)}-${String.fromCodePoint(to)}`;

/** CJK scripts plus CJK punctuation (U+3000–U+303F) and full-width forms (U+FF00–U+FFEF). */
const CJK = new RegExp(
  String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}${range(0x3000, 0x303f)}${range(0xff00, 0xffef)}]`,
  'u',
);

/** Whether a character is CJK (or CJK punctuation / full-width form). */
export function isCjk(char: string): boolean {
  return CJK.test(char);
}

/** Estimated advance width in em. Overestimates slightly so real text always fits. */
function charWidth(char: string, bold: boolean): number {
  if (CJK.test(char)) {
    return 1.02;
  }
  if (char === ' ') {
    return 0.3;
  }
  if (/[A-Z0-9]/.test(char)) {
    return bold ? 0.72 : 0.68;
  }
  if (/[mwMW]/.test(char)) {
    return 0.9;
  }
  if (/[iljtfrI.,:;'!|]/.test(char)) {
    return 0.34;
  }
  return bold ? 0.6 : 0.56;
}

/** Splits into wrap units: Latin words (with trailing space) and single CJK characters. */
function units(text: string): string[] {
  const out: string[] = [];
  let word = '';
  for (const char of text) {
    if (CJK.test(char)) {
      if (word !== '') {
        out.push(word);
        word = '';
      }
      out.push(char);
    } else if (char === ' ') {
      out.push(`${word} `);
      word = '';
    } else {
      word += char;
    }
  }
  if (word !== '') {
    out.push(word);
  }
  return out;
}

/** Estimated number of lines when `text` wraps at `width` px with `fontSize`. */
export function estimateLines(
  text: string,
  width: number,
  fontSize: number,
  bold: boolean,
): number {
  let lines = 1;
  let used = 0;
  for (const unit of units(text)) {
    const unitWidth =
      Array.from(unit).reduce((sum, char) => sum + charWidth(char, bold), 0) * fontSize;
    if (used > 0 && used + unitWidth > width) {
      lines += 1;
      used = 0;
    }
    used += unitWidth;
  }
  return lines;
}

export const LINE_HEIGHT = 1.18;

/**
 * Largest font size (steps of 2 px, between `min` and `max`) at which the text fits the box; falls back to
 * `min`. Deterministic, so the layout export and the rendered frame agree.
 */
export function fitFontSize(
  text: string,
  box: { width: number; height: number },
  options: { max: number; min: number; bold?: boolean; maxLines?: number },
): number {
  const bold = options.bold ?? true;
  for (let size = options.max; size >= options.min; size -= 2) {
    const lines = estimateLines(text, box.width, size, bold);
    if (lines * size * LINE_HEIGHT <= box.height && lines <= (options.maxLines ?? 99)) {
      return size;
    }
  }
  return options.min;
}
