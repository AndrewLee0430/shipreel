import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// `pnpm cli skill install` (T43, PRD §10 代理技能, D48): copies `skills/shipreel/` into a coding agent's skills folder
// and writes this clone's absolute path into the copy, so the commands in it run from any project
// (`pnpm -s -C "<clone>" cli …`). Each agent's folders come from its official docs, checked 2026-12-02; an agent
// whose folder could not be confirmed there is not offered (Cursor: its docs URLs redirect to another product's).

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

export const SKILL_NAME = 'shipreel';
/** The skill text's stand-in for the clone folder; the installed copy has the real path instead. */
export const CLONE_PLACEHOLDER = '<shipreel-clone>';

export const SKILL_AGENTS = ['claude', 'codex'] as const;
export type SkillAgent = (typeof SKILL_AGENTS)[number];

export interface SkillAgentFolders {
  readonly label: string;
  /** Skills folder relative to a project folder. */
  readonly project: string;
  /** Skills folder relative to the home folder. */
  readonly user: string;
  /** Where the folders are documented. */
  readonly docs: string;
}

export const SKILL_FOLDERS: Readonly<Record<SkillAgent, SkillAgentFolders>> = {
  // "Personal ~/.claude/skills/<skill-name>/SKILL.md", "Project .claude/skills/<skill-name>/SKILL.md".
  claude: {
    label: 'Claude Code',
    project: '.claude/skills',
    user: '.claude/skills',
    docs: 'https://code.claude.com/docs/en/skills',
  },
  // "Codex scans .agents/skills in every directory from your current working directory up to the repository root";
  // user skills in $HOME/.agents/skills.
  codex: {
    label: 'Codex',
    project: '.agents/skills',
    user: '.agents/skills',
    docs: 'https://learn.chatgpt.com/docs/build-skills',
  },
};

export type SkillTarget =
  { readonly kind: 'project'; readonly dir: string } | { readonly kind: 'user' };

export interface SkillInstallOptions {
  readonly agents: readonly SkillAgent[];
  readonly target: SkillTarget;
  /** Replace a folder that holds something else (another skill, or an older copy of this one). */
  readonly force: boolean;
}

export interface SkillInstallDeps {
  /** The skill as committed: `skills/shipreel/` of this clone. */
  readonly sourceDir: string;
  /** This clone's root, written into the installed copy. */
  readonly cloneDir: string;
  readonly home: string;
}

export const DEFAULT_SKILL_SOURCE = join(ROOT, 'skills', SKILL_NAME);
export const CLONE_ROOT = ROOT;

/** One install folder and what happened to it. */
export interface SkillInstallEntry {
  readonly agent: SkillAgent;
  readonly dir: string;
  /** written: new or replaced (--force); unchanged: it already held exactly this copy. */
  readonly outcome: 'written' | 'unchanged';
  /** Absolute paths of the files in the folder. */
  readonly files: readonly string[];
}

/** A folder that holds something else; nothing was written anywhere. */
export class SkillConflictError extends Error {
  override readonly name = 'SkillConflictError';
  constructor(readonly dirs: readonly string[]) {
    super(
      [
        `Not installed: ${dirs.length === 1 ? 'this folder holds' : 'these folders hold'} a different skill (or an older copy of this one), and nothing was written:`,
        ...dirs.map((dir) => `  ${dir}`),
        'Look at it first; re-run with --force to replace it.',
      ].join('\n'),
    );
  }
}

/** The clone path as the skill text shows it: forward slashes (bash, PowerShell and cmd all take them), no trailing one. */
export function clonePathForSkill(cloneDir: string): string {
  return resolve(cloneDir).split(sep).join('/').replace(/\/+$/, '');
}

async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (current: string): Promise<void> => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(path);
      } else if (entry.isFile()) {
        out.push(relative(dir, path));
      }
    }
  };
  await walk(dir);
  return out.sort();
}

/** The installed copy's files (relative path → content), the clone path written in. */
export async function renderSkill(
  sourceDir: string,
  cloneDir: string,
): Promise<Map<string, Buffer>> {
  const files = await listFiles(sourceDir);
  if (!files.includes('SKILL.md')) {
    throw new Error(`${sourceDir} has no SKILL.md`);
  }
  const clone = clonePathForSkill(cloneDir);
  const rendered = new Map<string, Buffer>();
  for (const file of files) {
    const content = await readFile(join(sourceDir, file));
    rendered.set(
      file,
      file.endsWith('.md')
        ? Buffer.from(content.toString('utf8').replaceAll(CLONE_PLACEHOLDER, clone), 'utf8')
        : content,
    );
  }
  return rendered;
}

export function skillFolder(agent: SkillAgent, target: SkillTarget, home: string): string {
  const folders = SKILL_FOLDERS[agent];
  return target.kind === 'project'
    ? join(resolve(target.dir), folders.project, SKILL_NAME)
    : join(home, folders.user, SKILL_NAME);
}

/** absent: no folder yet; same: exactly the rendered copy; different: anything else there. */
async function folderState(
  dir: string,
  rendered: ReadonlyMap<string, Buffer>,
): Promise<'absent' | 'same' | 'different'> {
  let present: string[];
  try {
    present = await listFiles(dir);
  } catch {
    return 'absent';
  }
  if (present.length !== rendered.size) {
    return 'different';
  }
  for (const file of present) {
    const expected = rendered.get(file);
    if (!expected?.equals(await readFile(join(dir, file)))) {
      return 'different';
    }
  }
  return 'same';
}

/**
 * Installs the skill for each agent. Every folder is checked before any is written: one that holds something else
 * stops the whole install (SkillConflictError) unless `force`, which replaces it.
 */
export async function installSkill(
  options: SkillInstallOptions,
  deps: SkillInstallDeps,
): Promise<SkillInstallEntry[]> {
  const rendered = await renderSkill(deps.sourceDir, deps.cloneDir);
  const plan = await Promise.all(
    options.agents.map(async (agent) => {
      const dir = skillFolder(agent, options.target, deps.home);
      return { agent, dir, state: await folderState(dir, rendered) };
    }),
  );
  const conflicts = plan.filter((entry) => entry.state === 'different').map((entry) => entry.dir);
  if (conflicts.length > 0 && !options.force) {
    throw new SkillConflictError(conflicts);
  }
  const entries: SkillInstallEntry[] = [];
  for (const { agent, dir, state } of plan) {
    const files = [...rendered.keys()].map((file) => join(dir, file));
    if (state === 'same') {
      entries.push({ agent, dir, outcome: 'unchanged', files });
      continue;
    }
    if (state === 'different') {
      await rm(dir, { recursive: true, force: true });
    }
    for (const [file, content] of rendered) {
      const path = join(dir, file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content);
    }
    entries.push({ agent, dir, outcome: 'written', files });
  }
  return entries;
}

/** What the command prints. */
export function skillInstallLines(
  entries: readonly SkillInstallEntry[],
  cloneDir: string,
): string[] {
  return [
    ...entries.flatMap((entry) => [
      `${SKILL_FOLDERS[entry.agent].label}: ${entry.outcome === 'written' ? 'wrote' : 'already up to date,'} ${entry.dir}`,
      ...entry.files.map((file) => `  ${file}`),
    ]),
    `Its commands run ShipReel from ${clonePathForSkill(cloneDir)} (pnpm -s -C "${clonePathForSkill(cloneDir)}" cli …).`,
    'Start a new agent session to load it. Re-run this command after pulling a newer ShipReel (--force replaces an older copy).',
  ];
}
