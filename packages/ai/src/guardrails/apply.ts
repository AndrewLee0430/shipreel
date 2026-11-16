import type { BriefFlag, Locale } from '@shipreel/schema';

import { findBannedWords } from './banned.js';
import { findUnverifiedClaims } from './claims.js';
import { removeCompetitors } from './competitors.js';
import { removeReferenceLeaks } from './leak.js';
import { findSimplifiedChinese } from './simplified.js';
import type { GuardrailFinding } from './types.js';

// Runs the text guardrails on one output field, in a fixed order: remove competitor terms (2) and
// reference-site leaks (7), then flag unverified claims (1), simplified characters in zh-TW (4) and banned
// words (5). Length (3) and Instagram (6) depend on the format and run in the copy step.

export interface GuardrailContext {
  readonly locale: Locale;
  readonly facts: readonly string[];
  /** From competitorTerms(competitorUrls). */
  readonly competitorTerms: readonly string[];
  /** Reference page text, when a reference URL was captured. */
  readonly referenceText?: string;
  readonly bannedWords: readonly string[];
}

export function applyTextGuardrails(
  field: string,
  text: string,
  context: GuardrailContext,
): { text: string; flags: BriefFlag[] } {
  const findings: GuardrailFinding[] = [];
  let current = text;

  const competitors = removeCompetitors(current, context.competitorTerms);
  findings.push(...competitors.findings);
  current = competitors.text;

  if (context.referenceText !== undefined && context.referenceText !== '') {
    const leaks = removeReferenceLeaks(current, context.referenceText);
    findings.push(...leaks.findings);
    current = leaks.text;
  }

  // A removal that empties the field keeps the original text; the flag makes the user fix it.
  if (current.trim() === '') {
    current = text;
  }

  findings.push(...findUnverifiedClaims(current, context.facts));
  if (context.locale === 'zh-TW') {
    findings.push(...findSimplifiedChinese(current));
  }
  findings.push(...findBannedWords(current, context.bannedWords));

  return {
    text: current,
    flags: findings.map((finding) => ({ field, text: finding.text, reason: finding.reason })),
  };
}
