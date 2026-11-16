import type { GuardrailFinding } from './types.js';

// Guardrail 1 (ARCHITECTURE §9, PRD §2 principle 4, EVALS A01): numbers, percentages and comparatives that are
// not in `userProvidedFacts` are flagged. Numbers compare by value, so "100,000", "100k" and "10萬" match.

interface NumberToken {
  readonly raw: string;
  readonly value: number;
  readonly kind: 'plain' | 'percent' | 'multiplier';
}

const MULTIPLIERS: Record<string, number> = {
  k: 1e3,
  m: 1e6,
  b: 1e9,
  千: 1e3,
  萬: 1e4,
  万: 1e4,
  億: 1e8,
  亿: 1e8,
};

const NUMBER =
  /(?<![\p{L}\p{N}.])(\d+(?:[.,]\d+)*)(\s*(?:%|％|percent|per cent|x(?![a-z])|×|倍|k(?![a-z])|m(?![a-z])|b(?![a-z])|千|萬|万|億|亿))?/giu;

const CJK_MULTIPLIER = /[一二兩两三四五六七八九十百]+倍/gu;

const EN_COMPARATIVES =
  /\b(faster|fastest|quicker|quickest|better|best|easier|easiest|simpler|simplest|smarter|smartest|cheaper|cheapest|more powerful|most powerful|most advanced|industry[- ]leading|leading|unmatched|unbeatable|unrivall?ed|world'?s first|first[- ]ever|number one|#1|than ever|than before|outperforms?)\b/giu;

/**
 * 最 is a superlative except in 最新 / 最近 / 最後 / 最初 (latest, recent, last, first) and in 最多 / 最少
 * followed within a few characters by a number ("最多可匯出 100,000" = "up to 100,000"), where the number itself
 * is checked against the facts. 最多人使用 ("most used") has no number and stays flagged.
 */
const ZH_COMPARATIVES =
  /(更快|更好|更強|更强|更簡單|更简单|更輕鬆|更轻松|更省|第一|領先|领先|唯一|超越|勝過|胜过|最(?![新近後后初])(?![多少]\D{0,6}\d))/gu;

function parseNumbers(text: string): NumberToken[] {
  const tokens: NumberToken[] = [];
  for (const match of text.matchAll(NUMBER)) {
    const digits = match[1] ?? '';
    const suffix = (match[2] ?? '').trim().toLowerCase();
    // "1,234" is a thousands separator; "1.5" is a decimal; "1,5" is treated as a decimal.
    const normalized = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(digits)
      ? digits.replace(/,/g, '')
      : digits.replace(',', '.');
    let value = Number(normalized);
    if (!Number.isFinite(value)) {
      continue;
    }
    let kind: NumberToken['kind'] = 'plain';
    if (suffix === '%' || suffix === '％' || suffix.startsWith('per')) {
      kind = 'percent';
    } else if (suffix === 'x' || suffix === '×' || suffix === '倍') {
      kind = 'multiplier';
    } else if (suffix in MULTIPLIERS) {
      value *= MULTIPLIERS[suffix] ?? 1;
    }
    tokens.push({ raw: match[0].trim(), value, kind });
  }
  return tokens;
}

function sameNumber(a: NumberToken, b: NumberToken): boolean {
  return a.kind === b.kind && Math.abs(a.value - b.value) < 1e-9;
}

/** Flags every number, percentage, multiplier and comparative in `text` that the facts do not back. */
export function findUnverifiedClaims(text: string, facts: readonly string[]): GuardrailFinding[] {
  const factText = facts.join('\n');
  const factNumbers = parseNumbers(factText);
  const findings: GuardrailFinding[] = [];
  const seen = new Set<string>();
  const add = (finding: GuardrailFinding): void => {
    const key = `${finding.reason}:${finding.text.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      findings.push(finding);
    }
  };

  for (const token of parseNumbers(text)) {
    if (!factNumbers.some((fact) => sameNumber(fact, token))) {
      add({
        rule: 1,
        reason: token.kind === 'multiplier' ? 'comparative' : 'unverified_number',
        text: token.raw,
      });
    }
  }
  for (const match of text.matchAll(CJK_MULTIPLIER)) {
    if (!factText.includes(match[0])) {
      add({ rule: 1, reason: 'comparative', text: match[0] });
    }
  }
  const lowerFacts = factText.toLowerCase();
  for (const pattern of [EN_COMPARATIVES, ZH_COMPARATIVES]) {
    for (const match of text.matchAll(pattern)) {
      if (!lowerFacts.includes(match[0].toLowerCase())) {
        add({ rule: 1, reason: 'comparative', text: match[0] });
      }
    }
  }
  return findings;
}

/**
 * The numbers `after` states that `before` does not (compared by kind and value, each counted once), as written: the
 * numbers a user added in an edit. Only these count as user-provided facts (T16.1, PRD principle 4); a number the line
 * already held keeps its flag, so editing another word of a sentence never backs the model's number.
 */
export function addedNumbers(before: string, after: string): string[] {
  const left = parseNumbers(before);
  const added: string[] = [];
  for (const token of parseNumbers(after)) {
    const index = left.findIndex((old) => sameNumber(old, token));
    if (index >= 0) {
      left.splice(index, 1);
    } else if (!added.includes(token.raw)) {
      added.push(token.raw);
    }
  }
  return added;
}
