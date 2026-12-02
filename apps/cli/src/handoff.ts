import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

import type { ResumeStep } from './args.js';
import { RESUME_STEPS } from './args.js';

// Handoff mode in the CLI (D48, ARCHITECTURE §9.3): after exit code 5, which request files wait for an answer and the
// command that continues the kit.

/**
 * Request files in `dir` whose answer file does not exist yet, sorted. With `sinceMs`, only those this run wrote (a
 * run rewrites every question it asks): a question left by an earlier run whose inputs changed is not pending (T42).
 */
export async function pendingRequests(dir: string, sinceMs?: number): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const present = new Set(names);
  const waiting = names
    .filter((name) => name.endsWith('.request.json'))
    .filter((name) => !present.has(name.replace(/\.request\.json$/, '.answer.json')))
    .sort();
  const fresh: string[] = [];
  for (const name of waiting) {
    if (sinceMs === undefined || (await stat(join(dir, name))).mtimeMs >= sinceMs - 1000) {
      fresh.push(join(dir, name));
    }
  }
  return fresh;
}

/**
 * The step to resume from: the furthest step whose saved inputs this run either wrote (modified at or after
 * `startedMs`) or reused (before `from`). Files left by an earlier run of the same folder never count. Undefined: run
 * the same command from the start.
 */
export async function resumeStepAfter(
  stepsDir: string,
  startedMs: number,
  from: ResumeStep | undefined,
): Promise<ResumeStep | undefined> {
  const reusedBefore = from === undefined ? 0 : RESUME_STEPS.indexOf(from);
  const fresh = async (step: string, index: number): Promise<boolean> => {
    try {
      const info = await stat(join(stepsDir, `${step}.json`));
      // Reused steps come before `from` in the order ingest.upload, analyze, brief, storyboard, render (+ derive).
      return index < reusedBefore || info.mtimeMs >= startedMs - 1000;
    } catch {
      return false;
    }
  };
  const has = {
    ingest: await fresh('ingest.upload', 0),
    analyze: await fresh('analyze', 1),
    brief: await fresh('brief', 2),
    storyboard: await fresh('storyboard', 3),
    render: (await fresh('render', 4)) && (await fresh('media.derive', 4)),
  };
  // A text-only kit's brief has no scene text (T16): its copy needs only the brief.
  const textOnly =
    has.brief &&
    !has.storyboard &&
    !(
      'sceneText' in
      ((JSON.parse(await readFile(join(stepsDir, 'brief.json'), 'utf8')) as { data?: object })
        .data ?? {})
    );
  if (has.brief && ((has.storyboard && has.render) || textOnly)) {
    return 'copy';
  }
  if (has.storyboard) {
    return 'render';
  }
  if (has.brief) {
    return 'storyboard';
  }
  if (has.analyze) {
    return 'brief';
  }
  return has.ingest ? 'analyze' : from;
}

const quote = (arg: string): string => (/^[\w@%+=:,./\\-]+$/.test(arg) ? arg : JSON.stringify(arg));

/** `continueCommand` as an argv array; `--json` runs continue with `pnpm -s` so pnpm adds nothing to stdout (T42). */
export function continueArgv(argv: readonly string[], from: ResumeStep | undefined): string[] {
  const args: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--from') {
      i += 1;
      continue;
    }
    if (!arg.startsWith('--from=')) {
      args.push(arg);
    }
  }
  return [
    'pnpm',
    ...(argv.includes('--json') ? ['-s'] : []),
    'cli',
    'kit',
    ...args,
    ...(from === undefined ? [] : ['--from', from]),
  ];
}

/** An argv array as one shell line (arguments with spaces or quotes are JSON-quoted). */
export const commandLine = (argv: readonly string[]): string => argv.map(quote).join(' ');

/** `pnpm cli kit` with the same arguments, `--from` replaced by `from` (dropped when undefined). */
export function continueCommand(argv: readonly string[], from: ResumeStep | undefined): string {
  return commandLine(continueArgv(argv, from));
}
