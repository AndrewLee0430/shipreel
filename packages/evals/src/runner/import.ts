import { cp, mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { LlmClient } from '@shipreel/ai';
import type { MediaTools } from '@shipreel/media';
import type { LlmCall } from '@shipreel/schema';

import { loadArtifacts } from '../artifacts.js';
import { DATASET_DIR, expectedKind, loadCase, RUNS_DIR } from '../case.js';
import { runChecks } from '../checks/index.js';
import type { JudgeId } from '../judges/index.js';
import { JUDGE_PROMPT_VERSIONS, runJudges } from '../judges/index.js';
import { computeMetrics } from '../metrics/index.js';
import { buildReport } from '../report/report.js';
import { readRun, round } from './budget.js';
import { RunError, writeManifest } from './run.js';
import type { SpendLedger } from './spend.js';
import type { CaseResult, RunManifest } from './types.js';

// `pnpm eval import --name v1.1.0 --kit <case id>=<kit dir>…`: kits made by the CLI or the web app before the runner
// existed become a run, so `pnpm eval review v1.1.0 <run>` can compare them (EVALS §5.4). The kit's top-level files
// and steps are copied (not work/); A checks and B metrics run on them, judges only when asked.

export interface ImportOptions {
  readonly name: string;
  readonly kits: readonly { readonly caseId: string; readonly dir: string }[];
  readonly judges: readonly JudgeId[];
}

export interface ImportDeps {
  readonly judgeClient: LlmClient;
  readonly mockLlm: boolean;
  readonly tools: MediaTools;
  readonly log: (line: string) => void;
  readonly now: () => Date;
  readonly judgeModel?: string;
  readonly runsDir?: string;
  readonly datasetDir?: string;
  /** Judge calls' cost, written as they happen. */
  readonly spend?: SpendLedger;
}

/** Copies a kit folder's files and steps/ (not work/) into the run. */
async function copyKit(source: string, target: string): Promise<void> {
  await mkdir(target, { recursive: true });
  for (const name of await readdir(source)) {
    if (name === 'work') {
      continue;
    }
    const from = join(source, name);
    await cp(from, join(target, name), { recursive: (await stat(from)).isDirectory() });
  }
}

export async function importKits(
  options: ImportOptions,
  deps: ImportDeps,
): Promise<{ manifest: RunManifest; reportPath: string }> {
  const runsDir = deps.runsDir ?? RUNS_DIR;
  const datasetDir = deps.datasetDir ?? DATASET_DIR;
  if (options.kits.length === 0) {
    throw new RunError('import needs at least one --kit <case id>=<kit dir>');
  }
  if ((await readRun(runsDir, options.name)) !== undefined) {
    throw new RunError(`run "${options.name}" exists; pick another --name or delete it`);
  }
  const runDir = join(runsDir, options.name);
  await mkdir(runDir, { recursive: true });
  deps.spend?.open(runDir);
  const createdAt = deps.now().toISOString();
  const results: CaseResult[] = [];
  const cases: string[] = [];
  let datasetVersion = '';
  for (const { caseId, dir } of options.kits) {
    const loaded = await loadCase(caseId, datasetDir);
    datasetVersion = loaded.case.datasetVersion;
    const outputs = `outputs/${caseId}`;
    const outDir = join(runDir, outputs);
    await copyKit(dir, outDir);
    deps.log(`▶ ${caseId} ← ${dir}`);
    const kit = await loadArtifacts(outDir);
    const updateText = loaded.case.input.updateText ?? '';
    const checks = await runChecks({
      evalCase: loaded.case,
      caseDir: loaded.dir,
      kit,
      plan: 'team',
      updateText,
      bannedWords: [],
      tools: deps.tools,
    });
    const calls: LlmCall[] = [];
    const judges =
      options.judges.length === 0
        ? []
        : await runJudges(
            { evalCase: loaded.case, kit, updateText },
            deps.judgeClient,
            options.judges,
          ).then((answer) => {
            calls.push(...answer.calls);
            return answer.verdicts;
          });
    results.push({
      caseId,
      tags: loaded.case.tags,
      kind: expectedKind(loaded.case),
      seconds: 0,
      usd: { pipeline: 0, judges: round(calls.reduce((sum, call) => sum + call.costUsd, 0)) },
      checks,
      metrics: await computeMetrics({ evalCase: loaded.case, caseDir: loaded.dir, kit }),
      judges,
      outputs,
    });
    cases.push(caseId);
  }
  await writeFile(
    join(runDir, 'results.jsonl'),
    `${results.map((item) => JSON.stringify(item)).join('\n')}\n`,
  );
  const prompts = new Set<string>();
  const models = new Set<string>();
  const templates = new Set<string>();
  for (const result of results) {
    const kit = await loadArtifacts(join(runDir, result.outputs));
    for (const call of Object.values(kit.calls).flat()) {
      prompts.add(`${call.task}/${call.promptVersion}`);
      models.add(call.model);
    }
    if (kit.storyboard !== undefined) {
      templates.add(`${kit.storyboard.templateId}@${kit.storyboard.templateVersion}`);
    }
  }
  const judgesUsd = round(results.reduce((sum, result) => sum + result.usd.judges, 0));
  const manifest: RunManifest = {
    name: options.name,
    createdAt,
    finishedAt: deps.now().toISOString(),
    status: 'done',
    set: 'imported',
    datasetVersion,
    cases,
    mockLlm: deps.mockLlm,
    imported: true,
    videos: true,
    judges: options.judges,
    promptVersions: [...prompts].sort(),
    models: [...models].sort(),
    templateVersions: [...templates].sort(),
    ...(deps.judgeModel === undefined || options.judges.length === 0
      ? {}
      : { judgeModel: deps.judgeModel }),
    judgePromptVersions: JUDGE_PROMPT_VERSIONS,
    estimateUsd: 0,
    usd: { pipeline: 0, judges: judgesUsd, total: judgesUsd },
    seconds: 0,
  };
  await writeManifest(runDir, manifest);
  const reportPath = join(runDir, 'report.md');
  await writeFile(
    reportPath,
    await buildReport({ manifest, results }, undefined, { runsDir, datasetDir }),
  );
  return { manifest, reportPath };
}
