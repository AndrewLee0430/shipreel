import { cp, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { HandoffRequest } from '@shipreel/ai';
import type { RenderKitDeps } from '@shipreel/compositions';
import { DEFAULT_RENDER_DEPS, planCarousel } from '@shipreel/compositions';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { CliIo } from './cli.js';
import { main } from './cli.js';
import type { DoctorChecks } from './doctor.js';
import { DoctorReportSchema, satisfies } from './doctor.js';
import type { KitResult } from './result.js';
import { KitResultSchema } from './result.js';

// T42: `pnpm cli kit --json`, `--stills`, `doctor` and `schema`, through `main` with the demo fixture (MOCK_LLM
// replay or handoff files), real ffmpeg and fake Remotion renderers. Nothing touches the network.

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const DEMO = [
  '--update',
  'fixtures/media/acme-export-demo.md',
  '--recording',
  'fixtures/media/acme-export-demo.webm',
  '--masks',
  'fixtures/media/acme-export-demo.masks.json',
  '--fact',
  'Exports handle up to 100,000 rows per report.',
  '--cta',
  'https://acme-demo.test/reports',
  '--locales',
  'en',
  '--kit-id',
  'acme-export-demo-en',
  '--video',
  '16:9',
  '--carousel',
  '--gif',
  '--copy',
  'x,linkedin',
  '--changelog',
];
/** 1×1 PNG, enough for pdf-lib and the contact sheet. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const render: RenderKitDeps = {
  ...DEFAULT_RENDER_DEPS,
  bundle: () => Promise.resolve('bundle://fake'),
  serve: () =>
    Promise.resolve({
      origin: 'http://127.0.0.1:1',
      urlFor: (path: string) => `http://127.0.0.1:1/${encodeURIComponent(path)}`,
      close: () => Promise.resolve(),
    }),
  renderVideo: async ({ output }) => {
    await writeFile(output, 'video');
    return { path: output, seconds: 1 };
  },
  renderCarousel: async ({ props, outDir, baseName }) => {
    const pages: string[] = [];
    for (let i = 0; i < planCarousel(props.storyboard).length; i += 1) {
      const page = join(outDir, `${baseName ?? 'carousel'}-${String(i + 1).padStart(2, '0')}.png`);
      await writeFile(page, PNG);
      pages.push(page);
    }
    return { pages, seconds: 1 };
  },
  renderImageCard: async ({ output }) => {
    await writeFile(output, PNG);
    return { path: output, seconds: 1 };
  },
  renderWatermark: async ({ output }) => {
    await writeFile(output, PNG);
    return { path: output, seconds: 1 };
  },
  extractStill: async (_video, _atMs, output) => {
    await writeFile(output, PNG);
    return output;
  },
  renderPreviewStills: () => Promise.reject(new Error('no preview stills without a terminal')),
  mixAudio: async (mix) => {
    await writeFile(mix.output, 'video with audio');
    return { path: mix.output };
  },
};

interface Run {
  readonly code: number;
  readonly stdout: string[];
  readonly stderr: string;
}

async function cli(argv: readonly string[], io: Partial<CliIo> = {}): Promise<Run> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await main(argv, {
    stdout: (text) => stdout.push(text),
    stderr: (text) => stderr.push(text),
    env: { MOCK_LLM: 'true' },
    cwd: ROOT,
    kitDeps: { render, now: () => new Date('2026-10-13T00:00:00.000Z') },
    ...io,
  });
  return { code, stdout, stderr: stderr.join('') };
}

/** stdout holds exactly one JSON document, valid against the result schema, with the same exit code. */
function result(run: Run): KitResult {
  expect(run.stdout).toHaveLength(1);
  const parsed = KitResultSchema.parse(JSON.parse(run.stdout[0] ?? ''));
  expect(parsed.exitCode).toBe(run.code);
  return parsed;
}

const dirs: string[] = [];
const tempDir = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-json-'));
  dirs.push(dir);
  return dir;
};
afterAll(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

let doneDir: string;
let done: KitResult;
let doneRun: Run;
beforeAll(async () => {
  doneDir = await tempDir();
  doneRun = await cli(['kit', ...DEMO, '--yes', '--json', '--stills', '--out', doneDir]);
  done = result(doneRun);
});

describe('pnpm cli kit --json (T42)', () => {
  it('done: files with kind, ratio and locale; flags; cost; logs only on stderr', () => {
    expect(done).toMatchObject({ status: 'done', exitCode: 0, outDir: doneDir, message: null });
    expect(done.pending).toEqual([]);
    expect(done.continue).toBeNull();
    const video = done.files.find((file) => file.kind === 'video');
    expect(video).toMatchObject({ ratio: '16:9', locale: 'en', platform: null });
    expect(video?.path.startsWith(doneDir)).toBe(true);
    expect(
      done.files
        .filter((file) => file.kind === 'social')
        .map((file) => [file.platform, file.ratio])
        .sort(),
    ).toEqual([
      ['linkedin', null],
      ['x', null],
    ]);
    expect(done.files.map((file) => file.kind)).toContain('changelog');
    expect(done.files.map((file) => file.kind)).toContain('gif');
    expect(done.cost).toMatchObject({ brain: 'openrouter', usd: 0, bySource: { mock: 5 } });
    expect(doneRun.stderr).toContain('Done:');
    expect(doneRun.stdout[0]).not.toContain('Done:');
  });

  it('--stills without a terminal: a key still per scene of the video and one contact sheet', async () => {
    expect(done.stills.length).toBeGreaterThanOrEqual(4);
    expect(new Set(done.stills.map((still) => still.sceneId)).size).toBe(done.stills.length);
    for (const still of done.stills) {
      expect(still).toMatchObject({ ratio: '16:9', locale: 'en' });
      expect((await stat(still.path)).size).toBeGreaterThan(0);
    }
    expect(done.stills.map((still) => still.frame)).toEqual(
      [...done.stills.map((still) => still.frame)].sort((a, b) => a - b),
    );
    expect(done.contactSheet).toBe(join(doneDir, 'stills', 'contact-sheet.png'));
    const sheet = await readFile(done.contactSheet ?? '');
    expect(sheet.subarray(1, 4).toString()).toBe('PNG');
  });

  it('exit 5: the pending requests and the continue command, as argv and as a line', async () => {
    const dir = await tempDir();
    const run = await cli(
      ['kit', ...DEMO, '--autopilot', '--json', '--brain', 'agent', '--out', dir],
      {
        env: {},
      },
    );
    const waiting = result(run);
    expect(waiting).toMatchObject({
      status: 'answer_needed',
      exitCode: 5,
      outDir: dir,
      cost: null,
    });
    expect(waiting.pending).toEqual([
      { path: join(dir, 'handoff', 'analyze-1.request.json'), task: 'analyze', n: 1 },
    ]);
    expect(waiting.continue?.argv.slice(0, 4)).toEqual(['pnpm', '-s', 'cli', 'kit']);
    expect(waiting.continue?.argv.slice(-2)).toEqual(['--from', 'analyze']);
    expect(waiting.continue?.command).toContain('pnpm -s cli kit --update');

    // `pnpm cli schema answer.<schemaName>` prints exactly the request file's responseSchema.
    const request = JSON.parse(
      await readFile(waiting.pending[0]?.path ?? '', 'utf8'),
    ) as HandoffRequest;
    const schema = await cli(['schema', `answer.${request.schemaName}`]);
    expect(schema.code).toBe(0);
    expect(JSON.parse(schema.stdout.join(''))).toEqual(request.responseSchema);
  });

  it('exit 3 under --yes and exit 1 under --autopilot: red_flags with the flags that stopped the run', async () => {
    const dir = await tempDir();
    await cp(join(doneDir, 'steps'), join(dir, 'steps'), { recursive: true });
    const boardPath = join(dir, 'steps', 'storyboard.json');
    const board = JSON.parse(await readFile(boardPath, 'utf8')) as {
      data: {
        storyboard: { scenes: { id: string; captions: Record<string, string> }[] };
        flags: unknown[];
      };
    };
    const scene = board.data.storyboard.scenes.find((candidate) => candidate.id === 'chapter-1');
    if (scene === undefined) {
      throw new Error('the demo storyboard has no chapter-1');
    }
    scene.captions.en = 'Exports 3x faster';
    board.data.flags = [];
    await writeFile(boardPath, JSON.stringify(board));
    for (const [flag, code] of [
      ['--yes', 3],
      ['--autopilot', 1],
    ] as const) {
      const run = await cli(['kit', ...DEMO, flag, '--json', '--out', dir, '--from', 'render']);
      const stopped = result(run);
      expect(stopped).toMatchObject({ status: 'red_flags', exitCode: code, outDir: dir });
      expect(stopped.flags.some((entry) => entry.red && entry.text.includes('3x'))).toBe(true);
      expect(stopped.message).toContain('storyboard');
    }
  });

  it('exit 2: bad_input for bad arguments, still one JSON document', async () => {
    const run = await cli(['kit', '--json', '--video', '16:9']);
    expect(result(run)).toMatchObject({
      status: 'bad_input',
      exitCode: 2,
      outDir: null,
      message: '--update <file> is required',
    });
  });

  it('`schema result` is the JSON Schema of this result', async () => {
    const run = await cli(['schema', 'result']);
    expect(JSON.parse(run.stdout.join(''))).toEqual(
      z.toJSONSchema(KitResultSchema, { io: 'output', unrepresentable: 'any' }),
    );
    const list = await cli(['schema', '--list']);
    expect(list.stdout.join('')).toContain('step.storyboard');
    expect((await cli(['schema', 'nothing'])).code).toBe(2);
  });
});

describe('pnpm cli doctor (T42)', () => {
  const healthy: DoctorChecks = {
    nodeVersion: '22.23.4',
    engines: () => Promise.resolve('>=22.19.0 <23'),
    toolVersion: () => Promise.resolve('9.0.2'),
    remotionShell: () => Promise.resolve(true),
    playwrightChromium: () => Promise.resolve(true),
    music: () => Promise.resolve({ total: 24, missing: [] }),
    freeBytes: () => Promise.resolve(50 * 1024 ** 3),
    resources: () => ({ freeMemoryBytes: 8 * 1024 ** 3, cpuCount: 8 }),
  };
  const keys = {
    LLM_API_KEY: 'sk-or-SECRET-VALUE',
    LLM_MODEL_VISION: 'vendor/vision-secret-model',
    LLM_MODEL_WRITER: 'vendor/writer-secret-model',
    LLM_MODEL_CHEAP: 'vendor/cheap-secret-model',
    LLM_MODEL_JUDGE: 'other/judge-secret-model',
    CAPTURE_USER_AGENT: 'ShipReelBot/1.0 (+https://secret.example)',
  };
  const doctor = async (
    argv: readonly string[],
    checks: DoctorChecks,
    env: Record<string, string>,
  ) => {
    const run = await cli(['doctor', ...argv], { doctorChecks: checks, env });
    return { ...run, text: run.stdout.join('') + run.stderr };
  };

  it('all ok: exit 0, every check ok, no value printed', async () => {
    const run = await doctor(['--json'], healthy, keys);
    expect(run.code).toBe(0);
    const report = DoctorReportSchema.parse(JSON.parse(run.stdout.join('')));
    expect(report.ready).toBe(true);
    expect(report.checks.every((check) => check.status === 'ok')).toBe(true);
    expect(report.checks.find((check) => check.id === 'brain')?.detail).toContain(
      'LLM_API_KEY set',
    );
    const text = (await doctor([], healthy, keys)).text;
    for (const value of Object.values(keys)) {
      expect(run.text).not.toContain(value);
      expect(text).not.toContain(value);
    }
    expect(text).toContain('Ready');
  });

  it('ffmpeg missing: exit 2 naming the fix', async () => {
    const run = await doctor(
      ['--json'],
      {
        ...healthy,
        toolVersion: (tool) => Promise.resolve(tool === 'ffmpeg' ? undefined : '9.0.2'),
      },
      keys,
    );
    expect(run.code).toBe(2);
    const report = DoctorReportSchema.parse(JSON.parse(run.stdout.join('')));
    expect(report.checks.find((check) => check.id === 'ffmpeg')).toMatchObject({
      status: 'fail',
    });
    expect(report.checks.find((check) => check.id === 'ffmpeg')?.fix).toContain('ffmpeg');
    expect(report.checks.find((check) => check.id === 'ffprobe')?.status).toBe('ok');
  });

  it('a missing key fails only the openrouter brain', async () => {
    const noKey: Record<string, string> = { ...keys, LLM_API_KEY: '' };
    const openrouter = await doctor(['--json'], healthy, noKey);
    expect(openrouter.code).toBe(2);
    const brain = DoctorReportSchema.parse(JSON.parse(openrouter.stdout.join(''))).checks.find(
      (check) => check.id === 'brain',
    );
    expect(brain).toMatchObject({ status: 'fail' });
    expect(brain?.detail).toContain('LLM_API_KEY missing');
    expect(brain?.fix).toContain('--brain agent');
    const agent = await doctor(['--json', '--brain', 'agent'], healthy, noKey);
    expect(agent.code).toBe(0);
    for (const value of Object.values(noKey).filter((entry) => entry !== '')) {
      expect(openrouter.text).not.toContain(value);
      expect(agent.text).not.toContain(value);
    }
  });

  it('warns, without failing, about the parts only some kits need', async () => {
    const run = await doctor(
      ['--json'],
      {
        ...healthy,
        remotionShell: () => Promise.resolve(false),
        playwrightChromium: () => Promise.resolve(false),
      },
      { ...keys, CAPTURE_USER_AGENT: '' },
    );
    expect(run.code).toBe(0);
    const statuses = Object.fromEntries(
      DoctorReportSchema.parse(JSON.parse(run.stdout.join(''))).checks.map((check) => [
        check.id,
        check.status,
      ]),
    );
    expect(statuses).toMatchObject({ remotion: 'warn', playwright: 'warn', capture: 'warn' });
  });

  it('free memory (T43): warns, never fails, below the two-tab mark of the render step', async () => {
    const memory = async (freeMemoryBytes: number, cpuCount: number) => {
      const run = await doctor(
        ['--json'],
        { ...healthy, resources: () => ({ freeMemoryBytes, cpuCount }) },
        keys,
      );
      const report = DoctorReportSchema.parse(JSON.parse(run.stdout.join('')));
      return { code: run.code, check: report.checks.find((entry) => entry.id === 'memory') };
    };
    const plenty = await memory(8 * 1024 ** 3, 8);
    expect(plenty.check).toMatchObject({ status: 'ok', fix: null });
    expect(plenty.check?.detail).toBe('8.0 GB free memory: renders use 4 browser tabs');

    // T42.1's laptop: 1.37 GB free, 8 threads → one tab.
    const low = await memory(1.37 * 1024 ** 3, 8);
    expect(low.code).toBe(0);
    expect(low.check?.status).toBe('warn');
    expect(low.check?.detail).toBe(
      '1.4 GB free memory: renders use one browser tab (two from 2.3 GB free)',
    );
    expect(low.check?.fix).toContain('2–3× slower');

    // Two CPU threads render in one tab whatever the memory: nothing to warn about.
    const fewCpus = await memory(1.37 * 1024 ** 3, 2);
    expect(fewCpus.check?.status).toBe('ok');
    expect(fewCpus.check?.detail).toContain('2 CPU threads: renders use one browser tab');

    const text = (
      await doctor(
        [],
        { ...healthy, resources: () => ({ freeMemoryBytes: 1.37 * 1024 ** 3, cpuCount: 8 }) },
        keys,
      )
    ).text;
    expect(text).toMatch(/warn\s+memory\s+1\.4 GB free memory/);
  });

  it('reads the engines range', () => {
    expect(satisfies('22.23.4', '>=22.19.0 <23')).toBe(true);
    expect(satisfies('22.18.0', '>=22.19.0 <23')).toBe(false);
    expect(satisfies('24.1.0', '>=22.19.0 <23')).toBe(false);
  });
});
