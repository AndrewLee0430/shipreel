import { access, readdir, readFile, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { musicTracks } from '@shipreel/audio';
import { chromiumInstalled } from '@shipreel/capture';
import type { SystemResources } from '@shipreel/compositions';
import { chooseRenderSettings, freeMemoryForTabs, systemResources } from '@shipreel/compositions';
import type { EnvSource } from '@shipreel/config';
import { EnvError, envPresence, loadBrainConfig, loadConfig } from '@shipreel/config';
import { DEFAULT_TOOLS, runTool } from '@shipreel/media';
import { z } from 'zod';

import type { Brain } from './args.js';
import { BRAINS } from './args.js';

// `pnpm cli doctor` (T42, PRD §10 代理技能): can this machine make a kit with the chosen brain? Each check says ok,
// warn or fail and how to fix it. Variables are reported as set or missing, never their values (`envPresence`).
// Exit 0 when nothing fails, 2 otherwise.

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

export const DOCTOR_STATUSES = ['ok', 'warn', 'fail'] as const;

export const DoctorCheckSchema = z.object({
  id: z.enum([
    'node',
    'ffmpeg',
    'ffprobe',
    'remotion',
    'playwright',
    'music',
    'disk',
    'memory',
    'brain',
    'capture',
  ]),
  status: z.enum(DOCTOR_STATUSES),
  detail: z.string(),
  /** What to do about a warn or fail; null when ok. */
  fix: z.string().nullable(),
});
export type DoctorCheck = z.infer<typeof DoctorCheckSchema>;

/** `pnpm cli doctor --json` (`pnpm cli schema doctor`). */
export const DoctorReportSchema = z.object({
  kind: z.literal('shipreel.doctor'),
  version: z.literal(1),
  brain: z.enum(BRAINS),
  /** True when no check fails: the brain can run a kit on this machine. */
  ready: z.boolean(),
  exitCode: z.union([z.literal(0), z.literal(2)]),
  checks: z.array(DoctorCheckSchema),
});
export type DoctorReport = z.infer<typeof DoctorReportSchema>;

/** What doctor looks at, injectable for tests. */
export interface DoctorChecks {
  readonly nodeVersion: string;
  /** The root package.json's `engines.node`. */
  readonly engines: () => Promise<string | undefined>;
  /** The tool's version, or undefined when it does not run. */
  readonly toolVersion: (tool: 'ffmpeg' | 'ffprobe') => Promise<string | undefined>;
  /** Remotion's Chrome Headless Shell is downloaded. */
  readonly remotionShell: () => Promise<boolean>;
  readonly playwrightChromium: () => Promise<boolean>;
  /** Library tracks and the ones whose file is missing. */
  readonly music: () => Promise<{ total: number; missing: readonly string[] }>;
  /** Free bytes where kits are written; undefined when unknown. */
  readonly freeBytes: () => Promise<number | undefined>;
  /** Free memory and CPU threads now, as the render step reads them (`chooseRenderSettings`). */
  readonly resources: () => SystemResources;
  /** The variables to check; absent: the process environment, read only by @shipreel/config. */
  readonly env?: EnvSource;
}

const exists = async (path: string): Promise<boolean> => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};

export const REAL_DOCTOR_CHECKS: DoctorChecks = {
  nodeVersion: process.versions.node,
  engines: async () => {
    try {
      const json = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8')) as {
        engines?: { node?: string };
      };
      return json.engines?.node;
    } catch {
      return undefined;
    }
  },
  toolVersion: async (tool) => {
    try {
      const { stdout } = await runTool(DEFAULT_TOOLS[tool], ['-version'], { timeoutMs: 10_000 });
      return /version\s+(\S+)/.exec(stdout)?.[1] ?? 'unknown version';
    } catch {
      return undefined;
    }
  },
  remotionShell: async () => {
    // Remotion downloads it into node_modules/.remotion/chrome-headless-shell/<version>/ on the first render.
    for (const base of ['', 'packages/compositions', 'apps/cli']) {
      try {
        const dir = join(ROOT, base, 'node_modules', '.remotion', 'chrome-headless-shell');
        if ((await readdir(dir)).length > 0) {
          return true;
        }
      } catch {
        // not here
      }
    }
    return false;
  },
  playwrightChromium: chromiumInstalled,
  music: async () => {
    const tracks = musicTracks();
    const missing: string[] = [];
    for (const track of tracks) {
      if (!(await exists(track.src))) {
        missing.push(track.id);
      }
    }
    return { total: tracks.length, missing };
  },
  freeBytes: async () => {
    try {
      const info = await statfs(process.cwd());
      return info.bavail * info.bsize;
    } catch {
      return undefined;
    }
  },
  resources: systemResources,
};

/** Parses `>=22.19.0 <23` style ranges (the engines field); unknown operators count as not met. */
export function satisfies(version: string, range: string): boolean {
  const parts = (text: string): number[] =>
    text
      .replace(/^v/, '')
      .split('.')
      .map((part) => Number.parseInt(part, 10) || 0);
  const compare = (a: number[], b: number[]): number => {
    for (let i = 0; i < 3; i += 1) {
      const diff = (a[i] ?? 0) - (b[i] ?? 0);
      if (diff !== 0) {
        return diff;
      }
    }
    return 0;
  };
  const current = parts(version);
  return range
    .trim()
    .split(/\s+/)
    .every((comparator) => {
      const match = /^(>=|<=|>|<|=)?(\d.*)$/.exec(comparator);
      if (match === null) {
        return false;
      }
      const order = compare(current, parts(match[2] ?? ''));
      switch (match[1]) {
        case '>=':
          return order >= 0;
        case '<=':
          return order <= 0;
        case '>':
          return order > 0;
        case '<':
          return order < 0;
        default:
          return order === 0;
      }
    });
}

const GB = 1024 ** 3;
const gb = (bytes: number): string => (bytes / GB).toFixed(1);

/**
 * Free memory against the render step's settings (T43): below the mark where `chooseRenderSettings` drops to one
 * Chromium tab a render still works, only slower (T42.1: a 16:9 video took 179–213 s at one tab, 67 s at three).
 */
export function memoryCheck(resources: SystemResources): DoctorCheck {
  const tabs = chooseRenderSettings(resources).concurrency;
  const free = `${gb(resources.freeMemoryBytes)} GB free memory`;
  if (Math.floor(resources.cpuCount / 2) < 2) {
    return check(
      'memory',
      'ok',
      `${free}; ${String(resources.cpuCount)} CPU threads: renders use one browser tab`,
    );
  }
  if (tabs > 1) {
    return check('memory', 'ok', `${free}: renders use ${String(tabs)} browser tabs`);
  }
  return check(
    'memory',
    'warn',
    `${free}: renders use one browser tab (two from ${gb(freeMemoryForTabs(2))} GB free)`,
    'Expect renders about 2–3× slower (a 16:9 video took about 3 min instead of about 1 min on an 8 GB laptop); close other apps before rendering to free memory',
  );
}
const OPENROUTER_VARS = ['LLM_API_KEY', 'LLM_MODEL_VISION', 'LLM_MODEL_WRITER', 'LLM_MODEL_CHEAP'];

const check = (
  id: DoctorCheck['id'],
  status: DoctorCheck['status'],
  detail: string,
  fix: string | null = null,
): DoctorCheck => ({ id, status, detail, fix: status === 'ok' ? null : fix });

function brainCheck(brain: Brain, env: EnvSource | undefined): DoctorCheck {
  const withEnv = <T>(run: (source?: EnvSource) => T): T => (env === undefined ? run() : run(env));
  let problems: string[] = [];
  try {
    withEnv((source) => loadBrainConfig(brain, source));
  } catch (error) {
    if (!(error instanceof EnvError)) {
      throw error;
    }
    problems = [...error.missing, ...error.invalid.map((issue) => issue.name)];
  }
  if (brain === 'agent') {
    return problems.length === 0
      ? check(
          'brain',
          'ok',
          'agent: no key needed; your coding agent answers <out>/handoff/*.request.json (the frames and text go to its model provider)',
        )
      : check(
          'brain',
          'fail',
          `agent: invalid ${problems.join(', ')}`,
          'Fix these variables in .env (see .env.example)',
        );
  }
  const presence = withEnv((source) => envPresence(OPENROUTER_VARS, source));
  const listed = OPENROUTER_VARS.map((name) => `${name} ${presence[name] ?? 'missing'}`).join(', ');
  let mock = false;
  try {
    mock = withEnv((source) => loadConfig(['ai'], source)).ai.mock;
  } catch {
    // invalid MOCK_LLM: reported with the problems above
  }
  if (problems.length > 0) {
    return check(
      'brain',
      'fail',
      `openrouter: ${listed}${problems.some((name) => !OPENROUTER_VARS.includes(name)) ? `; invalid ${problems.filter((name) => !OPENROUTER_VARS.includes(name)).join(', ')}` : ''}`,
      `Set ${problems.join(', ')} in .env (see .env.example), or use --brain agent (no key: your coding agent answers)`,
    );
  }
  return check(
    'brain',
    'ok',
    `openrouter: ${listed}${mock ? ' (MOCK_LLM on: recorded replies are replayed, no call is made)' : ''}`,
  );
}

export async function runDoctor(
  brain: Brain,
  checks: DoctorChecks = REAL_DOCTOR_CHECKS,
): Promise<DoctorReport> {
  const [engines, ffmpeg, ffprobe, shell, chromium, music, free] = await Promise.all([
    checks.engines(),
    checks.toolVersion('ffmpeg'),
    checks.toolVersion('ffprobe'),
    checks.remotionShell(),
    checks.playwrightChromium(),
    checks.music(),
    checks.freeBytes(),
  ]);
  const env = checks.env;
  const capture = (
    env === undefined
      ? envPresence(['CAPTURE_USER_AGENT'])
      : envPresence(['CAPTURE_USER_AGENT'], env)
  ).CAPTURE_USER_AGENT;
  const tool = (name: 'ffmpeg' | 'ffprobe', version: string | undefined): DoctorCheck =>
    version === undefined
      ? check(
          name,
          'fail',
          `${name} is not on PATH`,
          `Install ffmpeg (it brings ffprobe) and put it on PATH, e.g. winget install ffmpeg, brew install ffmpeg or apt install ffmpeg`,
        )
      : check(name, 'ok', `${name} ${version}`);
  const result: DoctorCheck[] = [
    engines === undefined
      ? check(
          'node',
          'warn',
          `Node ${checks.nodeVersion} (no engines field found)`,
          'Use Node 22 LTS',
        )
      : satisfies(checks.nodeVersion, engines)
        ? check('node', 'ok', `Node ${checks.nodeVersion} (engines ${engines})`)
        : check(
            'node',
            'fail',
            `Node ${checks.nodeVersion} is outside engines ${engines}`,
            `Install a Node version in ${engines}`,
          ),
    tool('ffmpeg', ffmpeg),
    tool('ffprobe', ffprobe),
    shell
      ? check('remotion', 'ok', 'Chrome Headless Shell for rendering is downloaded')
      : check(
          'remotion',
          'warn',
          'Chrome Headless Shell is not downloaded yet',
          'Nothing to do: the first render downloads it (about 100 MB, needs the network once)',
        ),
    chromium
      ? check('playwright', 'ok', 'Playwright Chromium is installed (for --url and --reference)')
      : check(
          'playwright',
          'warn',
          'Playwright Chromium is not installed; only --url and --reference need it',
          'pnpm --filter @shipreel/capture exec playwright install chromium',
        ),
    music.total === 0
      ? check(
          'music',
          'warn',
          'The music library has no tracks: videos render silent',
          'Restore packages/audio/library',
        )
      : music.missing.length > 0
        ? check(
            'music',
            'fail',
            `${String(music.missing.length)} of ${String(music.total)} music tracks have no file: ${music.missing.join(', ')}`,
            'Restore the files listed in packages/audio/library.json, or render with --music none',
          )
        : check('music', 'ok', `${String(music.total)} music tracks`),
    free === undefined
      ? check('disk', 'warn', 'Free disk space is unknown', 'Keep a few GB free for renders')
      : free < GB
        ? check(
            'disk',
            'fail',
            `${(free / GB).toFixed(1)} GB free`,
            'Free at least 1 GB (pnpm disk --prune lists what can go)',
          )
        : free < 5 * GB
          ? check(
              'disk',
              'warn',
              `${(free / GB).toFixed(1)} GB free`,
              'Renders and caches grow; pnpm disk --prune lists what can go',
            )
          : check('disk', 'ok', `${(free / GB).toFixed(1)} GB free`),
    memoryCheck(checks.resources()),
    brainCheck(brain, env),
    capture === 'set'
      ? check('capture', 'ok', 'CAPTURE_USER_AGENT set (for --url and --reference)')
      : check(
          'capture',
          'warn',
          'CAPTURE_USER_AGENT missing; only --url and --reference need it',
          'Set CAPTURE_USER_AGENT in .env: an identifiable user agent with a contact URL',
        ),
  ];
  const ready = result.every((entry) => entry.status !== 'fail');
  return {
    kind: 'shipreel.doctor',
    version: 1,
    brain,
    ready,
    exitCode: ready ? 0 : 2,
    checks: result,
  };
}

/** The terminal form of the report. */
export function doctorLines(report: DoctorReport): string[] {
  const label = { ok: 'ok  ', warn: 'warn', fail: 'FAIL' } as const;
  return [
    `ShipReel doctor (brain: ${report.brain})`,
    ...report.checks.flatMap((entry) => [
      `  ${label[entry.status]}  ${entry.id.padEnd(10)} ${entry.detail}`,
      ...(entry.fix === null ? [] : [`              fix: ${entry.fix}`]),
    ]),
    report.ready
      ? `Ready: this machine can make a kit with --brain ${report.brain}.`
      : 'Not ready: fix the FAIL lines above (exit code 2).',
  ];
}
