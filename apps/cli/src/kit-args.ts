import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { z } from 'zod';

import type { KitOptions } from './args.js';
import { ArgsError, parseKitArgs } from './args.js';
import { KitStop } from './kit.js';

// The arguments a kit folder was made with (T44): `pnpm cli kit` writes them beside the outputs, so `pnpm cli edit`
// can re-render the kit after a text edit or a hook switch without asking for them again. A first run writes the file;
// a resumed run (`--from`, the handoff's continue command) keeps it, so a one-ratio re-render never narrows a later
// edit. Paths stay as the kit command resolved them: the notes, the recording and the logo are read again from there.

export const KIT_ARGS_FILE = 'kit-args.json';

export const KitArgsFileSchema = z
  .object({
    kind: z.literal('shipreel.kit.args'),
    version: z.literal(1),
    /** The kit command's arguments, without `--from` and `--record`. */
    argv: z.array(z.string()),
    /** The folder they were given in (relative paths resolve against it). */
    cwd: z.string(),
  })
  .strict();
export type KitArgsFile = z.infer<typeof KitArgsFileSchema>;

/** The kit command's arguments as saved: `--from <step>` and `--record` belong to one run, not to the kit. */
export function kitArgv(argv: readonly string[]): string[] {
  const kept: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    if (arg === '--from') {
      i += 1;
    } else if (!arg.startsWith('--from=') && arg !== '--record') {
      kept.push(arg);
    }
  }
  return kept;
}

/** Writes `kit-args.json` on a first run (no `--from`) or when the folder has none yet. */
export async function saveKitArgs(
  options: Pick<KitOptions, 'outDir' | 'from'>,
  argv: readonly string[],
  cwd: string,
): Promise<void> {
  const path = join(options.outDir, KIT_ARGS_FILE);
  if (options.from !== undefined && (await stat(path).catch(() => undefined)) !== undefined) {
    return;
  }
  const file: KitArgsFile = {
    kind: 'shipreel.kit.args',
    version: 1,
    argv: kitArgv(argv),
    cwd,
  };
  await mkdir(options.outDir, { recursive: true });
  await writeFile(path, `${JSON.stringify(file, null, 2)}\n`);
}

/**
 * The kit options of a kit folder, from its `kit-args.json`, with the folder as the output folder (a moved folder
 * still works). Exit 2 naming the fix when the file is missing or no longer parses.
 */
export async function loadKitArgs(kitDir: string): Promise<KitOptions> {
  const path = join(kitDir, KIT_ARGS_FILE);
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch {
    throw new KitStop(
      `${kitDir} has no ${KIT_ARGS_FILE}: it is not a kit folder, or it was made before \`pnpm cli edit\` existed. ` +
        'Run its kit command once more with --from copy (it writes the file and renders nothing; the posts are written again), then edit.',
      2,
    );
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    json = undefined;
  }
  const parsed = KitArgsFileSchema.safeParse(json);
  if (!parsed.success) {
    throw new KitStop(`${path} is not a valid kit arguments file`, 2);
  }
  try {
    return { ...parseKitArgs(parsed.data.argv, parsed.data.cwd), outDir: kitDir };
  } catch (error) {
    if (error instanceof ArgsError) {
      throw new KitStop(`${path}: the saved kit arguments no longer parse: ${error.message}`, 2);
    }
    throw error;
  }
}
