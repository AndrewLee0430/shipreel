#!/usr/bin/env node
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';

import { AiError, createLlmClient, DEFAULT_FIXTURES_DIR } from '@shipreel/ai';
import { captureProductUrl, captureReference } from '@shipreel/capture';
import { DEFAULT_RENDER_DEPS } from '@shipreel/compositions';
import { EnvError, loadConfig } from '@shipreel/config';
import { DEFAULT_TOOLS, MediaError } from '@shipreel/media';

import { DATASET_DIR, LABELS_DIR, loadCase, RUNS_DIR } from '../case.js';
import { createJudgeClient, JUDGE_IDS, judgeFamilyProblem } from '../judges/index.js';
import { buildReport } from '../report/report.js';
import { calibration, ERROR_ANALYSIS_DIR } from '../review/data.js';
import { startReviewServer } from '../review/server.js';
import { takeSnapshots } from '../snapshot.js';
import {
  parseImportArgs,
  parseJudges,
  parseNames,
  parseRunArgs,
  USAGE,
  UsageError,
} from './args.js';
import { BudgetRefused, monthSpend, readRun } from './budget.js';
import { importKits } from './import.js';
import { rescoreRun } from './rescore.js';
import { RunError, runEval } from './run.js';
import { SpendLedger } from './spend.js';

// Entry point of `pnpm eval` (EVALS §10; root script: build, then node --env-file-if-exists=.env …/main.js).
// Exit codes: 0 done, 1 failure, 2 bad arguments or input, 3 refused (over the month's budget), 4 OpenRouter credit.

const log = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

/**
 * The pipeline and judge clients, both reporting every call to the spend ledger. `--record` saves only fixtures that do
 * not exist yet unless `--overwrite-fixtures`.
 */
function clients(options: { record: boolean; overwriteFixtures?: boolean }) {
  const { ai, evals } = loadConfig(['ai', 'evals']);
  const writer = ai.models.writer;
  const problem = ai.mock ? undefined : judgeFamilyProblem(writer, evals.judgeModel);
  if (problem !== undefined) {
    throw new UsageError(problem);
  }
  const spend = new SpendLedger();
  const record = options.record && !ai.mock;
  const keepExistingFixtures = options.overwriteFixtures !== true;
  return {
    ai,
    evals,
    spend,
    client: createLlmClient(ai, {
      onCall: spend.record,
      ...(record ? { recordDir: DEFAULT_FIXTURES_DIR, keepExistingFixtures } : {}),
    }),
    judgeClient: createJudgeClient(ai, evals, {
      record,
      keepExistingFixtures,
      onCall: spend.record,
    }),
  };
}

async function run(argv: readonly string[]): Promise<number> {
  const options = parseRunArgs(argv);
  const { ai, evals, spend, client, judgeClient } = clients({
    record: options.record,
    overwriteFixtures: options.overwriteFixtures,
  });
  const { manifest, results, reportPath } = await runEval(options, {
    client,
    judgeClient,
    spend,
    mockLlm: ai.mock,
    render: DEFAULT_RENDER_DEPS,
    tools: DEFAULT_TOOLS,
    log,
    now: () => new Date(),
    budgetUsd: evals.monthlyBudgetUsd,
    models: {
      ...(ai.models.writer === undefined ? {} : { writer: ai.models.writer }),
      ...(evals.judgeModel === undefined ? {} : { judge: evals.judgeModel }),
    },
  });
  const errors = results.filter((result) => result.error !== undefined).length;
  log('');
  log(
    `Done: ${String(results.length)} case(s)${errors === 0 ? '' : `, ${String(errors)} with a run error`} in ${manifest.seconds.toFixed(0)} s · US$${manifest.usd.total.toFixed(4)} (pipeline ${manifest.usd.pipeline.toFixed(4)}, judges ${manifest.usd.judges.toFixed(4)})`,
  );
  log(`Report: ${reportPath}`);
  return 0;
}

async function cost(): Promise<number> {
  const { evals } = loadConfig(['evals']);
  const spend = await monthSpend(RUNS_DIR, new Date());
  log(
    `Eval spend ${spend.month}: US$${spend.usd.toFixed(4)} of US$${evals.monthlyBudgetUsd.toFixed(2)} (EVAL_MONTHLY_BUDGET_USD); left US$${Math.max(0, evals.monthlyBudgetUsd - spend.usd).toFixed(4)}`,
  );
  for (const item of spend.runs) {
    log(
      `  ${item.createdAt.slice(0, 16).replace('T', ' ')}  ${item.name}  US$${item.usd.toFixed(4)}`,
    );
  }
  if (spend.runs.length === 0) {
    log('  No real runs this month (MOCK_LLM runs cost nothing).');
  }
  return 0;
}

async function compare(argv: readonly string[]): Promise<number> {
  const [base, candidate] = parseNames(argv, 2, 'compare');
  const [a, b] = await Promise.all([
    readRun(RUNS_DIR, base ?? ''),
    readRun(RUNS_DIR, candidate ?? ''),
  ]);
  if (a === undefined || b === undefined) {
    throw new RunError(
      `run "${a === undefined ? (base ?? '') : (candidate ?? '')}" not found in ${RUNS_DIR}`,
    );
  }
  const path = join(RUNS_DIR, b.manifest.name, `report-vs-${a.manifest.name}.md`);
  await writeFile(path, await buildReport(b, a, { runsDir: RUNS_DIR, datasetDir: DATASET_DIR }));
  log(`Report: ${path}`);
  return 0;
}

async function rescore(argv: readonly string[]): Promise<number> {
  const [name] = parseNames(argv, 1, 'rescore');
  const { results, reportPath } = await rescoreRun(name ?? '', { tools: DEFAULT_TOOLS, log });
  log(
    `Re-scored ${String(results.length)} case(s) offline (no LLM call, no render). Report: ${reportPath}`,
  );
  return 0;
}

async function importCommand(argv: readonly string[]): Promise<number> {
  const options = parseImportArgs(argv, process.cwd());
  const { ai, evals, spend, judgeClient } = clients({ record: false });
  const { reportPath } = await importKits(options, {
    judgeClient,
    spend,
    mockLlm: ai.mock,
    tools: DEFAULT_TOOLS,
    log,
    now: () => new Date(),
    ...(evals.judgeModel === undefined ? {} : { judgeModel: evals.judgeModel }),
  });
  log(`Imported as run "${options.name}". Report: ${reportPath}`);
  return 0;
}

/** Serves a review or label page until Ctrl+C (localhost only). */
async function serve(mode: 'review' | 'label', runs: readonly string[]): Promise<number> {
  const server = await startReviewServer({
    mode,
    runs,
    runsDir: RUNS_DIR,
    datasetDir: DATASET_DIR,
    labelsDir: LABELS_DIR,
    errorAnalysisDir: ERROR_ANALYSIS_DIR,
    tools: DEFAULT_TOOLS,
    now: () => new Date(),
  });
  const title = mode === 'review' ? 'Pairwise review' : 'Labels and judge calibration';
  log(`${title}: ${server.url}  (Ctrl+C to stop)`);
  await new Promise<void>((done) => {
    process.once('SIGINT', done);
  });
  await server.close();
  return 0;
}

async function calibrate(argv: readonly string[]): Promise<number> {
  const at = argv.indexOf('--judge');
  const criteria = at < 0 ? [...JUDGE_IDS] : parseJudges(argv[at + 1]);
  for (const row of await calibration(LABELS_DIR, criteria)) {
    const agreement =
      row.rate === undefined ? '' : `, agreement ${String(Math.round(row.rate * 100))}%`;
    const state = row.trusted
      ? 'calibrated (≥ 30 labels, ≥ 85%)'
      : 'not calibrated yet (needs ≥ 30 labels at ≥ 85%)';
    log(`${row.criterion}: ${String(row.labels)} label(s)${agreement} · ${state}`);
  }
  return 0;
}

async function snapshot(ids: readonly string[]): Promise<number> {
  if (ids.length === 0) {
    throw new UsageError('snapshot needs at least one case id');
  }
  const { capture } = loadConfig(['capture']);
  for (const id of ids) {
    const done = await takeSnapshots(
      await loadCase(id),
      {
        capture: (url, outDir, maxPages) =>
          captureProductUrl(url, {
            outDir,
            userAgent: capture.userAgent,
            ...(maxPages === undefined ? {} : { maxPages }),
          }),
        captureReference: (url, outDir) =>
          captureReference(url, { outDir, userAgent: capture.userAgent }),
      },
      { competitorMaxPages: 2 },
    );
    log(
      done.length === 0
        ? `${id}: no URLs to capture`
        : done.map(({ slot, status }) => `${id}: ${slot.name} ${slot.url} → ${status}`).join('\n'),
    );
  }
  return 0;
}

export async function main(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv;
  try {
    switch (command) {
      case 'run':
        return await run(rest);
      case 'cost':
        return await cost();
      case 'compare':
        return await compare(rest);
      case 'rescore':
        return await rescore(rest);
      case 'import':
        return await importCommand(rest);
      case 'snapshot':
        return await snapshot(rest);
      case 'review':
        return await serve('review', parseNames(rest, 2, 'review'));
      case 'label':
        return await serve('label', parseNames(rest, 1, 'label'));
      case 'calibrate':
        return await calibrate(rest);
      case undefined:
      case 'help':
      case '--help':
        log(USAGE);
        return command === undefined ? 2 : 0;
      default:
        log(`Unknown command "${command}".\n\n${USAGE}`);
        return 2;
    }
  } catch (error) {
    if (error instanceof BudgetRefused) {
      log(error.message);
      return 3;
    }
    if (error instanceof UsageError) {
      log(`${error.message}\n\n${USAGE}`);
      return 2;
    }
    if (error instanceof RunError || error instanceof EnvError || error instanceof MediaError) {
      log(error.message);
      return 2;
    }
    if (error instanceof AiError && error.code === 'credit_limit') {
      log(`OpenRouter credit limit reached: ${error.message}`);
      return 4;
    }
    log(error instanceof Error ? (error.stack ?? error.message) : String(error));
    return 1;
  }
}

process.exitCode = await main(process.argv.slice(2));
