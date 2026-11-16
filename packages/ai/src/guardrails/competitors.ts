import type { GuardrailFinding } from './types.js';

// Guardrail 2 (ARCHITECTURE §9, PRD F-4): competitor names and domains (parsed from `competitorUrls`)
// are removed from every output and flagged.

/** Second-level public suffixes where the brand is one label further left (e.g. acme.co.uk). */
const TWO_LEVEL_SUFFIXES = new Set([
  'co.uk',
  'com.tw',
  'com.au',
  'co.jp',
  'com.br',
  'co.nz',
  'com.sg',
  'com.hk',
  'org.uk',
  'co.kr',
]);

/** Terms to remove for each competitor URL: the hostname, the registrable domain and the brand label. */
export function competitorTerms(urls: readonly string[]): string[] {
  const terms = new Set<string>();
  for (const raw of urls) {
    let host: string;
    try {
      host = new URL(raw).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      continue;
    }
    const labels = host.split('.');
    const suffixLength =
      labels.length >= 3 && TWO_LEVEL_SUFFIXES.has(labels.slice(-2).join('.')) ? 2 : 1;
    const brand = labels[labels.length - suffixLength - 1];
    if (brand === undefined || brand.length < 3) {
      continue;
    }
    terms.add(host);
    terms.add(labels.slice(-(suffixLength + 1)).join('.'));
    terms.add(brand);
  }
  // Longest first, so "linear.app" is removed before "linear".
  return [...terms].sort((a, b) => b.length - a.length);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Removes competitor terms (case-insensitive, whole words) and reports each one found. */
export function removeCompetitors(
  text: string,
  terms: readonly string[],
): { text: string; findings: GuardrailFinding[] } {
  let result = text;
  const findings: GuardrailFinding[] = [];
  for (const term of terms) {
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(term)}(?![\\p{L}\\p{N}])`, 'giu');
    const hit = pattern.exec(result);
    if (hit !== null) {
      findings.push({ rule: 2, reason: 'competitor_name', text: hit[0] });
      result = result.replace(pattern, '');
    }
  }
  if (findings.length > 0) {
    result = result
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/\s+([,.;:!?，。！？])/g, '$1')
      .trim();
  }
  return { text: result, findings };
}
