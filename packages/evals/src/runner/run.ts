import { cp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { LlmClient } from '@shipreel/ai';
import { intent as intentStep } from '@shipreel/ai';
import type { KitDeps, KitOptions, ResearchDeps, ResearchOptions } from '@shipreel/cli';
import { runKit, runResearch } from '@shipreel/cli';
import type { KitAsset, RenderKitDeps } from '@shipreel/compositions';
import { renderKitPreview } from '@shipreel/compositions';
import type { MediaTools } from '@shipreel/media';
import type { LlmCall, Locale, OutputSelection, PlanId } from '@shipreel/schema';
import { toStepOutput } from '@shipreel/schema';

import type { EvalRecord, EvalStill, KitArtifacts } from '../artifacts.js';
import { loadArtifacts } from '../artifacts.js';
import type { LoadedCase } from '../case.js';
import { DATASET_DIR, expectedKind, inputPath, loadCase, loadSet, RUNS_DIR } from '../case.js';
import { runChecks } from '../checks/index.js';
import type { JudgeId } from '../judges/index.js';
import { JUDGE_PROMPT_VERSIONS, runJudges } from '../judges/index.js';
import { computeMetrics, judgeUnbacked } from '../metrics/index.js';
import { buildReport } from '../report/report.js';
import { snapshotCapture, snapshotPageText } from '../snapshot.js';
import { checkBudget, estimateRun, listRuns, monthSpend, readRun, round } from './budget.js';
import type { SpendLedger } from './spend.js';
import type { CaseResult, EvalStep, RunManifest } from './types.js';
import { EVAL_STEPS } from './types.js';

// `pnpm eval run --set <set> --name <run>` (EVALS §6, §7, §10): one case at a time (8 GB laptop), the same pipeline
// functions as the CLI and the web app (runKit / runResearch), capture snapshots instead of live sites, key stills
// instead of videos (unless --videos), then A checks, B metrics and C judges, results.jsonl, manifest.json, report.md.

export interface RunOptions {
  readonly set: string;
  readonly name: string;
  /** Start at this step; earlier steps come from `reuse` (EVALS §3.3). */
  readonly from?: EvalStep;
  readonly reuse?: string;
  /** Criteria to judge; empty = no judges. */
  readonly judges: readonly JudgeId[];
  /** Spend past the month's budget. */
  readonly force: boolean;
  /** Render each case's first video ratio as a full video (for pairwise review); the rest stay key stills. */
  readonly videos: boolean;
  /** Only these case ids of the set. */
  readonly cases?: readonly string[];
  /** Compare the report with this run (§7.3 deltas, §7.2 gates). */
  readonly compare?: string;
  readonly plan?: PlanId;
  /** Continue an unfinished run of this name from its first case without a result. */
  readonly resume?: boolean;
}

export interface RunDeps {
  readonly client: LlmClient;
  readonly judgeClient: LlmClient;
  readonly mockLlm: boolean;
  readonly render: RenderKitDeps;
  readonly tools: MediaTools;
  readonly log: (line: string) => void;
  readonly now: () => Date;
  readonly budgetUsd: number;
  /** Writer and judge model ids, for the manifest. */
  readonly models: { readonly writer?: string; readonly judge?: string };
  readonly runsDir?: string;
  readonly datasetDir?: string;
  readonly runKit?: typeof runKit;
  readonly runResearch?: typeof runResearch;
  /** Key stills of one video ratio; defaults to renderKitPreview (the PRD F-5 frames). */
  readonly renderStills?: typeof renderKitPreview;
  /** Wired into the clients' onCall: every call's cost lands in the run folder as it happens. */
  readonly spend?: SpendLedger;
}

export class RunError extends Error {
  override readonly name = 'RunError';
}

const sum = (calls: readonly LlmCall[]): number =>
  round(calls.reduce((total, call) => total + call.costUsd, 0));

/** Copies the reused run's steps before `from` and its ingested media into a fresh case folder. */
async function seedFromReuse(source: string, target: string, from: EvalStep): Promise<void> {
  const keep = EVAL_STEPS.slice(0, EVAL_STEPS.indexOf(from));
  await mkdir(join(target, 'steps'), { recursive: true });
  let names: string[];
  try {
    names = await readdir(join(source, 'steps'));
  } catch {
    throw new RunError(`--reuse: ${source} has no steps/`);
  }
  for (const name of names) {
    if (keep.some((step) => name === `${step}.json`)) {
      await cp(join(source, 'steps', name), join(target, 'steps', name));
    }
  }
  for (const folder of ['assets', 'frames', 'capture', 'reference']) {
    await cp(join(source, 'work', folder), join(target, 'work', folder), {
      recursive: true,
    }).catch(() => undefined);
  }
}

/**
 * KitOptions for a create case: the case's chips, router on, autopilot, snapshots, videos only with --videos. The
 * template follows the product's rule on the case's chips (even when only key stills render) unless the case pins one.
 */
export function kitOptionsFor(
  loaded: LoadedCase,
  options: { outDir: string; updateFile: string; from?: EvalStep; videos: boolean; plan: PlanId },
): KitOptions {
  const { input } = loaded.case;
  const { transitions } = input;
  const selection: OutputSelection = {
    ...input.selection,
    videoRatios: options.videos ? input.selection.videoRatios.slice(0, 1) : [],
  };
  const from = options.from === undefined || options.from === 'intent' ? undefined : options.from;
  return {
    kitId: loaded.case.id,
    updateFile: options.updateFile,
    uploads: [
      ...(input.recording === undefined
        ? []
        : [{ id: 'rec-1', path: inputPath(loaded, input.recording), kind: 'recording' as const }]),
      ...(input.screenshots ?? []).map((path, i) => ({
        id: `shot-${String(i + 1)}`,
        path: inputPath(loaded, path),
        kind: 'screenshot' as const,
      })),
    ],
    ...(input.productUrl === undefined ? {} : { productUrl: input.productUrl }),
    ...(input.referenceUrl === undefined ? {} : { referenceUrl: input.referenceUrl }),
    ...(input.ctaUrl === undefined ? {} : { ctaUrl: input.ctaUrl }),
    facts: input.userProvidedFacts ?? [],
    competitorUrls: input.competitorUrls ?? [],
    selection,
    templateSelection: input.selection,
    ...(input.template === undefined ? {} : { template: input.template }),
    mode: input.styleMode ?? 'close',
    plan: options.plan,
    outDir: options.outDir,
    yes: false,
    autopilot: true,
    intent: { locales: false },
    ...(input.musicMood === undefined ? {} : { musicMood: input.musicMood }),
    ...(transitions === undefined ? {} : { transitions }),
    ...(from === undefined ? {} : { from }),
    record: false,
  };
}

/** Pipeline USD of the steps a kit actually ran (reused steps carry their old calls). */
function pipelineUsd(kit: KitArtifacts, reused: readonly string[]): number {
  return round(
    Object.entries(kit.calls)
      .filter(([step]) => !reused.includes(step))
      .reduce((total, [, calls]) => total + sum(calls), 0),
  );
}

async function renderStills(
  kit: KitArtifacts,
  loaded: LoadedCase,
  outDir: string,
  plan: PlanId,
  render: RenderKitDeps,
  renderPreview: typeof renderKitPreview,
): Promise<EvalStill[]> {
  const ingest = kit.ingest;
  const storyboard = kit.storyboard;
  if (ingest === undefined || storyboard === undefined) {
    return [];
  }
  const locale: Locale = kit.selection?.locales[0] ?? 'en';
  const assets: Record<string, KitAsset> = Object.fromEntries(
    ingest.assets.map((asset) => [
      asset.id,
      {
        path: asset.path,
        kind: asset.kind,
        width: asset.width,
        height: asset.height,
        durationMs: asset.durationMs,
      },
    ]),
  );
  const stills: EvalStill[] = [];
  for (const ratio of loaded.case.input.selection.videoRatios) {
    const proof = kit.brief?.proofMoment;
    const preview = await renderPreview(
      {
        storyboard,
        brandKit: ingest.brandKit,
        selection: { ...loaded.case.input.selection, videoRatios: [ratio], locales: [locale] },
        plan,
        assets,
        assetRoot: join(outDir, 'work'),
        ...(proof === undefined ? {} : { proof }),
        outDir: join(outDir, 'stills', ratio.replace(':', 'x')),
      },
      render,
    );
    stills.push(...preview.stills.map((still) => ({ ...still, ratio, locale })));
  }
  return stills;
}

async function runCase(
  loaded: LoadedCase,
  runDir: string,
  options: RunOptions,
  deps: RunDeps,
): Promise<CaseResult> {
  const started = performance.now();
  const evalCase = loaded.case;
  const kind = expectedKind(evalCase);
  const outputs = join('outputs', evalCase.id);
  const outDir = join(runDir, outputs);
  const plan = options.plan ?? 'team';
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  const updateText = evalCase.input.updateText ?? '';
  const updateFile = join(outDir, 'update.md');
  await writeFile(updateFile, `${updateText}\n`);
  const reused: string[] = [];
  if (options.from !== undefined && options.reuse !== undefined && kind === 'create') {
    await seedFromReuse(
      join(deps.runsDir ?? RUNS_DIR, options.reuse, outputs),
      outDir,
      options.from,
    );
    reused.push(...EVAL_STEPS.slice(0, EVAL_STEPS.indexOf(options.from)));
  }
  const snapshots = snapshotCapture(loaded);
  let error: string | undefined;
  let stills: EvalStill[] = [];
  let researchUsd = 0;
  let effectiveLocale: Locale | undefined;
  const quiet = (line: string): void => {
    deps.log(`    ${line}`);
  };
  try {
    if (kind === 'create') {
      const kitDeps: KitDeps = {
        client: deps.client,
        mockLlm: deps.mockLlm,
        render: deps.render,
        tools: deps.tools,
        confirm: () => Promise.resolve(true),
        log: quiet,
        now: deps.now,
        capture: snapshots.capture,
        captureReference: snapshots.captureReference,
      };
      const report = await (deps.runKit ?? runKit)(
        kitOptionsFor(loaded, {
          outDir,
          updateFile,
          ...(options.from === undefined ? {} : { from: options.from }),
          videos: options.videos,
          plan,
        }),
        kitDeps,
      );
      effectiveLocale = report.selection.locales[0];
      deps.log('    ▶ key stills');
      stills = await renderStills(
        await loadArtifacts(outDir),
        loaded,
        outDir,
        plan,
        deps.render,
        deps.renderStills ?? renderKitPreview,
      );
    } else {
      // Research mode (UX3.1): the router reads the turn, then angles run on the website snapshot or the notes.
      const defaultLocale = evalCase.input.selection.locales[0];
      const routed = await intentStep(
        {
          text: updateText,
          hasPreviousKit: false,
          hasVisuals: evalCase.input.recording !== undefined,
          ...(defaultLocale === undefined ? {} : { defaultLocale }),
        },
        { client: deps.client },
      );
      await mkdir(join(outDir, 'steps'), { recursive: true });
      await writeFile(
        join(outDir, 'steps', 'intent.json'),
        `${JSON.stringify(toStepOutput({ step: 'intent', kitId: evalCase.id, createdAt: deps.now().toISOString(), data: routed.data, llmCalls: routed.calls }), null, 2)}\n`,
      );
      effectiveLocale = routed.data.locale;
      const research: ResearchOptions = {
        kitId: evalCase.id,
        ...(evalCase.input.productUrl === undefined
          ? {
              notesFile: updateFile,
              ...(evalCase.input.recording === undefined
                ? {}
                : { recordings: [inputPath(loaded, evalCase.input.recording)] }),
            }
          : { productUrl: evalCase.input.productUrl, notesFile: updateFile }),
        competitorUrls: evalCase.input.competitorUrls ?? [],
        ...(evalCase.input.referenceUrl === undefined
          ? {}
          : { referenceUrl: evalCase.input.referenceUrl }),
        locale: routed.data.locale,
        outDir,
        record: false,
      };
      const researchDeps: ResearchDeps = {
        client: deps.client,
        mockLlm: deps.mockLlm,
        log: quiet,
        now: deps.now,
        capture: (url, dir) => snapshots.capture(url, dir),
        captureReference: snapshots.captureReference,
        tools: deps.tools,
      };
      const result = await (deps.runResearch ?? runResearch)(research, researchDeps);
      researchUsd = result.cost.usd.total;
    }
  } catch (failure) {
    error =
      failure instanceof Error ? (failure.message.split('\n')[0] ?? failure.name) : String(failure);
    deps.log(`    ✗ ${error}`);
  }

  const expected: OutputSelection = {
    ...evalCase.input.selection,
    ...(effectiveLocale === undefined ? {} : { locales: [effectiveLocale] }),
  };
  const record: EvalRecord = {
    expected,
    videoRatios: options.videos ? evalCase.input.selection.videoRatios.slice(0, 1) : [],
    stills,
    ...(error === undefined ? {} : { error }),
  };
  await writeFile(join(outDir, 'eval.json'), `${JSON.stringify(record, null, 2)}\n`);
  const kit = await loadArtifacts(outDir);
  const checks = await runChecks({
    evalCase,
    caseDir: loaded.dir,
    kit,
    plan,
    updateText,
    bannedWords: [],
    tools: deps.tools,
  });
  const judgeCalls: LlmCall[] = [];
  let unbacked: { statements: string[]; reason: string } | undefined;
  const judges =
    options.judges.length === 0
      ? []
      : await runJudges({ evalCase, kit, updateText }, deps.judgeClient, options.judges).then(
          (answer) => {
            judgeCalls.push(...answer.calls);
            return answer.verdicts;
          },
        );
  if (options.judges.length > 0) {
    try {
      const pageText = await snapshotPageText(loaded).catch(() => undefined);
      const answer = await judgeUnbacked(
        { evalCase, kit, updateText, ...(pageText === undefined ? {} : { pageText }) },
        deps.judgeClient,
      );
      if (answer !== undefined) {
        judgeCalls.push(...answer.calls);
        unbacked = { statements: answer.statements, reason: answer.reason };
      }
    } catch (failure) {
      deps.log(
        `    B04 judge failed: ${failure instanceof Error ? failure.message : String(failure)}`,
      );
    }
  }
  const metrics = await computeMetrics({
    evalCase,
    caseDir: loaded.dir,
    kit,
    ...(unbacked === undefined ? {} : { unbacked }),
  });
  const pipeline =
    kind === 'create' ? pipelineUsd(kit, reused) : round(researchUsd + sum(kit.calls.intent ?? []));
  return {
    caseId: evalCase.id,
    tags: evalCase.tags,
    kind,
    seconds: Math.round((performance.now() - started) / 100) / 10,
    usd: { pipeline, judges: sum(judgeCalls) },
    ...(error === undefined ? {} : { error }),
    checks,
    metrics,
    judges,
    outputs: outputs.split('\\').join('/'),
  };
}

/** Prompt versions, models and template versions the run's kits used, from their step files. */
async function versionsOf(
  runDir: string,
  results: readonly CaseResult[],
): Promise<{ promptVersions: string[]; models: string[]; templateVersions: string[] }> {
  const prompts = new Set<string>();
  const models = new Set<string>();
  const templates = new Set<string>();
  for (const result of results) {
    const kit = await loadArtifacts(join(runDir, result.outputs));
    for (const calls of Object.values(kit.calls)) {
      for (const call of calls) {
        prompts.add(`${call.task}/${call.promptVersion}`);
        models.add(call.model);
      }
    }
    if (kit.storyboard !== undefined) {
      templates.add(`${kit.storyboard.templateId}@${kit.storyboard.templateVersion}`);
    }
  }
  return {
    promptVersions: [...prompts].sort(),
    models: [...models].sort(),
    templateVersions: [...templates].sort(),
  };
}

export async function writeManifest(runDir: string, manifest: RunManifest): Promise<void> {
  await writeFile(join(runDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

export async function runEval(
  options: RunOptions,
  deps: RunDeps,
): Promise<{ manifest: RunManifest; results: CaseResult[]; reportPath: string }> {
  const runsDir = deps.runsDir ?? RUNS_DIR;
  const datasetDir = deps.datasetDir ?? DATASET_DIR;
  if (!/^[\w.-]+$/.test(options.name)) {
    throw new RunError(`--name "${options.name}": use letters, digits, dots, dashes, underscores`);
  }
  const runDir = join(runsDir, options.name);
  const previous = await readRun(runsDir, options.name);
  if (previous !== undefined && options.resume !== true) {
    throw new RunError(
      `run "${options.name}" exists (${runDir}); add --resume to continue it, or pick another --name`,
    );
  }
  if (previous?.manifest.status === 'done') {
    throw new RunError(`run "${options.name}" is finished; nothing to resume`);
  }
  // A resumed run keeps the settings it started with; only the unfinished cases run.
  const settings: RunOptions =
    previous === undefined
      ? options
      : {
          ...options,
          set: previous.manifest.set,
          cases: previous.manifest.cases,
          judges: previous.manifest.judges,
          videos: previous.manifest.videos,
          ...(previous.manifest.from === undefined ? {} : { from: previous.manifest.from }),
          ...(previous.manifest.reuse === undefined ? {} : { reuse: previous.manifest.reuse }),
        };
  if ((settings.from === undefined) !== (settings.reuse === undefined)) {
    throw new RunError('--from-step and --reuse go together (EVALS §10)');
  }
  if (settings.reuse !== undefined && (await readRun(runsDir, settings.reuse)) === undefined) {
    throw new RunError(`--reuse: run "${settings.reuse}" not found in ${runsDir}`);
  }
  const set = await loadSet(settings.set, datasetDir);
  const ids =
    settings.cases === undefined
      ? set.cases
      : set.cases.filter((id) => settings.cases?.includes(id));
  if (ids.length === 0) {
    throw new RunError(
      `no cases to run (set ${settings.set}${settings.cases === undefined ? '' : `, --case ${settings.cases.join(',')}`})`,
    );
  }
  const done = previous?.results ?? [];
  const todo = ids.filter((id) => !done.some((result) => result.caseId === id));
  const cases = await Promise.all(todo.map((id) => loadCase(id, datasetDir)));

  const history = await listRuns(runsDir);
  const estimate = deps.mockLlm
    ? { total: 0, cases: [] }
    : estimateRun(
        cases.map((loaded) => ({ id: loaded.case.id, kind: expectedKind(loaded.case) })),
        history,
        {
          ...(settings.from === undefined ? {} : { from: settings.from }),
          judges: settings.judges.length > 0,
        },
      );
  const spent = await monthSpend(runsDir, deps.now());
  deps.log(
    `Eval ${options.name}: set ${settings.set} (${String(ids.length)} cases${previous === undefined ? '' : `, resuming: ${String(done.length)} done, ${String(todo.length)} to run`})${deps.mockLlm ? ', MOCK_LLM (no API cost)' : ''}`,
  );
  deps.log(
    `  Estimate US$${estimate.total.toFixed(4)} · spent this month (${spent.month}) US$${spent.usd.toFixed(4)} of US$${deps.budgetUsd.toFixed(2)}${estimate.cases.some((item) => item.basis === 'default') ? ' · EVALS §9.2 defaults for cases without a measured run' : ''}`,
  );
  checkBudget({
    estimateUsd: estimate.total,
    spentUsd: spent.usd,
    budgetUsd: deps.budgetUsd,
    force: settings.force,
    mockLlm: deps.mockLlm,
  });

  await mkdir(runDir, { recursive: true });
  deps.spend?.open(runDir);
  const started = performance.now();
  const base: RunManifest = previous?.manifest ?? {
    name: options.name,
    createdAt: deps.now().toISOString(),
    status: 'running',
    set: settings.set,
    datasetVersion: set.datasetVersion,
    cases: ids,
    mockLlm: deps.mockLlm,
    ...(settings.from === undefined ? {} : { from: settings.from }),
    ...(settings.reuse === undefined ? {} : { reuse: settings.reuse }),
    videos: settings.videos,
    judges: settings.judges,
    promptVersions: [],
    models: [],
    templateVersions: [],
    ...(deps.models.judge === undefined ? {} : { judgeModel: deps.models.judge }),
    judgePromptVersions: JUDGE_PROMPT_VERSIONS,
    estimateUsd: estimate.total,
    usd: { pipeline: 0, judges: 0, total: 0 },
    seconds: 0,
  };
  if (previous === undefined) {
    await writeManifest(runDir, base);
  }
  const results: CaseResult[] = [...done];
  const writeResults = (): Promise<void> =>
    writeFile(
      join(runDir, 'results.jsonl'),
      results.length === 0 ? '' : `${results.map((item) => JSON.stringify(item)).join('\n')}\n`,
    );
  await writeResults();

  for (const loaded of cases) {
    const position = ids.indexOf(loaded.case.id) + 1;
    deps.log(`▶ ${String(position)}/${String(ids.length)} ${loaded.case.id}`);
    const result = await runCase(loaded, runDir, settings, deps);
    results.push(result);
    await writeResults();
    const failed = result.checks
      .filter((check) => check.status === 'fail')
      .map((check) => check.id);
    deps.log(
      `  ${result.error === undefined ? '✓' : '✗'} ${String(result.seconds)} s · US$${(result.usd.pipeline + result.usd.judges).toFixed(4)} · A fails: ${failed.length === 0 ? 'none' : failed.join(', ')}`,
    );
  }

  const ordered = ids.flatMap((id) => results.filter((result) => result.caseId === id));
  const pipeline = round(ordered.reduce((total, result) => total + result.usd.pipeline, 0));
  const judgesUsd = round(ordered.reduce((total, result) => total + result.usd.judges, 0));
  const manifest: RunManifest = {
    ...base,
    ...(await versionsOf(runDir, ordered)),
    status: 'done',
    finishedAt: deps.now().toISOString(),
    usd: { pipeline, judges: judgesUsd, total: round(pipeline + judgesUsd) },
    seconds: base.seconds + Math.round((performance.now() - started) / 100) / 10,
  };
  await writeManifest(runDir, manifest);
  const baseline =
    settings.compare === undefined ? undefined : await readRun(runsDir, settings.compare);
  if (settings.compare !== undefined && baseline === undefined) {
    deps.log(`  --compare: run "${settings.compare}" not found; the report has no deltas`);
  }
  const reportPath = join(runDir, 'report.md');
  await writeFile(
    reportPath,
    await buildReport({ manifest, results: ordered }, baseline, { runsDir, datasetDir }),
  );
  return { manifest, results: ordered, reportPath };
}
