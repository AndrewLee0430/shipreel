import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { MediaTools } from '@shipreel/media';

import { loadArtifacts } from '../artifacts.js';
import { DATASET_DIR, loadCase, RUNS_DIR } from '../case.js';
import { runChecks } from '../checks/index.js';
import { computeMetrics } from '../metrics/index.js';
import { buildReport } from '../report/report.js';
import { readRun } from './budget.js';
import { RunError } from './run.js';
import type { CaseResult, RunManifest } from './types.js';

// `pnpm eval rescore <run>`: recompute the A checks, B metrics and report.md of a finished run from its saved outputs
// and saved judge verdicts. No LLM call, no render: a check fix re-scores a paid run for free.

export interface RescoreDeps {
  readonly tools: MediaTools;
  readonly log: (line: string) => void;
  readonly runsDir?: string;
  readonly datasetDir?: string;
}

export async function rescoreRun(
  name: string,
  deps: RescoreDeps,
): Promise<{ manifest: RunManifest; results: CaseResult[]; reportPath: string }> {
  const runsDir = deps.runsDir ?? RUNS_DIR;
  const datasetDir = deps.datasetDir ?? DATASET_DIR;
  const saved = await readRun(runsDir, name);
  if (saved === undefined) {
    throw new RunError(`run "${name}" not found in ${runsDir}`);
  }
  if (saved.manifest.status !== 'done') {
    throw new RunError(`run "${name}" is unfinished; finish it with \`pnpm eval run --resume\``);
  }
  const runDir = join(runsDir, name);
  const results: CaseResult[] = [];
  for (const result of saved.results) {
    const loaded = await loadCase(result.caseId, datasetDir);
    const kit = await loadArtifacts(join(runDir, result.outputs));
    const checks = await runChecks({
      evalCase: loaded.case,
      caseDir: loaded.dir,
      kit,
      plan: 'team',
      updateText: loaded.case.input.updateText ?? '',
      bannedWords: [],
      tools: deps.tools,
    });
    // B04 is a judge answer: keep the saved one; the other metrics are recomputed against the current labels.
    const savedB04 = result.metrics.find((metric) => metric.id === 'B04');
    const metrics = (await computeMetrics({ evalCase: loaded.case, caseDir: loaded.dir, kit })).map(
      (metric) => (metric.id === 'B04' && savedB04 !== undefined ? savedB04 : metric),
    );
    const before = result.checks
      .filter((check) => check.status === 'fail')
      .map((check) => check.id);
    const after = checks.filter((check) => check.status === 'fail').map((check) => check.id);
    deps.log(
      `${result.caseId}: A fails ${before.join(', ') || 'none'} → ${after.join(', ') || 'none'}`,
    );
    results.push({ ...result, checks, metrics });
  }
  await writeFile(
    join(runDir, 'results.jsonl'),
    results.length === 0 ? '' : `${results.map((item) => JSON.stringify(item)).join('\n')}\n`,
  );
  const reportPath = join(runDir, 'report.md');
  await writeFile(
    reportPath,
    await buildReport({ manifest: saved.manifest, results }, undefined, { runsDir, datasetDir }),
  );
  return { manifest: saved.manifest, results, reportPath };
}
