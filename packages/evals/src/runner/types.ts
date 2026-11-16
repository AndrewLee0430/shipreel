import type { CheckResult } from '../checks/types.js';
import type { JudgeId, JudgeVerdict } from '../judges/index.js';
import type { MetricResult } from '../metrics/index.js';

// What a run writes (EVALS §10): evals/runs/<name>/manifest.json, results.jsonl (one CaseResult per line) and
// report.md, plus outputs/<caseId>/ (the kit folder: steps, stills, files).

/** Steps a run can start from; earlier steps are copied from `--reuse <run>` (EVALS §3.3). */
export const EVAL_STEPS = [
  'intent',
  'ingest.upload',
  'analyze',
  'brief',
  'storyboard',
  'render',
  'copy',
] as const;
export type EvalStep = (typeof EVAL_STEPS)[number];

export interface RunManifest {
  readonly name: string;
  readonly createdAt: string;
  readonly finishedAt?: string;
  readonly status: 'running' | 'done';
  readonly set: string;
  readonly datasetVersion: string;
  readonly cases: readonly string[];
  readonly mockLlm: boolean;
  /** Kits made outside the runner and imported for review (`pnpm eval import`); they cost the eval budget nothing. */
  readonly imported?: boolean;
  readonly from?: EvalStep;
  readonly reuse?: string;
  /** Video ratios rendered as full videos (`--videos`); the rest are key stills. */
  readonly videos: boolean;
  readonly judges: readonly JudgeId[];
  readonly promptVersions: readonly string[];
  readonly models: readonly string[];
  readonly templateVersions: readonly string[];
  readonly judgeModel?: string;
  readonly judgePromptVersions: Readonly<Record<string, string>>;
  readonly estimateUsd: number;
  readonly usd: { readonly pipeline: number; readonly judges: number; readonly total: number };
  readonly seconds: number;
}

export interface CaseResult {
  readonly caseId: string;
  readonly tags: readonly string[];
  readonly kind: 'create' | 'angles';
  readonly seconds: number;
  readonly usd: { readonly pipeline: number; readonly judges: number };
  readonly error?: string;
  readonly checks: readonly CheckResult[];
  readonly metrics: readonly MetricResult[];
  readonly judges: readonly JudgeVerdict[];
  /** Kit folder, relative to the run folder. */
  readonly outputs: string;
}
