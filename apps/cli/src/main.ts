#!/usr/bin/env node
import { createInterface } from 'node:readline/promises';
import process from 'node:process';

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  AiError,
  createLlmClient,
  createOpenRouterClient,
  DEFAULT_FIXTURES_DIR,
} from '@shipreel/ai';
import { captureProductUrl, captureReference } from '@shipreel/capture';
import { DEFAULT_RENDER_DEPS } from '@shipreel/compositions';
import { EnvError, loadConfig } from '@shipreel/config';
import { DEFAULT_TOOLS, MediaError } from '@shipreel/media';

import {
  ArgsError,
  parseDiskArgs,
  parseKitArgs,
  parseMatrixArgs,
  parseResearchArgs,
  USAGE,
} from './args.js';
import {
  auditDisk,
  defaultDiskPaths,
  diskTable,
  formatBytes,
  planPrune,
  prune,
  pruneLines,
} from './disk.js';
import { KitStop, runKit } from './kit.js';
import { runMatrix } from './matrix.js';
import { anglesLines, flagLines } from './print.js';
import type { DiscoveryRun } from './competitors.js';
import { discoverCompetitors, discoveryReport, EXPERIMENT_PRODUCTS } from './competitors.js';
import { runResearch } from './research.js';

// Entry point of `pnpm cli` (root script: build, then node --env-file-if-exists=.env apps/cli/dist/main.js).
// Exit codes: 0 done or declined, 1 failure, 2 bad arguments or input, 3 red flags under --yes, 4 OpenRouter credit limit.

const log = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) {
    throw new KitStop(
      `${question}\nNo terminal to answer in. Re-run with --yes to pre-confirm.`,
      2,
    );
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`${question} [y/N] `);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

async function kit(argv: readonly string[]): Promise<number> {
  const options = parseKitArgs(argv, process.cwd());
  const { ai } = loadConfig(['ai']);
  const captureConfig =
    options.productUrl === undefined && options.referenceUrl === undefined
      ? undefined
      : loadConfig(['capture']).capture;
  const client = createLlmClient(
    ai,
    options.record && !ai.mock ? { recordDir: DEFAULT_FIXTURES_DIR } : {},
  );
  log(
    `Kit ${options.kitId} → ${options.outDir}${ai.mock ? ' (MOCK_LLM: replaying recorded responses)' : ''}`,
  );
  const report = await runKit(options, {
    client,
    mockLlm: ai.mock,
    render: DEFAULT_RENDER_DEPS,
    tools: DEFAULT_TOOLS,
    confirm,
    log,
    now: () => new Date(),
    ...(captureConfig === undefined
      ? {}
      : {
          capture: (url: string, outDir: string) =>
            captureProductUrl(url, { outDir, userAgent: captureConfig.userAgent }),
          captureReference: (url: string, outDir: string) =>
            captureReference(url, { outDir, userAgent: captureConfig.userAgent }),
        }),
  });
  log('');
  log(`Done: ${String(report.files.length)} files in ${report.outDir}`);
  for (const file of report.files) {
    log(`  ${file}`);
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
      `US$${cost.usd.total.toFixed(4)} · cost.json written`,
  );
  return 0;
}

async function research(argv: readonly string[]): Promise<number> {
  const options = parseResearchArgs(argv, process.cwd());
  // Angles without a website capture nothing, so they need no capture user agent.
  const { ai } = loadConfig(['ai']);
  const captureConfig =
    options.productUrl === undefined ? undefined : loadConfig(['capture']).capture;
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
async function experiment(argv: readonly string[]): Promise<number> {
  const [name, ...rest] = argv;
  if (name !== 'competitors') {
    log(`Unknown experiment "${name ?? ''}". Try: pnpm cli experiment competitors`);
    return 2;
  }
  const urls = rest.flatMap((arg, index) => (rest[index - 1] === '--url' ? [arg] : []));
  const { ai } = loadConfig(['ai']);
  const { capture } = loadConfig(['capture']);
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
  const workDir = join(process.cwd(), 'evals', 'runs', 'competitor-discovery');
  const out = join(process.cwd(), 'evals', 'experiments', 'competitor-discovery.md');
  await mkdir(join(process.cwd(), 'evals', 'experiments'), { recursive: true });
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

async function disk(argv: readonly string[]): Promise<number> {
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
  if (!options.yes && !(await confirm('Delete these?'))) {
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

async function matrix(argv: readonly string[]): Promise<number> {
  const options = parseMatrixArgs(argv, process.cwd());
  const rows = await runMatrix(options, { render: DEFAULT_RENDER_DEPS, tools: DEFAULT_TOOLS, log });
  log(`Rendered ${String(rows.length)} videos; see ${options.outDir}/matrix.md`);
  return 0;
}

export async function main(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv;
  try {
    switch (command) {
      case 'kit':
        return await kit(rest);
      case 'matrix':
        return await matrix(rest);
      case 'research':
        return await research(rest);
      case 'disk':
        return await disk(rest);
      case 'experiment':
        return await experiment(rest);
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
    if (error instanceof KitStop) {
      log(error.message);
      return error.exitCode;
    }
    if (error instanceof ArgsError) {
      log(`${error.message}\n\n${USAGE}`);
      return 2;
    }
    if (error instanceof EnvError || error instanceof MediaError) {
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
