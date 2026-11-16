import type { GuardrailFinding } from './types.js';

// Guardrail 5 (ARCHITECTURE §9, EVALS A10): banned words, configurable per workspace. There is no default
// list in the docs, so the default is empty and callers pass the workspace list.

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const HAS_CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** Each banned word or phrase found. Latin words match whole words, case-insensitively; CJK terms match anywhere. */
export function findBannedWords(text: string, banned: readonly string[]): GuardrailFinding[] {
  const findings: GuardrailFinding[] = [];
  for (const term of banned) {
    const trimmed = term.trim();
    if (trimmed === '') {
      continue;
    }
    const pattern = HAS_CJK.test(trimmed)
      ? new RegExp(escapeRegExp(trimmed), 'u')
      : new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(trimmed)}(?![\\p{L}\\p{N}])`, 'iu');
    const hit = pattern.exec(text);
    if (hit !== null) {
      findings.push({ rule: 5, reason: 'banned_word', text: hit[0] });
    }
  }
  return findings;
}
