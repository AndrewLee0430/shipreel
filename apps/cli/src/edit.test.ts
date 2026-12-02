import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { HandoffRequest } from '@shipreel/ai';
import type { RenderKitDeps } from '@shipreel/compositions';
import { DEFAULT_RENDER_DEPS, planCarousel } from '@shipreel/compositions';
import type { BriefStep } from '@shipreel/schema';
import { briefOf } from '@shipreel/schema';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { CliIo } from './cli.js';
import { main } from './cli.js';
import { KIT_ARGS_FILE } from './kit-args.js';
import type { EditResult } from './result.js';
import { EditResultSchema } from './result.js';
import { readBriefStep } from './text-edits.js';

// T44 (I18): `pnpm cli edit` through `main` on the demo kit (MOCK_LLM replay, real ffmpeg, fake Remotion renderers),
// as an agent runs it: --json, the handoff brain for the calls an edit makes. Nothing touches the network.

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
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

/** Fake Remotion renderers that log what they render. */
function renderer(log: string[]): RenderKitDeps {
  return {
    ...DEFAULT_RENDER_DEPS,
    bundle: () => Promise.resolve('bundle://fake'),
    serve: () =>
      Promise.resolve({
        origin: 'http://127.0.0.1:1',
        urlFor: (path: string) => `http://127.0.0.1:1/${encodeURIComponent(path)}`,
        close: () => Promise.resolve(),
      }),
    renderVideo: async ({ output, props }) => {
      log.push(`video:${props.spec.locale}`);
      await writeFile(output, 'video');
      return { path: output, seconds: 1 };
    },
    renderCarousel: async ({ props, outDir, baseName }) => {
      log.push('carousel');
      const pages: string[] = [];
      for (let i = 0; i < planCarousel(props.storyboard).length; i += 1) {
        const page = join(
          outDir,
          `${baseName ?? 'carousel'}-${String(i + 1).padStart(2, '0')}.png`,
        );
        await writeFile(page, PNG);
        pages.push(page);
      }
      return { pages, seconds: 1 };
    },
    renderImageCard: async ({ output }) => {
      log.push('card');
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
    renderPreviewStills: () => Promise.reject(new Error('no preview stills in an edit')),
    mixAudio: async (mix) => {
      await writeFile(mix.output, 'video with audio');
      return { path: mix.output };
    },
  };
}

interface Run {
  readonly code: number;
  readonly stdout: string[];
  readonly stderr: string;
  readonly renders: string[];
}

async function cli(argv: readonly string[], io: Partial<CliIo> = {}): Promise<Run> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const renders: string[] = [];
  const code = await main(argv, {
    stdout: (text) => stdout.push(text),
    stderr: (text) => stderr.push(text),
    env: { MOCK_LLM: 'true' },
    cwd: ROOT,
    kitDeps: { render: renderer(renders), now: () => new Date('2026-12-02T00:00:00.000Z') },
    ...io,
  });
  return { code, stdout, stderr: stderr.join(''), renders };
}

/** stdout holds exactly one JSON document, valid against the edit result schema, with the same exit code. */
function result(run: Run): EditResult {
  expect(run.stdout).toHaveLength(1);
  const parsed = EditResultSchema.parse(JSON.parse(run.stdout[0] ?? ''));
  expect(parsed.exitCode).toBe(run.code);
  return parsed;
}

const dirs: string[] = [];
const tempDir = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'shipreel-cli-edit-'));
  dirs.push(dir);
  return dir;
};
afterAll(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

let kitDir: string;
beforeAll(async () => {
  kitDir = await tempDir();
  const made = await cli(['kit', ...DEMO, '--yes', '--json', '--out', kitDir]);
  expect(made.code).toBe(0);
});

/** A copy of the finished demo kit, so each test edits its own. */
async function kitCopy(): Promise<string> {
  const dir = await tempDir();
  await cp(kitDir, dir, { recursive: true });
  return dir;
}

const step = async (dir: string): Promise<BriefStep> => (await readBriefStep(dir)).step;

/** The first scene line with a limit of at least `chars`. */
function captionLine(listed: EditResult, chars: number): { sceneId: string; limit: number } {
  const line = listed.lines.find(
    (candidate) => candidate.field === 'caption' && (candidate.limit ?? 0) >= chars,
  );
  if (line?.sceneId == null || line.limit === null) {
    throw new Error(`the demo kit has no scene line with a limit of ${String(chars)}`);
  }
  return { sceneId: line.sceneId, limit: line.limit };
}

describe('pnpm cli edit (T44)', () => {
  it('kit writes kit-args.json; a resumed run keeps it', async () => {
    const saved = JSON.parse(await readFile(join(kitDir, KIT_ARGS_FILE), 'utf8')) as {
      argv: string[];
      cwd: string;
    };
    expect(saved.cwd).toBe(ROOT);
    expect(saved.argv).toEqual([...DEMO, '--yes', '--json', '--out', kitDir]);
    const dir = await kitCopy();
    const before = await readFile(join(dir, KIT_ARGS_FILE), 'utf8');
    // A resumed run (another plan, one step) keeps the arguments the kit was made with.
    const resumed = await cli([
      'kit',
      ...DEMO,
      '--yes',
      '--json',
      '--out',
      dir,
      '--plan',
      'free',
      '--from',
      'copy',
    ]);
    expect(resumed.code).toBe(0);
    expect(await readFile(join(dir, KIT_ARGS_FILE), 'utf8')).toBe(before);
  });

  it('no edit flag: the lines with their limits and the hooks, nothing saved', async () => {
    const dir = await kitCopy();
    const listed = result(await cli(['edit', '--kit', dir, '--json']));
    expect(listed).toMatchObject({ status: 'done', exitCode: 0, changed: false, briefVersion: 1 });
    expect(listed.lines.map((line) => line.field).slice(0, 2)).toEqual(['claim', 'cta']);
    expect(listed.lines.filter((line) => line.field === 'caption').length).toBeGreaterThan(2);
    expect(listed.lines.every((line) => line.locale === 'en')).toBe(true);
    expect(listed.hooks.map((hook) => hook.platform)).toEqual(['x', 'linkedin']);
    expect(listed.hooks.every((hook) => hook.options.length === 3 && hook.chosen === 1)).toBe(true);
    expect(listed.files).toEqual([]);
    expect(listed.cost).toMatchObject({ llmCalls: 0, usd: 0 });
    // Without --json: the same lines for a person, on stdout.
    const plain = await cli(['edit', '--kit', dir]);
    expect(plain.code).toBe(0);
    const text = plain.stdout.join('');
    expect(text).toContain(`text version 1`);
    expect(text).toContain(`claim (≤ 10 words)`);
    const caption = listed.lines.find((line) => line.field === 'caption');
    expect(text).toContain(
      `caption ${caption?.sceneId ?? ''} (≤ ${String(caption?.limit)}): ${JSON.stringify(caption?.text)}`,
    );
    expect(text).toContain('Hooks (--hook <platform>=<n>');
    expect(text).toContain('  x 1*: ');
  });

  it('caption, claim and CTA edits: a new version each, the videos, carousel and GIF render again, no post and no call', async () => {
    const dir = await kitCopy();
    const listed = result(await cli(['edit', '--kit', dir, '--json']));
    const { sceneId } = captionLine(listed, 8);
    const posts = await readFile(join(dir, 'copy-x-en.txt'), 'utf8');
    // The kit made with --stills: a text edit cuts its key stills again.
    const argsPath = join(dir, KIT_ARGS_FILE);
    const args = JSON.parse(await readFile(argsPath, 'utf8')) as { argv: string[] };
    await writeFile(argsPath, JSON.stringify({ ...args, argv: [...args.argv, '--stills'] }));

    const caption = await cli(['edit', '--kit', dir, '--caption', `${sceneId}=Pick CSV`, '--json']);
    const edited = result(caption);
    expect(edited).toMatchObject({ status: 'done', changed: true, briefVersion: 2 });
    expect(edited.editDistance).toBeGreaterThan(0);
    expect(edited.lines.find((line) => line.sceneId === sceneId)?.text).toBe('Pick CSV');
    expect(edited.cost).toMatchObject({ llmCalls: 0, usd: 0 });
    const kinds = new Set(edited.files.map((file) => file.kind));
    expect(
      [...kinds].filter((kind) => ['video', 'carousel_pdf', 'gif'].includes(kind)).sort(),
    ).toEqual(['carousel_pdf', 'gif', 'video']);
    expect(kinds.has('social')).toBe(false);
    expect(caption.renders).toContain('video:en');
    expect(caption.renders).toContain('carousel');
    expect(await readFile(join(dir, 'copy-x-en.txt'), 'utf8')).toBe(posts);
    expect(edited.stills.map((still) => still.sceneId)).toContain(sceneId);
    expect(edited.contactSheet).toBe(join(dir, 'stills', 'contact-sheet.png'));

    const claim = result(
      await cli(['edit', '--kit', dir, '--claim', 'Export any report as CSV', '--json']),
    );
    expect(claim).toMatchObject({ status: 'done', changed: true, briefVersion: 3 });
    expect(claim.lines[0]?.text).toBe('Export any report as CSV');
    const cta = result(await cli(['edit', '--kit', dir, '--cta', 'Open a report', '--json']));
    expect(cta).toMatchObject({ status: 'done', changed: true, briefVersion: 4 });

    const text = await step(dir);
    expect(text.versions.map((version) => [version.version, version.source])).toEqual([
      [1, 'generated'],
      [2, 'results'],
      [3, 'results'],
      [4, 'results'],
    ]);
    expect(briefOf(text)).toMatchObject({
      claim: 'Export any report as CSV',
      cta: { label: 'Open a report' },
    });
    expect(text.sceneText?.scenes.find((scene) => scene.id === sceneId)?.captions.en).toBe(
      'Pick CSV',
    );
    // The same edit again changes nothing and reuses every file.
    const again = await cli(['edit', '--kit', dir, '--cta', 'Open a report', '--json']);
    expect(result(again)).toMatchObject({ status: 'done', changed: false, briefVersion: 4 });
    expect(again.renders).toEqual([]);
  });

  it('a line over its limit is refused with the limit; nothing is saved', async () => {
    const dir = await kitCopy();
    const { sceneId, limit } = captionLine(result(await cli(['edit', '--kit', dir, '--json'])), 1);
    const long = 'Exports every single report straight to a spreadsheet file';
    const refused = result(
      await cli(['edit', '--kit', dir, '--caption', `${sceneId}=${long}`, '--json']),
    );
    expect(refused).toMatchObject({ status: 'rejected', exitCode: 2, kitDir: dir });
    expect(refused.rejected).toEqual([
      { field: `scenes.${sceneId}.captions`, locale: 'en', reason: 'over_limit', limit },
    ]);
    expect(refused.message).toContain(`its scene's limit is ${String(limit)}`);
    const claim = result(
      await cli([
        'edit',
        '--kit',
        dir,
        '--claim',
        'Export any report you have to a CSV file in one single click',
        '--json',
      ]),
    );
    expect(claim).toMatchObject({ status: 'rejected', exitCode: 2 });
    expect(claim.message).toContain('a claim has at most 10 words');
    expect((await step(dir)).version).toBe(1);
  });

  it('a number the user types is backed; a comparison or a competitor name is refused (exit 3)', async () => {
    const dir = await kitCopy();
    const { sceneId } = captionLine(result(await cli(['edit', '--kit', dir, '--json'])), 12);
    const typed = result(
      await cli(['edit', '--kit', dir, '--caption', `${sceneId}=250,000 rows`, '--json']),
    );
    expect(typed).toMatchObject({ status: 'done', changed: true });
    expect(typed.flags.filter((flag) => flag.red)).toEqual([]);
    expect(briefOf(await step(dir)).userProvidedFacts).toContain('250,000');

    const faster = result(
      await cli(['edit', '--kit', dir, '--caption', `${sceneId}=Faster CSV`, '--json']),
    );
    expect(faster).toMatchObject({ status: 'red_flags', exitCode: 3 });
    expect(faster.flags).toEqual([
      expect.objectContaining({ text: 'Faster', reason: 'comparative', red: true }),
    ]);
    // A competitor the kit was given (its arguments say so) is never named.
    const argsPath = join(dir, KIT_ARGS_FILE);
    const args = JSON.parse(await readFile(argsPath, 'utf8')) as { argv: string[] };
    args.argv.push('--competitor', 'https://rivalsheets.test');
    await writeFile(argsPath, JSON.stringify(args));
    const rival = result(
      await cli(['edit', '--kit', dir, '--caption', `${sceneId}=Unlike Rivalsheets`, '--json']),
    );
    expect(rival).toMatchObject({ status: 'red_flags', exitCode: 3 });
    expect(rival.flags.map((flag) => [flag.reason, flag.red])).toEqual([['competitor_name', true]]);
    expect((await step(dir)).version).toBe(2);
  });

  it('a hook switch writes that one post again; under --brain agent through a copy request', async () => {
    const dir = await kitCopy();
    const listed = result(await cli(['edit', '--kit', dir, '--json']));
    const x = listed.hooks.find((hook) => hook.platform === 'x');
    const option = x?.options.find((candidate) => candidate.n !== x.chosen && !candidate.red);
    if (option === undefined) {
      throw new Error('the demo kit has no second safe X hook');
    }
    const linkedin = await readFile(join(dir, 'copy-linkedin-en.txt'), 'utf8');
    const argv = [
      'edit',
      '--kit',
      dir,
      '--hook',
      `x=${String(option.n)}`,
      '--brain',
      'agent',
      '--json',
    ];
    const waiting = result(await cli(argv, { env: {} }));
    expect(waiting).toMatchObject({ status: 'answer_needed', exitCode: 5 });
    expect(waiting.pending.map((entry) => entry.task)).toEqual(['copy']);
    expect(waiting.continue?.argv).toEqual(['pnpm', '-s', 'cli', ...argv]);
    const request = JSON.parse(
      await readFile(waiting.pending[0]?.path ?? '', 'utf8'),
    ) as HandoffRequest;
    expect(request.user.map((part) => ('text' in part ? part.text : '')).join('\n')).toContain(
      option.text,
    );
    await writeFile(
      join(dirname(waiting.pending[0]?.path ?? ''), request.answerFile),
      JSON.stringify({
        fingerprint: request.fingerprint,
        answer: {
          social: [{ platform: 'x', text: `${option.text}\n\nhttps://acme-demo.test/reports` }],
          changelog: null,
          newsletter: null,
        },
      }),
    );
    const done = result(await cli(argv, { env: {} }));
    expect(done).toMatchObject({ status: 'done', exitCode: 0, briefVersion: 2 });
    expect(done.files.map((file) => [file.kind, file.platform])).toEqual([['social', 'x']]);
    expect(done.cost).toMatchObject({ brain: 'agent', llmCalls: 1 });
    expect(done.hooks.find((hook) => hook.platform === 'x')?.chosen).toBe(option.n);
    expect(await readFile(join(dir, 'copy-x-en.txt'), 'utf8')).toMatch(
      new RegExp(`^${option.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
    );
    expect(await readFile(join(dir, 'copy-linkedin-en.txt'), 'utf8')).toBe(linkedin);
    expect((await step(dir)).versions.at(-1)?.source).toBe('hook');

    const red = await cli(['edit', '--kit', dir, '--hook', 'threads=1', '--json']);
    expect(result(red)).toMatchObject({ status: 'rejected', exitCode: 2 });
  });

  it('a two-locale kit under --brain agent: the translation is a handoff request, nothing saved until it is answered', async () => {
    const dir = await kitCopy();
    // The demo kit, given a zh-TW locale: its arguments and each scene line.
    const argsPath = join(dir, KIT_ARGS_FILE);
    const args = JSON.parse(await readFile(argsPath, 'utf8')) as { argv: string[] };
    args.argv[args.argv.indexOf('--locales') + 1] = 'en,zh-TW';
    await writeFile(argsPath, JSON.stringify(args));
    const briefPath = join(dir, 'steps', 'brief.json');
    const envelope = JSON.parse(await readFile(briefPath, 'utf8')) as {
      data: { sceneText: { locales: string[]; scenes: Record<string, unknown>[] } };
    };
    const text = envelope.data.sceneText;
    text.locales = ['en', 'zh-TW'];
    for (const scene of text.scenes) {
      for (const field of ['captions', 'subtitle', 'eyebrow']) {
        const lines = scene[field] as Record<string, string> | undefined;
        if (lines?.en !== undefined) {
          lines['zh-TW'] = '報表匯出';
        }
      }
      const limits = scene.limits as Record<string, Record<string, number>>;
      for (const byLocale of Object.values(limits)) {
        if (byLocale.en !== undefined) {
          byLocale['zh-TW'] = 9;
        }
      }
    }
    await writeFile(briefPath, JSON.stringify(envelope));

    const listed = result(await cli(['edit', '--kit', dir, '--json']));
    const { sceneId } = captionLine(listed, 8);
    const argv = [
      'edit',
      '--kit',
      dir,
      '--caption',
      `${sceneId}=Pick CSV`,
      '--brain',
      'agent',
      '--json',
    ];
    const waiting = result(await cli(argv, { env: {} }));
    expect(waiting).toMatchObject({ status: 'answer_needed', exitCode: 5 });
    expect(waiting.pending.map((entry) => entry.task)).toEqual(['translate']);
    expect((await step(dir)).version).toBe(1);
    const request = JSON.parse(
      await readFile(waiting.pending[0]?.path ?? '', 'utf8'),
    ) as HandoffRequest;
    expect(request.schemaName).toBe('translated_texts');
    await writeFile(
      join(dirname(waiting.pending[0]?.path ?? ''), request.answerFile),
      JSON.stringify({
        fingerprint: request.fingerprint,
        answer: {
          items: [{ key: `scenes.${sceneId}.captions`, locale: 'zh-TW', text: '選擇 CSV' }],
        },
      }),
    );
    const run = await cli(argv, { env: {} });
    const done = result(run);
    expect(done).toMatchObject({ status: 'done', changed: true, briefVersion: 2 });
    expect(done.cost).toMatchObject({ brain: 'agent', llmCalls: 1 });
    const scene = (await step(dir)).sceneText?.scenes.find((candidate) => candidate.id === sceneId);
    expect(scene?.captions).toEqual({ en: 'Pick CSV', 'zh-TW': '選擇 CSV' });
    expect(run.renders).toEqual(expect.arrayContaining(['video:en', 'video:zh-TW']));
  });

  it('bad input: no kit-args.json, or no --kit, is one JSON document with the fix', async () => {
    const empty = await tempDir();
    const missing = result(await cli(['edit', '--kit', empty, '--json']));
    expect(missing).toMatchObject({ status: 'bad_input', exitCode: 2, kitDir: empty });
    expect(missing.message).toContain('--from copy');
    const bare = result(await cli(['edit', '--json']));
    expect(bare).toMatchObject({ status: 'bad_input', exitCode: 2, kitDir: null });
  });

  it('`schema edit` is the JSON Schema of this result; `schema answer.translated_texts` the translation answer', async () => {
    const run = await cli(['schema', 'edit']);
    expect(JSON.parse(run.stdout.join(''))).toEqual(
      z.toJSONSchema(EditResultSchema, { io: 'output', unrepresentable: 'any' }),
    );
    const answer = await cli(['schema', 'answer.translated_texts']);
    expect(answer.code).toBe(0);
    expect(JSON.parse(answer.stdout.join(''))).toMatchObject({ type: 'object' });
  });
});
