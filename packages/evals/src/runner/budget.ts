import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { migrateTags } from '../case.js';
import { readSpend } from './spend.js';
import type { CaseResult, EvalStep, RunManifest } from './types.js';

// The monthly eval budget (EVALS §9.1): before a run, estimate its cost from past measured runs (EVALS §9.2 defaults
// until there are some) and refuse it when it would exceed what is left of EVAL_MONTHLY_BUDGET_USD, unless --force.
// MOCK_LLM runs cost nothing; an imported run counts only the judges it ran.

export class BudgetRefused extends Error {
  override readonly name = 'BudgetRefused';
}

export interface SavedRun {
  readonly manifest: RunManifest;
  readonly results: readonly CaseResult[];
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

export async function readResults(runDir: string): Promise<CaseResult[]> {
  try {
    return (await readFile(join(runDir, 'results.jsonl'), 'utf8'))
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => {
        // Pre-v1.9 runs carry old tag names (EVALS §4.2); a partial line without tags stays as it is.
        const result = JSON.parse(line) as Omit<CaseResult, 'tags'> & { tags?: string[] };
        return result.tags === undefined
          ? (result as CaseResult)
          : { ...result, tags: migrateTags(result.tags) };
      });
  } catch {
    return [];
  }
}

export async function readRun(runsDir: string, name: string): Promise<SavedRun | undefined> {
  const manifest = (await readJson(join(runsDir, name, 'manifest.json'))) as
    RunManifest | undefined;
  return manifest === undefined
    ? undefined
    : { manifest, results: await readResults(join(runsDir, name)) };
}

/** Every run under evals/runs with a manifest, oldest first. */
export async function listRuns(runsDir: string): Promise<SavedRun[]> {
  let names: string[];
  try {
    names = await readdir(runsDir);
  } catch {
    return [];
  }
  const runs: SavedRun[] = [];
  for (const name of names) {
    const run = await readRun(runsDir, name);
    if (run !== undefined) {
      runs.push(run);
    }
  }
  return runs.sort((a, b) => a.manifest.createdAt.localeCompare(b.manifest.createdAt));
}

const monthOf = (iso: string): string => iso.slice(0, 7);

/** Runs that spent the eval budget: real LLM calls (an imported run's usd holds only its judges). */
const counts = (manifest: RunManifest): boolean => !manifest.mockLlm;

export interface MonthSpend {
  readonly month: string;
  readonly usd: number;
  readonly runs: readonly {
    readonly name: string;
    readonly usd: number;
    readonly createdAt: string;
  }[];
}

/**
 * Spend of the month of `now` (UTC): per run, the calls in its spend ledger made that month (counted as they happen,
 * so a killed run counts); runs from before the ledger fall back to their manifest's total.
 */
export async function monthSpend(runsDir: string, now: Date): Promise<MonthSpend> {
  const month = monthOf(now.toISOString());
  const runs: { name: string; usd: number; createdAt: string }[] = [];
  for (const { manifest } of await listRuns(runsDir)) {
    if (!counts(manifest)) {
      continue;
    }
    const ledger = await readSpend(join(runsDir, manifest.name));
    const usd =
      ledger.length > 0
        ? round(
            ledger
              .filter((entry) => monthOf(entry.at) === month)
              .reduce((sum, entry) => sum + entry.usd, 0),
          )
        : monthOf(manifest.createdAt) === month
          ? manifest.usd.total
          : 0;
    if (usd > 0 || (ledger.length === 0 && monthOf(manifest.createdAt) === month)) {
      runs.push({ name: manifest.name, usd, createdAt: manifest.createdAt });
    }
  }
  return { month, usd: round(runs.reduce((sum, run) => sum + run.usd, 0)), runs };
}

export const round = (value: number): number => Math.round(value * 1e6) / 1e6;

/** EVALS §9.2 per-case estimates (all steps + every judge), used until a case has a measured run. */
export const DEFAULT_CASE_USD = { create: 0.25, angles: 0.05 } as const;

/**
 * Share of a from-scratch case's cost left when the run starts at a step (EVALS §9.2: brief ≈ 0.15, copy ≈ 0.05).
 * Since T16 the storyboard's LLM call belongs to the brief step and `storyboard` is code only, so starting there
 * costs what starting at render does.
 */
export const STEP_SHARE: Readonly<Record<EvalStep, number>> = {
  intent: 1,
  'ingest.upload': 1,
  analyze: 1,
  brief: 0.6,
  storyboard: 0.3,
  render: 0.3,
  copy: 0.2,
};

export interface CaseEstimate {
  readonly caseId: string;
  readonly usd: number;
  /** `measured` when a past real run of the case exists, else the EVALS §9.2 default. */
  readonly basis: 'measured' | 'default';
}

/**
 * Estimated cost of a run: per case, the latest real, non-imported, from-scratch run of that case (pipeline + judges)
 * scaled to the starting step; without one, the EVALS §9.2 default. Judges off: only the pipeline share.
 */
export function estimateRun(
  cases: readonly { readonly id: string; readonly kind: 'create' | 'angles' }[],
  history: readonly SavedRun[],
  options: { readonly from?: EvalStep; readonly judges: boolean },
): { total: number; cases: CaseEstimate[] } {
  const share = STEP_SHARE[options.from ?? 'intent'];
  const estimates = cases.map((evalCase): CaseEstimate => {
    const measured = [...history]
      .reverse()
      .filter(
        (run) =>
          counts(run.manifest) && run.manifest.imported !== true && run.manifest.from === undefined,
      )
      .flatMap((run) => run.results)
      .find((result) => result.caseId === evalCase.id && result.error === undefined);
    if (measured !== undefined) {
      const usd =
        measured.usd.pipeline * (evalCase.kind === 'angles' ? 1 : share) +
        (options.judges ? measured.usd.judges : 0);
      return { caseId: evalCase.id, usd: round(usd), basis: 'measured' };
    }
    const base = DEFAULT_CASE_USD[evalCase.kind] * (evalCase.kind === 'angles' ? 1 : share);
    return { caseId: evalCase.id, usd: round(base), basis: 'default' };
  });
  return { total: round(estimates.reduce((sum, item) => sum + item.usd, 0)), cases: estimates };
}

/** Refuses a run that would exceed what is left of the month's budget (EVALS §9.1), unless forced. */
export function checkBudget(options: {
  readonly estimateUsd: number;
  readonly spentUsd: number;
  readonly budgetUsd: number;
  readonly force: boolean;
  readonly mockLlm: boolean;
}): void {
  const left = options.budgetUsd - options.spentUsd;
  if (options.mockLlm || options.force || options.estimateUsd <= left) {
    return;
  }
  throw new BudgetRefused(
    `Estimated US$${options.estimateUsd.toFixed(4)} exceeds what is left of this month's eval budget (US$${Math.max(0, left).toFixed(4)} of US$${options.budgetUsd.toFixed(2)}, EVAL_MONTHLY_BUDGET_USD). Re-run with --force to spend it anyway.`,
  );
}
