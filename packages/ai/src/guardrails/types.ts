import type { BriefFlagReason } from '@shipreel/schema';

/** ARCHITECTURE §9 guardrail numbers. */
export type GuardrailRule = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface GuardrailFinding {
  readonly rule: GuardrailRule;
  readonly reason: BriefFlagReason;
  /** The offending text (a number, a word, a leaked span…). */
  readonly text: string;
}
