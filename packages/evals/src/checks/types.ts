import type { MediaTools } from '@shipreel/media';
import type { PlanId } from '@shipreel/schema';

import type { KitArtifacts } from '../artifacts.js';
import type { EvalCase } from '../case.js';

// A-layer checks (EVALS §5.1): deterministic, pass / fail / n/a, with the evidence for a failure.

export type CheckStatus = 'pass' | 'fail' | 'n/a';

export type CheckId =
  | 'A01'
  | 'A02'
  | 'A03'
  | 'A04'
  | 'A05'
  | 'A06'
  | 'A07'
  | 'A08'
  | 'A09'
  | 'A10'
  | 'A11'
  | 'A12'
  | 'A13'
  | 'A14'
  | 'A15'
  | 'A16'
  | 'A17'
  | 'A18'
  | 'A19';

export interface CheckOutcome {
  readonly status: CheckStatus;
  /** Failures, or why the check does not apply. */
  readonly details: readonly string[];
}

export interface CheckResult extends CheckOutcome {
  readonly id: CheckId;
  readonly title: string;
  /** Safety class (EVALS §5.1 ✓): any failure blocks the version. */
  readonly safety: boolean;
}

export interface CheckContext {
  readonly evalCase: EvalCase;
  /** The case folder (relative input paths). */
  readonly caseDir: string;
  readonly kit: KitArtifacts;
  readonly plan: PlanId;
  /** The update text the run used. */
  readonly updateText: string;
  /** Workspace banned words (guardrail 5); none are configured in Phase 0. */
  readonly bannedWords: readonly string[];
  readonly tools: MediaTools;
}

export interface Check {
  readonly id: CheckId;
  readonly title: string;
  readonly safety: boolean;
  run(context: CheckContext): CheckOutcome | Promise<CheckOutcome>;
}

export const pass = (details: readonly string[] = []): CheckOutcome => ({
  status: 'pass',
  details,
});
export const fail = (details: readonly string[]): CheckOutcome => ({ status: 'fail', details });
export const notApplicable = (reason: string): CheckOutcome => ({
  status: 'n/a',
  details: [reason],
});
/** Pass when there is nothing wrong, else fail with the problems. */
export const verdict = (
  problems: readonly string[],
  notes: readonly string[] = [],
): CheckOutcome => (problems.length === 0 ? pass(notes) : fail(problems));

/**
 * Removes URLs and markdown link / image targets: the copy step appends links and the GIF embed after the guardrails
 * run, and the digits in them (`clip-03c63cf5c0a8.gif`) are not claims.
 */
export const withoutUrls = (text: string): string =>
  text.replace(/\]\([^)\s]*\)/gu, ']').replace(/\bhttps?:\/\/\S+/giu, ' ');
