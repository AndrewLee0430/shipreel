import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline/promises';

import {
  AiError,
  createHandoffClient,
  createLlmClient,
  createOpenRouterClient,
  DEFAULT_FIXTURES_DIR,
} from '@shipreel/ai';
import type { LlmClient, LlmRequest, LlmResult } from '@shipreel/ai';
import { captureProductUrl, captureReference } from '@shipreel/capture';
import { DEFAULT_RENDER_DEPS } from '@shipreel/compositions';
import type { EnvSource } from '@shipreel/config';
import { EnvError, loadBrainConfig, loadConfig } from '@shipreel/config';
import { DEFAULT_TOOLS, MediaError } from '@shipreel/media';
import type { BriefFlag, OutputFlag } from '@shipreel/schema';
import { measureClaim, RED_FLAG_REASONS } from '@shipreel/schema';

import type { Brain } from './args.js';
import {
  ArgsError,
  parseDiskArgs,
  parseDoctorArgs,
  parseEditArgs,
  parseKitArgs,
  parseMatrixArgs,
  parseResearchArgs,
  parseSchemaArgs,
  parseSkillArgs,
  USAGE,
} from './args.js';
import type { DiscoveryRun } from './competitors.js';
import { discoverCompetitors, discoveryReport, EXPERIMENT_PRODUCTS } from './competitors.js';
import {
  auditDisk,
  defaultDiskPaths,
  diskTable,
  formatBytes,
  planPrune,
  prune,
  pruneLines,
} from './disk.js';
import type { DoctorChecks } from './doctor.js';
import { doctorLines, runDoctor } from './doctor.js';
import type { EditReport } from './edit.js';
import { EditRejected, runEdit } from './edit.js';
import {
  commandLine,
  continueArgv,
  continueCommand,
  pendingRequests,
  resumeStepAfter,
} from './handoff.js';
import type { KitDeps } from './kit.js';
import { KitStop, runKit } from './kit.js';
import { saveKitArgs } from './kit-args.js';
import { runMatrix } from './matrix.js';
import { anglesLines, flagLines } from './print.js';
import { runResearch } from './research.js';
import type { EditResult, KitResult } from './result.js';
import {
  answerNeededResult,
  doneResult,
  editAnswerNeededResult,
  editDoneResult,
  editStoppedResult,
  stoppedResult,
} from './result.js';
import { schemaEntries } from './schemas.js';
import type { SkillInstallDeps } from './skill.js';
import {
  CLONE_ROOT,
  DEFAULT_SKILL_SOURCE,
  installSkill,
  SkillConflictError,
  skillInstallLines,
} from './skill.js';

// The commands of `pnpm cli` (root script: build, then node --env-file-if-exists=.env apps/cli/dist/main.js).
// Exit codes: 0 done or declined, 1 failure, 2 bad arguments or input, 3 red flags under --yes, 4 OpenRouter credit limit,
// 5 answer needed (`--brain agent`, D48: the user's agent answers the request files, then re-runs the printed command).
// `--json` (T42): stdout carries one JSON document (`pnpm cli schema result`), every log line goes to stderr.

/** Where a command writes, and the seams tests replace. */
export interface CliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  /** Variables for @shipreel/config (tests); absent: the process environment, read only by @shipreel/config. */
  readonly env?: EnvSource;
  readonly cwd?: string;
  /** Test seams of `kit`: fake renderers, a fixed clock, another client. */
  readonly kitDeps?: Partial<Pick<KitDeps, 'render' | 'tools' | 'client' | 'now'>>;
  readonly doctorChecks?: DoctorChecks;
  /** Test seams of `skill install`: the skill folder, the clone path written into it, the home folder. */
  readonly skill?: Partial<SkillInstallDeps>;
}

export const PROCESS_IO: CliIo = {
  stdout: (text) => {
    process.stdout.write(text);
  },
  stderr: (text) => {
    process.stderr.write(text);
  },
};

type Log = (line: string) => void;

const config = <T>(io: CliIo, run: (env?: EnvSource) => T): T =>
  io.env === undefined ? run() : run(io.env);

function confirmer(json: boolean): (question: string) => Promise<boolean> {
  return async (question) => {
    if (!process.stdin.isTTY) {
      throw new KitStop(
        `${question}\nNo terminal to answer in. Re-run with --yes (or --autopilot) to pre-confirm.`,
        2,
      );
    }
    // --json keeps stdout for the result: the question goes to stderr.
    const rl = createInterface({
      input: process.stdin,
      output: json ? process.stderr : process.stdout,
    });
    try {
      const answer = await rl.question(`${question} [y/N] `);
      return /^y(es)?$/i.test(answer.trim());
    } finally {
      rl.close();
    }
  };
}

/** An error's exit code, message and red flags, as every command reports them. */
function describeError(error: unknown): {
  exitCode: number;
  message: string;
  flags: readonly (BriefFlag | OutputFlag)[];
  usage: boolean;
} {
  if (error instanceof KitStop) {
    return { exitCode: error.exitCode, message: error.message, flags: error.flags, usage: false };
  }
  if (error instanceof ArgsError) {
    return { exitCode: 2, message: error.message, flags: [], usage: true };
  }
  if (error instanceof SkillConflictError) {
    return { exitCode: 1, message: error.message, flags: [], usage: false };
  }
  if (error instanceof EnvError || error instanceof MediaError) {
    return { exitCode: 2, message: error.message, flags: [], usage: false };
  }
  if (error instanceof AiError && error.code === 'credit_limit') {
    return {
      exitCode: 4,
      message: `OpenRouter credit limit reached: ${error.message}`,
      flags: [],
      usage: false,
    };
  }
  return {
    exitCode: 1,
    message: error instanceof Error ? (error.stack ?? error.message) : String(error),
    flags: [],
    usage: false,
  };
}

/** Runs a kit and returns its result (done or answer needed); every other ending throws. */
async function runKitCommand(
  argv: readonly string[],
  io: CliIo,
  log: Log,
  json: boolean,
  onOutDir: (dir: string) => void,
): Promise<KitResult> {
  const options = parseKitArgs(argv, io.cwd ?? process.cwd());
  onOutDir(options.outDir);
  const brain = options.brain ?? 'openrouter';
  // Handoff mode reads no LLM key or model id (D48); OpenRouter still fails fast naming them.
  const brainConfig = config(io, (env) => loadBrainConfig(brain, env));
  if (brainConfig.brain === 'agent' && options.record) {
    throw new ArgsError(
      '--record saves OpenRouter replies as fixtures; it does not apply to --brain agent',
    );
  }
  const captureConfig =
    options.productUrl === undefined && options.referenceUrl === undefined
      ? undefined
      : config(io, (env) => loadConfig(['capture'], env)).capture;
  const handoffDir = join(options.outDir, 'handoff');
  const mock = brainConfig.brain === 'openrouter' && brainConfig.ai.mock;
  // T44: `pnpm cli edit` re-renders the kit with these arguments.
  await saveKitArgs(options, argv, io.cwd ?? process.cwd());
  const client =
    io.kitDeps?.client ??
    (brainConfig.brain === 'agent'
      ? createHandoffClient({ dir: handoffDir })
      : createLlmClient(
          brainConfig.ai,
          options.record && !brainConfig.ai.mock ? { recordDir: DEFAULT_FIXTURES_DIR } : {},
        ));
  log(
    `Kit ${options.kitId} → ${options.outDir}${mock ? ' (MOCK_LLM: replaying recorded responses)' : ''}${brainConfig.brain === 'agent' ? ` (brain: agent; questions in ${handoffDir})` : ''}`,
  );
  const startedMs = Date.now();
  let report: Awaited<ReturnType<typeof runKit>>;
  try {
    report = await runKit(options, {
      client,
      mockLlm: mock,
      brain,
      render: io.kitDeps?.render ?? DEFAULT_RENDER_DEPS,
      tools: io.kitDeps?.tools ?? DEFAULT_TOOLS,
      confirm: confirmer(json),
      log,
      now: io.kitDeps?.now ?? (() => new Date()),
      ...(captureConfig === undefined
        ? {}
        : {
            capture: (url: string, outDir: string) =>
              captureProductUrl(url, { outDir, userAgent: captureConfig.userAgent }),
            captureReference: (url: string, outDir: string) =>
              captureReference(url, { outDir, userAgent: captureConfig.userAgent }),
          }),
    });
  } catch (error) {
    if (error instanceof AiError && error.code === 'answer_needed') {
      const pending = await pendingRequests(handoffDir, startedMs);
      const from = await resumeStepAfter(join(options.outDir, 'steps'), startedMs, options.from);
      const next = continueArgv(argv, from);
      log('');
      log(`Answer needed (exit code 5): ${String(pending.length)} request(s) wait for your agent.`);
      for (const path of pending) {
        log(`  ${path}`);
      }
      log(
        'Write each <task>-<n>.answer.json beside its request ({"fingerprint", "answer"}), then continue with:',
      );
      log(`  ${continueCommand(argv, from)}`);
      return answerNeededResult(options.outDir, pending, {
        argv: next,
        command: commandLine(next),
      });
    }
    throw error;
  }
  log('');
  log(`Done: ${String(report.files.length)} files in ${report.outDir}`);
  for (const file of report.files) {
    log(`  ${file}`);
  }
  if (report.contactSheet !== undefined) {
    log(`Key stills: ${String(report.keyStills.length)}; contact sheet ${report.contactSheet}`);
  }
  if (report.flags.length > 0) {
    log('Review before posting:');
    for (const line of flagLines(report.flags)) {
      log(line);
    }
  }
  const { cost } = report;
  log(
    `Time ${cost.pipelineSeconds.toFixed(1)} s (render ${cost.render.seconds.toFixed(1)} s) · ` +
      `LLM ${String(cost.llm.calls)} calls, ${String(cost.llm.inputTokens)} in / ${String(cost.llm.outputTokens)} out tokens · ` +
      `US$${cost.usd.total.toFixed(4)}${cost.brain === 'agent' ? ` · ${String(cost.llm.bySource.agent ?? 0)} answer(s) from your agent` : ''} · cost.json written`,
  );
  return doneResult(report);
}

/** `kit --json`: one JSON document on stdout whatever happens, logs on stderr. */
async function kitJson(argv: readonly string[], io: CliIo, log: Log): Promise<number> {
  let outDir: string | null = null;
  let result: KitResult;
  try {
    result = await runKitCommand(argv, io, log, true, (dir) => {
      outDir = dir;
    });
  } catch (error) {
    const described = describeError(error);
    log(described.message);
    result = stoppedResult(described.exitCode, described.message, outDir, described.flags);
  }
  io.stdout(`${JSON.stringify(result, null, 2)}\n`);
  return result.exitCode;
}

const quoted = (text: string): string => JSON.stringify(text);

/** The kit's editable lines with their limits, each post's hooks, and what the edit rendered or wrote again. */
function editLines(report: EditReport): string[] {
  const lines = [
    `Kit ${report.kitDir}: text version ${String(report.briefVersion)}, edit distance ${report.editDistance.toFixed(4)}.`,
    'Lines (--claim, --cta, --caption <sceneId>=<text>; limit = characters without spaces):',
    ...report.lines.map((line) => {
      const name = line.field === 'caption' ? `caption ${line.sceneId ?? ''}` : line.field;
      const limits = line.limit === null ? [] : [`≤ ${String(line.limit)}`];
      if (line.field === 'claim') {
        // The claim also keeps the PRD F-4 limit: 10 words, or 15 characters in Chinese.
        const measure = measureClaim(line.text);
        limits.push(
          `≤ ${String(measure.limit)} ${measure.script === 'cjk' ? 'characters' : 'words'}`,
        );
      }
      return `  ${name}${limits.length === 0 ? '' : ` (${limits.join(', ')})`}: ${quoted(line.text)}`;
    }),
  ];
  if (report.hooks.length > 0) {
    lines.push('Hooks (--hook <platform>=<n>; * opens the post; a red one cannot be chosen):');
    for (const hook of report.hooks) {
      for (const option of hook.options) {
        lines.push(
          `  ${hook.platform} ${String(option.n)}${option.n === hook.chosen ? '*' : ''}${option.red ? ' (red flag)' : ''}: ${quoted(option.text)}`,
        );
      }
    }
  }
  if (report.files.length > 0) {
    lines.push(`Rendered or written again: ${String(report.files.length)} files`);
    lines.push(...report.files.map((file) => `  ${file.path}`));
  }
  if (report.contactSheet !== undefined) {
    lines.push(
      `Key stills cut again: ${String(report.keyStills.length)}; contact sheet ${report.contactSheet}`,
    );
  }
  const red = report.flags.filter((flag) => RED_FLAG_REASONS.has(flag.reason));
  if (red.length > 0) {
    lines.push('Review before posting:', ...flagLines(red));
  }
  lines.push(
    `LLM ${String(report.llmCalls)} call(s) · US$${report.usd.toFixed(4)} · ${report.wallSeconds.toFixed(1)} s`,
  );
  return lines;
}

/** Runs `pnpm cli edit` and returns its result (done or answer needed); every other ending throws. */
async function runEditCommand(
  argv: readonly string[],
  io: CliIo,
  log: Log,
  onKitDir: (dir: string) => void,
): Promise<EditResult> {
  const options = parseEditArgs(argv, io.cwd ?? process.cwd());
  onKitDir(options.kitDir);
  const handoffDir = join(options.kitDir, 'handoff');
  const openrouter = () => config(io, (env) => loadConfig(['ai'], env)).ai;
  const clientFor = (brain: Brain): LlmClient => {
    if (io.kitDeps?.client !== undefined) {
      return io.kitDeps.client;
    }
    if (brain === 'agent') {
      return createHandoffClient({ dir: handoffDir });
    }
    // OpenRouter is set up on the first call: an edit that makes none (one locale, no hook switch) needs no key.
    let real: LlmClient | undefined;
    return {
      complete: <T>(request: LlmRequest<T>): Promise<LlmResult<T>> => {
        real ??= createLlmClient(openrouter());
        return real.complete(request);
      },
    };
  };
  const mockLlm = (brain: Brain): boolean => {
    if (brain !== 'openrouter') {
      return false;
    }
    try {
      return openrouter().mock;
    } catch {
      return false;
    }
  };
  const startedMs = Date.now();
  let report: EditReport;
  try {
    report = await runEdit(options, {
      clientFor,
      mockLlm,
      render: io.kitDeps?.render ?? DEFAULT_RENDER_DEPS,
      tools: io.kitDeps?.tools ?? DEFAULT_TOOLS,
      now: io.kitDeps?.now ?? (() => new Date()),
      log,
    });
  } catch (error) {
    if (error instanceof AiError && error.code === 'answer_needed') {
      const pending = await pendingRequests(handoffDir, startedMs);
      const next = ['pnpm', ...(options.json ? ['-s'] : []), 'cli', 'edit', ...argv];
      log('');
      log(`Answer needed (exit code 5): ${String(pending.length)} request(s) wait for your agent.`);
      for (const path of pending) {
        log(`  ${path}`);
      }
      log(
        'Write each <task>-<n>.answer.json beside its request ({"fingerprint", "answer"}), then run the same edit again:',
      );
      log(`  ${commandLine(next)}`);
      return editAnswerNeededResult(options.kitDir, pending, {
        argv: next,
        command: commandLine(next),
      });
    }
    throw error;
  }
  for (const line of editLines(report)) {
    log(line);
  }
  return editDoneResult(report);
}

/** `edit --json`: one JSON document on stdout whatever happens, logs on stderr. */
async function editJson(argv: readonly string[], io: CliIo, log: Log): Promise<number> {
  let kitDir: string | null = null;
  let result: EditResult;
  try {
    result = await runEditCommand(argv, io, log, (dir) => {
      kitDir = dir;
    });
  } catch (error) {
    const described = describeError(error);
    log(described.message);
    result = editStoppedResult(
      described.exitCode,
      described.message,
      kitDir,
      described.flags,
      error instanceof EditRejected ? error.rejected : undefined,
    );
  }
  io.stdout(`${JSON.stringify(result, null, 2)}\n`);
  return result.exitCode;
}

async function research(argv: readonly string[], io: CliIo, log: Log): Promise<number> {
  const options = parseResearchArgs(argv, io.cwd ?? process.cwd());
  // Angles without a website capture nothing, so they need no capture user agent.
  const { ai } = config(io, (env) => loadConfig(['ai'], env));
  const captureConfig =
    options.productUrl === undefined
      ? undefined
      : config(io, (env) => loadConfig(['capture'], env)).capture;
  const client = createLlmClient(
    ai,
    options.record && !ai.mock ? { recordDir: DEFAULT_FIXTURES_DIR } : {},
  );
  log(
    `Research ${options.kitId} → ${options.outDir}${ai.mock ? ' (MOCK_LLM: replaying recorded responses)' : ''}`,
  );
  const report = await runResearch(options, {
    client,
    mockLlm: ai.mock,
    log,
    now: () => new Date(),
    ...(captureConfig === undefined
      ? {}
      : {
          capture: (url: string, outDir: string, extra?: { readonly maxPages?: number }) =>
            captureProductUrl(url, {
              outDir,
              userAgent: captureConfig.userAgent,
              ...(extra?.maxPages === undefined ? {} : { maxPages: extra.maxPages }),
            }),
          captureReference: (url: string, outDir: string) =>
            captureReference(url, { outDir, userAgent: captureConfig.userAgent }),
        }),
  });
  log('');
  for (const line of anglesLines(report.angles)) {
    log(line);
  }
  const { cost } = report;
  log(
    `Time ${cost.wallSeconds.toFixed(1)} s · LLM ${String(cost.llm.calls)} call(s), ${String(cost.llm.inputTokens)} in / ${String(cost.llm.outputTokens)} out tokens · US$${cost.usd.total.toFixed(4)} · steps/angles.json and cost.json written`,
  );
  return 0;
}

/** The S7-W4 competitor-discovery experiment: live calls even under MOCK_LLM (there is nothing to replay). */
async function experiment(argv: readonly string[], io: CliIo, log: Log): Promise<number> {
  const [name, ...rest] = argv;
  if (name !== 'competitors') {
    log(`Unknown experiment "${name ?? ''}". Try: pnpm cli experiment competitors`);
    return 2;
  }
  const urls = rest.flatMap((arg, index) => (rest[index - 1] === '--url' ? [arg] : []));
  const { ai } = config(io, (env) => loadConfig(['ai'], env));
  const { capture } = config(io, (env) => loadConfig(['capture'], env));
  if (ai.apiKey === undefined || ai.models.writer === undefined) {
    log('The experiment calls OpenRouter: set LLM_API_KEY and LLM_MODEL_WRITER in .env.');
    return 2;
  }
  let spent = 0;
  const client = createOpenRouterClient({
    apiKey: ai.apiKey,
    models: {
      vision: ai.models.vision,
      writer: ai.models.writer,
      cheap: ai.models.cheap,
      judge: undefined,
    },
    onCall: (call) => {
      spent += call.costUsd;
    },
  });
  const cwd = io.cwd ?? process.cwd();
  const workDir = join(cwd, 'evals', 'runs', 'competitor-discovery');
  const out = join(cwd, 'evals', 'experiments', 'competitor-discovery.md');
  await mkdir(join(cwd, 'evals', 'experiments'), { recursive: true });
  const runs: DiscoveryRun[] = [];
  for (const url of urls.length === 0 ? EXPERIMENT_PRODUCTS : urls) {
    // Run 1 (prompt v1) spent US$0.1147 of the task's US$1 and a v2 run that crashed on a capture about US$0.05;
    // this run stops well before the rest.
    if (spent > 0.6) {
      log(`Stopped before ${url}: US$${spent.toFixed(4)} spent (budget US$1 over both runs).`);
      break;
    }
    runs.push(
      await discoverCompetitors(url, join(workDir, new URL(url).hostname), {
        client,
        capture: (target, outDir, options) =>
          captureProductUrl(target, {
            outDir,
            userAgent: capture.userAgent,
            maxPages: options.maxPages,
          }),
        log,
      }),
    );
    // Written after each product, so a crash later in the run keeps what was found and paid for.
    await writeFile(out, discoveryReport(runs, new Date().toISOString().slice(0, 10)));
    log(`  US$${spent.toFixed(4)} so far`);
  }
  log(`${String(runs.length)} product(s), US$${spent.toFixed(4)} · ${out}`);
  return 0;
}

async function disk(argv: readonly string[], log: Log): Promise<number> {
  const options = parseDiskArgs(argv);
  const paths = defaultDiskPaths();
  log('Measuring (large temp folders take a minute)…');
  for (const line of diskTable(await auditDisk(paths), paths.repo)) {
    log(line);
  }
  if (!options.prune) {
    log('');
    log('pnpm disk --prune lists what can go and asks before deleting.');
    return 0;
  }
  const items = await planPrune(paths);
  log('');
  if (items.length === 0) {
    log('Nothing to prune.');
    return 0;
  }
  log('Prune would delete:');
  for (const line of pruneLines(items, paths.repo)) {
    log(`  ${line}`);
  }
  if (!options.yes && !(await confirmer(false)('Delete these?'))) {
    log('Nothing deleted.');
    return 0;
  }
  const result = await prune(items);
  log(`Deleted ${String(result.removed)} items, ${formatBytes(result.bytes)}.`);
  for (const path of result.failed) {
    log(`  could not delete (in use?): ${path}`);
  }
  return result.failed.length === 0 ? 0 : 1;
}

async function matrix(argv: readonly string[], io: CliIo, log: Log): Promise<number> {
  const options = parseMatrixArgs(argv, io.cwd ?? process.cwd());
  const rows = await runMatrix(options, { render: DEFAULT_RENDER_DEPS, tools: DEFAULT_TOOLS, log });
  log(`Rendered ${String(rows.length)} videos; see ${options.outDir}/matrix.md`);
  return 0;
}

async function doctor(argv: readonly string[], io: CliIo, log: Log): Promise<number> {
  const options = parseDoctorArgs(argv);
  const checks = io.doctorChecks;
  const report = await runDoctor(
    options.brain,
    checks === undefined
      ? undefined
      : { ...checks, ...(io.env === undefined ? {} : { env: io.env }) },
  );
  if (options.json) {
    io.stdout(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    for (const line of doctorLines(report)) {
      log(line);
    }
  }
  return report.exitCode;
}

async function skill(argv: readonly string[], io: CliIo, log: Log): Promise<number> {
  const options = parseSkillArgs(argv, io.cwd ?? process.cwd());
  const deps: SkillInstallDeps = {
    sourceDir: io.skill?.sourceDir ?? DEFAULT_SKILL_SOURCE,
    cloneDir: io.skill?.cloneDir ?? CLONE_ROOT,
    home: io.skill?.home ?? homedir(),
  };
  const entries = await installSkill(options, deps);
  for (const line of skillInstallLines(entries, deps.cloneDir)) {
    log(line);
  }
  return 0;
}

function schema(argv: readonly string[], io: CliIo, log: Log): number {
  const options = parseSchemaArgs(argv);
  const entries = schemaEntries();
  if (options.list) {
    for (const entry of entries) {
      log(`${entry.name.padEnd(30)} ${entry.describes}`);
    }
    return 0;
  }
  const entry = entries.find((candidate) => candidate.name === options.name);
  if (entry === undefined) {
    throw new ArgsError(
      `Unknown schema "${options.name ?? ''}". pnpm cli schema --list names them: ${entries.map((candidate) => candidate.name).join(', ')}`,
    );
  }
  io.stdout(`${JSON.stringify(entry.schema(), null, 2)}\n`);
  return 0;
}

export async function main(argv: readonly string[], io: CliIo = PROCESS_IO): Promise<number> {
  const [command, ...rest] = argv;
  // --json (kit, doctor) keeps stdout for the one JSON document; the log goes to stderr.
  const json = rest.includes('--json');
  const log: Log = (line) => {
    (json ? io.stderr : io.stdout)(`${line}\n`);
  };
  if (command === 'kit' && json) {
    return kitJson(rest, io, log);
  }
  if (command === 'edit' && json) {
    return editJson(rest, io, log);
  }
  try {
    switch (command) {
      case 'kit':
        return (await runKitCommand(rest, io, log, false, () => undefined)).exitCode;
      case 'edit':
        return (await runEditCommand(rest, io, log, () => undefined)).exitCode;
      case 'doctor':
        return await doctor(rest, io, log);
      case 'schema':
        return schema(rest, io, log);
      case 'skill':
        return await skill(rest, io, log);
      case 'matrix':
        return await matrix(rest, io, log);
      case 'research':
        return await research(rest, io, log);
      case 'disk':
        return await disk(rest, log);
      case 'experiment':
        return await experiment(rest, io, log);
      case undefined:
      case 'help':
      case '--help':
      case '-h':
        log(USAGE);
        return command === undefined ? 2 : 0;
      default:
        log(`Unknown command "${command}".\n\n${USAGE}`);
        return 2;
    }
  } catch (error) {
    const described = describeError(error);
    log(described.usage ? `${described.message}\n\n${USAGE}` : described.message);
    return described.exitCode;
  }
}
