import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import type { JudgeId } from '../judges/index.js';
import { JUDGE_IDS } from '../judges/index.js';
import type { ImportOptions } from './import.js';
import type { RunOptions } from './run.js';
import type { EvalStep } from './types.js';
import { EVAL_STEPS } from './types.js';

// `pnpm eval` arguments → options. Pure: no file reads.

export class UsageError extends Error {
  override readonly name = 'UsageError';
}

export const USAGE = `ShipReel evals (docs/EVALS.md §10)

Usage:
  pnpm eval run --set smoke|full --name <run> [options]
      --from-step <step> --reuse <run>   Reuse <run>'s steps before <step> (${EVAL_STEPS.join(' | ')})
      --judges C01,C04 | all | none      Judges to run (default all)
      --case <id>                        Only this case of the set; repeatable
      --videos                           Also render each case's first ratio as a full video (for pairwise review)
      --compare <run>                    Report deltas and ship gates against <run>
      --force                            Run even when the estimate exceeds the month's budget
      --resume                           Continue an unfinished run of this name from its first case without a result
      --record                           Save new LLM responses as MOCK_LLM fixtures (real runs; existing ones kept)
      --overwrite-fixtures               With --record: also replace fixtures that exist
  pnpm eval cost                         This month's eval spend and the budget left
  pnpm eval compare <A> <B>              Rewrite <B>'s report against <A> (deltas, ship gates)
  pnpm eval rescore <run>                Recompute A checks, B metrics and report.md from saved outputs and verdicts
  pnpm eval review <A> <B>               Pairwise review page on localhost (A = current, B = candidate)
  pnpm eval label <run>                  Labelling and judge-calibration page on localhost
  pnpm eval calibrate [--judge <ID>]     Judge agreement with the founder's labels
  pnpm eval import --name <run> --kit <case id>=<kit dir>... [--judges ...]
                                         Make kits made outside the runner reviewable as a run
  pnpm eval snapshot <case id>...        Capture a case's URLs once (dataset creation)
`;

function guarded<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
}

/** `all` (default), `none`, or a comma list of C01–C07. */
export function parseJudges(value: string | undefined): JudgeId[] {
  if (value === undefined || value === 'all') {
    return [...JUDGE_IDS];
  }
  if (value === 'none' || value.trim() === '') {
    return [];
  }
  const ids = value.split(',').map((item) => item.trim().toUpperCase());
  for (const id of ids) {
    if (!(JUDGE_IDS as readonly string[]).includes(id)) {
      throw new UsageError(`--judges: "${id}" is not one of ${JUDGE_IDS.join(', ')}`);
    }
  }
  return ids as JudgeId[];
}

export function parseRunArgs(
  argv: readonly string[],
): RunOptions & { record: boolean; overwriteFixtures: boolean } {
  const { values, positionals } = guarded(() =>
    parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        set: { type: 'string' },
        name: { type: 'string' },
        'from-step': { type: 'string' },
        from: { type: 'string' },
        reuse: { type: 'string' },
        judges: { type: 'string' },
        case: { type: 'string', multiple: true },
        videos: { type: 'boolean' },
        compare: { type: 'string' },
        force: { type: 'boolean' },
        record: { type: 'boolean' },
        'overwrite-fixtures': { type: 'boolean' },
        resume: { type: 'boolean' },
      },
    }),
  );
  if (positionals.length > 0) {
    throw new UsageError(`Unexpected argument: ${positionals.join(' ')}`);
  }
  if (values['overwrite-fixtures'] === true && values.record !== true) {
    throw new UsageError('--overwrite-fixtures only applies with --record');
  }
  if (values.set === undefined || values.name === undefined) {
    throw new UsageError('run needs --set <set> and --name <run>');
  }
  const fromValue = values['from-step'] ?? values.from;
  if (fromValue !== undefined && !(EVAL_STEPS as readonly string[]).includes(fromValue)) {
    throw new UsageError(`--from-step must be one of: ${EVAL_STEPS.join(', ')}`);
  }
  return {
    set: values.set,
    name: values.name,
    ...(fromValue === undefined ? {} : { from: fromValue as EvalStep }),
    ...(values.reuse === undefined ? {} : { reuse: values.reuse }),
    judges: parseJudges(values.judges),
    force: values.force ?? false,
    videos: values.videos ?? false,
    ...(values.case === undefined ? {} : { cases: values.case }),
    ...(values.compare === undefined ? {} : { compare: values.compare }),
    record: values.record ?? false,
    overwriteFixtures: values['overwrite-fixtures'] ?? false,
    ...(values.resume === true ? { resume: true } : {}),
  };
}

export function parseImportArgs(argv: readonly string[], cwd: string): ImportOptions {
  const { values } = guarded(() =>
    parseArgs({
      args: [...argv],
      options: {
        name: { type: 'string' },
        kit: { type: 'string', multiple: true },
        judges: { type: 'string' },
      },
    }),
  );
  if (values.name === undefined) {
    throw new UsageError('import needs --name <run>');
  }
  const kits = (values.kit ?? []).map((value) => {
    const at = value.indexOf('=');
    if (at <= 0 || at === value.length - 1) {
      throw new UsageError(`--kit "${value}": use <case id>=<kit dir>`);
    }
    return { caseId: value.slice(0, at), dir: resolve(cwd, value.slice(at + 1)) };
  });
  return {
    name: values.name,
    kits,
    judges: values.judges === undefined ? [] : parseJudges(values.judges),
  };
}

/** Exactly `count` positional run names. */
export function parseNames(argv: readonly string[], count: number, command: string): string[] {
  const names = argv.filter((arg) => !arg.startsWith('--'));
  if (names.length !== count) {
    throw new UsageError(
      `${command} needs ${count === 1 ? 'a run name' : `${String(count)} run names`}`,
    );
  }
  return names;
}
