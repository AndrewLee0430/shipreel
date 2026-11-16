import type { KitOptions, ResearchOptions } from '@shipreel/cli';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';

import type { JobDeps } from './jobs';
import { pipeline } from './pipeline';
import type { ResearchJobDeps } from './research';

// The real dependencies of a web job: the same OpenRouter client, Remotion/ffmpeg renderers and Playwright capture
// the CLI uses (`apps/cli/src/main.ts`). Config comes only from @shipreel/config; a URL needs CAPTURE_USER_AGENT.

/** Where kits are written: `apps/web/out/<kit id>` (git-ignored). */
export function outRoot(): string {
  return resolve(process.cwd(), 'out');
}

export async function realDeps(
  options: Pick<KitOptions, 'productUrl' | 'referenceUrl'>,
): Promise<JobDeps> {
  const {
    createLlmClient,
    captureProductUrl,
    captureReference,
    DEFAULT_RENDER_DEPS,
    loadConfig,
    DEFAULT_TOOLS,
  } = await pipeline();
  const { ai } = loadConfig(['ai']);
  const needsCapture = options.productUrl !== undefined || options.referenceUrl !== undefined;
  const capture = needsCapture ? loadConfig(['capture']).capture : undefined;
  return {
    client: createLlmClient(ai),
    mockLlm: ai.mock,
    render: DEFAULT_RENDER_DEPS,
    tools: DEFAULT_TOOLS,
    ...(capture === undefined
      ? {}
      : {
          capture: (url: string, outDir: string) =>
            captureProductUrl(url, { outDir, userAgent: capture.userAgent }),
          captureReference: (url: string, outDir: string) =>
            captureReference(url, { outDir, userAgent: capture.userAgent }),
        }),
  };
}

/** Research deps; angles without a website capture nothing, so they need no capture user agent (UX3.1). */
export async function realResearchDeps(
  options: Pick<ResearchOptions, 'productUrl' | 'referenceUrl'>,
): Promise<ResearchJobDeps> {
  const { createLlmClient, captureProductUrl, captureReference, loadConfig, DEFAULT_TOOLS } =
    await pipeline();
  const { ai } = loadConfig(['ai']);
  const needsCapture = options.productUrl !== undefined || options.referenceUrl !== undefined;
  const capture = needsCapture ? loadConfig(['capture']).capture : undefined;
  return {
    client: createLlmClient(ai),
    mockLlm: ai.mock,
    tools: DEFAULT_TOOLS,
    ...(capture === undefined
      ? {}
      : {
          capture: (url: string, outDir: string, extra?: { readonly maxPages?: number }) =>
            captureProductUrl(url, {
              outDir,
              userAgent: capture.userAgent,
              ...(extra?.maxPages === undefined ? {} : { maxPages: extra.maxPages }),
            }),
          captureReference: (url: string, outDir: string) =>
            captureReference(url, { outDir, userAgent: capture.userAgent }),
        }),
  };
}

/** What the page's startup banner shows: what is missing for LLM calls, URL capture and rendering. */
export interface EnvStatus {
  readonly mock: boolean;
  /** Missing or invalid variables for the LLM gateway; empty when kits can run. */
  readonly ai: readonly string[];
  /** Missing or invalid variables for URL capture; empty when URLs can be captured. */
  readonly capture: readonly string[];
  /** Tools a kit needs that are not on PATH (ffmpeg, ffprobe). */
  readonly tools: readonly string[];
  /** Checks that did not answer within ENV_CHECK_TIMEOUT_MS; their result is unknown. */
  readonly slow: readonly string[];
}

/** Each check gets this long (UX3.1: the first /api/env took 44 s); a slow check never holds up the page. */
export const ENV_CHECK_TIMEOUT_MS = 3000;

/** The checks behind the banner, injectable for tests. */
export interface EnvChecks {
  /** Missing or invalid variables of a config area. */
  readonly config: (area: 'ai' | 'capture') => Promise<readonly string[]>;
  readonly mock: () => Promise<boolean>;
  /** Whether a tool runs (`<tool> -version` exits 0). */
  readonly tool: (name: 'ffmpeg' | 'ffprobe') => Promise<boolean>;
}

async function configModule() {
  // Only the config package (light); the pipeline packages (Remotion, Playwright) load with the first kit.
  return import(/* turbopackIgnore: true */ /* webpackIgnore: true */ '@shipreel/config');
}

export const REAL_ENV_CHECKS: EnvChecks = {
  config: async (area) => {
    const { loadConfig, EnvError } = await configModule();
    try {
      loadConfig([area]);
      return [];
    } catch (error) {
      if (error instanceof EnvError) {
        return [...error.missing, ...error.invalid.map((issue) => issue.name)];
      }
      throw error;
    }
  },
  mock: async () => {
    const { loadConfig } = await configModule();
    try {
      return loadConfig(['ai']).ai.mock;
    } catch {
      return false;
    }
  },
  tool: (name) =>
    new Promise((done) => {
      execFile(
        name,
        ['-version'],
        { timeout: ENV_CHECK_TIMEOUT_MS, windowsHide: true },
        (error) => {
          done(error === null);
        },
      );
    }),
};

type Timed<T> = { readonly value: T; readonly slow: false } | { readonly slow: true };

/** Runs a check with a time limit; a check that throws counts as a failed check. */
export async function timed<T>(check: () => Promise<T>, timeoutMs: number): Promise<Timed<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Timed<T>>((done) => {
    timer = setTimeout(() => {
      done({ slow: true });
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      check().then((value): Timed<T> => ({ value, slow: false })),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Runs every check in parallel, each with its own time limit. */
export async function checkEnv(
  checks: EnvChecks = REAL_ENV_CHECKS,
  timeoutMs: number = ENV_CHECK_TIMEOUT_MS,
): Promise<EnvStatus> {
  const [mock, ai, capture, ffmpeg, ffprobe] = await Promise.all([
    timed(checks.mock, timeoutMs),
    timed(() => checks.config('ai'), timeoutMs),
    timed(() => checks.config('capture'), timeoutMs),
    timed(() => checks.tool('ffmpeg'), timeoutMs),
    timed(() => checks.tool('ffprobe'), timeoutMs),
  ]);
  const slow = (
    [
      ['MOCK_LLM', mock],
      ['ai', ai],
      ['capture', capture],
      ['ffmpeg', ffmpeg],
      ['ffprobe', ffprobe],
    ] as const
  )
    .filter(([, result]) => result.slow)
    .map(([name]) => name);
  return {
    mock: !mock.slow && mock.value,
    ai: ai.slow ? [] : ai.value,
    capture: capture.slow ? [] : capture.value,
    tools: [
      ...(!ffmpeg.slow && !ffmpeg.value ? ['ffmpeg'] : []),
      ...(!ffprobe.slow && !ffprobe.value ? ['ffprobe'] : []),
    ],
    slow,
  };
}

export const CACHE_KEY = '__shipreelEnvStatus';
const cache = globalThis as typeof globalThis & { [CACHE_KEY]?: Promise<EnvStatus> };

/**
 * The banner's status, checked once per dev session (concurrent requests share the first check). The `run` and
 * `holder` parameters are for tests.
 */
export function envStatus(
  run: () => Promise<EnvStatus> = () => checkEnv(),
  holder: { [CACHE_KEY]?: Promise<EnvStatus> } = cache,
): Promise<EnvStatus> {
  holder[CACHE_KEY] ??= run().then(
    (status) => {
      // A check that timed out is asked again on the next request; a complete answer is kept.
      if (status.slow.length > 0) {
        Reflect.deleteProperty(holder, CACHE_KEY);
      }
      return status;
    },
    (error: unknown) => {
      Reflect.deleteProperty(holder, CACHE_KEY);
      throw error;
    },
  );
  return holder[CACHE_KEY];
}
