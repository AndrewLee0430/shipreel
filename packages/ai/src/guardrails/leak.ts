import type { GuardrailFinding } from './types.js';

// Guardrail 7 (ARCHITECTURE §9, PRD F-15, EVALS A15): no reference-site text in outputs. A shared run of
// ≥ 8 English words, or ≥ 12 Chinese characters, is removed and flagged.

export const LEAK_MIN_WORDS = 8;
export const LEAK_MIN_CJK_CHARS = 12;

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

interface Token {
  readonly norm: string;
  readonly start: number;
  readonly end: number;
}

function wordTokens(text: string): Token[] {
  const tokens: Token[] = [];
  for (const match of text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)) {
    if (CJK.test(match[0])) {
      continue;
    }
    tokens.push({
      norm: match[0].toLowerCase().replace(/’/g, "'"),
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  return tokens;
}

function cjkTokens(text: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  for (const char of text) {
    if (CJK.test(char)) {
      tokens.push({ norm: char, start: index, end: index + char.length });
    }
    index += char.length;
  }
  return tokens;
}

/** Longest common contiguous run of tokens; returns [start, length] in `a`. */
function longestRun(a: readonly Token[], b: readonly Token[]): [number, number] {
  let best: [number, number] = [0, 0];
  let previous = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i += 1) {
    const current = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j += 1) {
      if (a[i - 1]?.norm === b[j - 1]?.norm) {
        const run = (previous[j - 1] ?? 0) + 1;
        current[j] = run;
        if (run > best[1]) {
          best = [i - run, run];
        }
      }
    }
    previous = current;
  }
  return best;
}

/** The first leaked span (English or Chinese) at or above the threshold, as it appears in `text`. */
export function findReferenceLeak(text: string, referenceText: string): string | undefined {
  for (const [tokenize, min] of [
    [wordTokens, LEAK_MIN_WORDS],
    [cjkTokens, LEAK_MIN_CJK_CHARS],
  ] as const) {
    const ours = tokenize(text);
    const theirs = tokenize(referenceText);
    const [start, length] = longestRun(ours, theirs);
    if (length >= min) {
      const first = ours[start];
      const last = ours[start + length - 1];
      if (first !== undefined && last !== undefined) {
        return text.slice(first.start, last.end);
      }
    }
  }
  return undefined;
}

/** Removes every leaked span (repeatedly) and reports each one. */
export function removeReferenceLeaks(
  text: string,
  referenceText: string,
): { text: string; findings: GuardrailFinding[] } {
  let result = text;
  const findings: GuardrailFinding[] = [];
  for (
    let span = findReferenceLeak(result, referenceText);
    span !== undefined;
    span = findReferenceLeak(result, referenceText)
  ) {
    findings.push({ rule: 7, reason: 'reference_leak', text: span });
    result = result
      .replace(span, '')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  }
  return { text: result, findings };
}
