import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { CliIo } from './cli.js';
import { main } from './cli.js';
import {
  CLONE_PLACEHOLDER,
  clonePathForSkill,
  DEFAULT_SKILL_SOURCE,
  renderSkill,
  SKILL_FOLDERS,
} from './skill.js';

// T43: `pnpm cli skill install` through `main`, into temp project and home folders. The real skill folder
// (skills/shipreel) is installed too, so a placeholder the rewrite misses fails here.

let temp: string;
let source: string;
const CLONE = join('C:', 'Tools', 'Ship Reel');

beforeAll(async () => {
  temp = await mkdtemp(join(tmpdir(), 'shipreel-skill-'));
  source = join(temp, 'source');
  await mkdir(join(source, 'reference'), { recursive: true });
  await writeFile(
    join(source, 'SKILL.md'),
    `---\nname: shipreel\ndescription: test\n---\nRun pnpm -s -C "${CLONE_PLACEHOLDER}" cli doctor; see reference/loop.md.\n`,
  );
  await writeFile(join(source, 'reference', 'loop.md'), `Continue from ${CLONE_PLACEHOLDER}.\n`);
});

afterAll(async () => {
  await rm(temp, { recursive: true, force: true });
});

async function cli(
  argv: readonly string[],
  seams: { home: string; sourceDir?: string },
): Promise<{ code: number; out: string }> {
  let out = '';
  const io: CliIo = {
    stdout: (text) => {
      out += text;
    },
    stderr: (text) => {
      out += text;
    },
    cwd: temp,
    skill: { sourceDir: seams.sourceDir ?? source, cloneDir: CLONE, home: seams.home },
  };
  const code = await main(['skill', ...argv], io);
  return { code, out };
}

const folder = async (name: string): Promise<string> => {
  const dir = join(temp, name);
  await mkdir(dir, { recursive: true });
  return dir;
};

describe('pnpm cli skill install (T43)', () => {
  it('each agent into a project folder: its documented skills folder, the clone path written in', async () => {
    const project = await folder('project-a');
    const home = await folder('home-a');
    const run = await cli(['install', '--claude', '--codex', '--project', project], { home });
    expect(run.code).toBe(0);
    const clone = clonePathForSkill(CLONE);
    expect(clone).not.toContain('\\');
    for (const [agent, sub] of [
      ['claude', join('.claude', 'skills', 'shipreel')],
      ['codex', join('.agents', 'skills', 'shipreel')],
    ] as const) {
      expect(SKILL_FOLDERS[agent].project).toBe(sub.split(/[\\/]/).slice(0, 2).join('/'));
      const skill = await readFile(join(project, sub, 'SKILL.md'), 'utf8');
      expect(skill).toContain(`pnpm -s -C "${clone}" cli doctor`);
      expect(skill).not.toContain(CLONE_PLACEHOLDER);
      expect(await readFile(join(project, sub, 'reference', 'loop.md'), 'utf8')).toBe(
        `Continue from ${clone}.\n`,
      );
      expect(run.out).toContain(join(project, sub, 'SKILL.md'));
    }
    expect(run.out).toContain('Claude Code: wrote');
    expect(run.out).toContain('Codex: wrote');
    // The home folder is left alone.
    expect(await readdir(home)).toEqual([]);
  });

  it('--user: the home folder; --all covers every confirmed agent', async () => {
    const home = await folder('home-b');
    const run = await cli(['install', '--all', '--user'], { home });
    expect(run.code).toBe(0);
    expect(
      await readFile(join(home, '.claude', 'skills', 'shipreel', 'SKILL.md'), 'utf8'),
    ).toContain(clonePathForSkill(CLONE));
    expect(
      await readFile(join(home, '.agents', 'skills', 'shipreel', 'SKILL.md'), 'utf8'),
    ).toContain(clonePathForSkill(CLONE));
    // The same copy again: nothing to do, still exit 0.
    const again = await cli(['install', '--all', '--user'], { home });
    expect(again.code).toBe(0);
    expect(again.out).toContain('Claude Code: already up to date');
  });

  it('refuses to overwrite a different skill without --force, and writes nothing anywhere', async () => {
    const project = await folder('project-c');
    const home = await folder('home-c');
    const theirs = join(project, '.claude', 'skills', 'shipreel');
    await mkdir(theirs, { recursive: true });
    await writeFile(join(theirs, 'SKILL.md'), 'someone else’s skill\n');
    const run = await cli(['install', '--all', '--project', project], { home });
    expect(run.code).toBe(1);
    expect(run.out).toContain(theirs);
    expect(run.out).toContain('--force');
    expect(await readFile(join(theirs, 'SKILL.md'), 'utf8')).toBe('someone else’s skill\n');
    // The codex folder was free, but the install is all or nothing.
    await expect(readdir(join(project, '.agents'))).rejects.toThrow();

    // An extra file in an otherwise identical copy counts as different too.
    await cli(['install', '--codex', '--project', project], { home });
    await writeFile(join(project, '.agents', 'skills', 'shipreel', 'notes.md'), 'mine\n');
    expect((await cli(['install', '--codex', '--project', project], { home })).code).toBe(1);

    const forced = await cli(['install', '--all', '--project', project, '--force'], { home });
    expect(forced.code).toBe(0);
    expect(await readFile(join(theirs, 'SKILL.md'), 'utf8')).toContain('name: shipreel');
    expect((await readdir(join(project, '.agents', 'skills', 'shipreel'))).sort()).toEqual([
      'SKILL.md',
      'reference',
    ]);
  });

  it('bad arguments: exit 2 with the reason', async () => {
    const home = await folder('home-d');
    const cases: [string[], string][] = [
      [['install', '--user'], 'Name the agent'],
      [['install', '--claude'], 'Choose where'],
      [['install', '--claude', '--user', '--project', temp], 'Choose where'],
      [['install', '--cursor', '--user'], 'could not be confirmed'],
      [['remove', '--claude', '--user'], 'Unknown skill action'],
      [[], 'Unexpected argument'],
    ];
    for (const [argv, message] of cases) {
      const run = await cli(argv, { home });
      expect(run.code, argv.join(' ')).toBe(2);
      expect(run.out, argv.join(' ')).toContain(message);
    }
  });

  it('the real skill: SKILL.md with name and description, every placeholder rewritten', async () => {
    const rendered = await renderSkill(DEFAULT_SKILL_SOURCE, CLONE);
    const skill = rendered.get('SKILL.md')?.toString('utf8') ?? '';
    const front = /^---\n([\s\S]*?)\n---\n/.exec(skill.replace(/\r\n/g, '\n'))?.[1] ?? '';
    expect(front).toMatch(/^name: shipreel$/m);
    const description = /^description: (.+)$/m.exec(front)?.[1] ?? '';
    // The strictest documented limits (Claude platform docs): ≤ 1,024 characters, no XML tags.
    expect(description.length).toBeGreaterThan(50);
    expect(description.length).toBeLessThanOrEqual(1024);
    expect(description).not.toMatch(/[<>]/);
    expect(skill).toContain(`pnpm -s -C "${clonePathForSkill(CLONE)}" cli`);
    for (const [file, content] of rendered) {
      if (file.endsWith('.md')) {
        expect(content.toString('utf8'), file).not.toContain(CLONE_PLACEHOLDER);
      }
    }
  });
});
