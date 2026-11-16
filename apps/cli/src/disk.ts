import { readdir, readFile, rm, stat } from 'node:fs/promises';
import { homedir, platform, tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { BUNDLE_CACHE_DIR, isRemotionTemp } from '@shipreel/compositions';

// `pnpm disk` (P0-4): where the founder laptop's disk goes (render temp, caches, kits, eval runs, browsers), and
// `--prune` for what is safe to delete. Prune never touches kit outputs, eval reports, results, judge data or
// labels: only stale temp folders, caches, old render copies and the MP4s of older eval runs.

export interface DiskPaths {
  readonly repo: string;
  readonly temp: string;
  readonly home: string;
  readonly bundleCache: string;
  readonly platform: NodeJS.Platform;
}

export function defaultDiskPaths(): DiskPaths {
  return {
    repo: fileURLToPath(new URL('../../../', import.meta.url)),
    temp: tmpdir(),
    home: homedir(),
    bundleCache: BUNDLE_CACHE_DIR,
    platform: platform(),
  };
}

export interface DiskRow {
  readonly area: string;
  readonly path: string;
  /** Folders or files counted; undefined when the area is one folder. */
  readonly items?: number;
  readonly bytes: number;
  readonly note?: string;
}

export interface PruneItem {
  readonly path: string;
  readonly bytes: number;
  readonly reason: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Temp folders this old belong to finished or killed processes. */
export const STALE_TEMP_MS = DAY_MS;
/** Render copies are remade from the recording on the next render; older kits rarely re-render. */
export const RENDER_COPY_MAX_AGE_MS = 14 * DAY_MS;
/** Eval runs whose MP4s stay (newest first by manifest createdAt); imported runs always keep theirs. */
export const KEEP_EVAL_RUN_VIDEOS = 2;

const isShipreelTemp = (name: string): boolean => name.startsWith('shipreel-');

interface Usage {
  bytes: number;
  files: number;
  newestMs: number;
}

/** Bytes, files and newest file time under `path`; symlinks and junctions are not followed. */
async function usage(path: string): Promise<Usage> {
  const info = await stat(path).catch(() => undefined);
  if (info === undefined) {
    return { bytes: 0, files: 0, newestMs: 0 };
  }
  if (!info.isDirectory()) {
    return { bytes: info.size, files: 1, newestMs: info.mtimeMs };
  }
  const total: Usage = { bytes: 0, files: 0, newestMs: 0 };
  const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      continue;
    }
    const child = await usage(join(path, entry.name));
    total.bytes += child.bytes;
    total.files += child.files;
    total.newestMs = Math.max(total.newestMs, child.newestMs);
  }
  return total;
}

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

async function subdirs(path: string): Promise<string[]> {
  const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isDirectory()).map((entry) => join(path, entry.name));
}

/** Folders named `name` under `root` (not inside one another), at most `depth` levels down. */
async function findDirs(root: string, name: string, depth: number): Promise<string[]> {
  const found: string[] = [];
  for (const dir of await subdirs(root)) {
    if (basename(dir) === name) {
      found.push(dir);
    } else if (depth > 1) {
      found.push(...(await findDirs(dir, name, depth - 1)));
    }
  }
  return found;
}

/** Files under `root` whose name ends with `suffix`. */
async function findFiles(root: string, suffix: string): Promise<string[]> {
  const found: string[] = [];
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await findFiles(path, suffix)));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(suffix)) {
      found.push(path);
    }
  }
  return found;
}

/** Package folders of the workspace: the root, apps/* and packages/*. */
async function packageDirs(repo: string): Promise<string[]> {
  return [repo, ...(await subdirs(join(repo, 'apps'))), ...(await subdirs(join(repo, 'packages')))];
}

async function tempFolders(
  temp: string,
  matches: (name: string) => boolean,
): Promise<{ path: string; usage: Usage; ageMs: number }[]> {
  const now = Date.now();
  const folders = (await subdirs(temp)).filter((dir) => matches(basename(dir)));
  const result = [];
  for (const path of folders) {
    const info = await stat(path).catch(() => undefined);
    if (info !== undefined) {
      result.push({ path, usage: await usage(path), ageMs: now - info.mtimeMs });
    }
  }
  return result;
}

const webpackCaches = async (repo: string): Promise<string[]> => {
  const caches: string[] = [];
  for (const dir of await packageDirs(repo)) {
    const cache = join(dir, 'node_modules', '.cache', 'webpack');
    if (await exists(cache)) {
      caches.push(cache);
    }
  }
  return caches;
};

/** Eval runs made by the runner, newest first (manifest createdAt, else the folder time). Imported runs (a benchmark
 * video, `pnpm eval import`) are left out: their MP4s cannot be made again. */
async function evalRuns(repo: string): Promise<{ path: string; createdMs: number }[]> {
  const runs = [];
  for (const path of await subdirs(join(repo, 'evals', 'runs'))) {
    const manifest = await readFile(join(path, 'manifest.json'), 'utf8')
      .then((text) => JSON.parse(text) as { createdAt?: unknown; imported?: unknown })
      .catch(() => undefined);
    if (manifest?.imported === true) {
      continue;
    }
    const created =
      typeof manifest?.createdAt === 'string' ? Date.parse(manifest.createdAt) : Number.NaN;
    const createdMs = Number.isNaN(created)
      ? ((await stat(path).catch(() => undefined))?.mtimeMs ?? 0)
      : created;
    runs.push({ path, createdMs });
  }
  return runs.sort((a, b) => b.createdMs - a.createdMs);
}

const sum = (values: readonly Usage[]): Usage =>
  values.reduce(
    (total, value) => ({
      bytes: total.bytes + value.bytes,
      files: total.files + value.files,
      newestMs: Math.max(total.newestMs, value.newestMs),
    }),
    { bytes: 0, files: 0, newestMs: 0 },
  );

/** Machine folders outside the repo: Playwright browsers and Docker Desktop's disk image. */
function machinePaths(paths: DiskPaths): { playwright: string; docker?: string } {
  switch (paths.platform) {
    case 'win32':
      return {
        playwright: join(paths.home, 'AppData', 'Local', 'ms-playwright'),
        docker: join(paths.home, 'AppData', 'Local', 'Docker', 'wsl'),
      };
    case 'darwin':
      return {
        playwright: join(paths.home, 'Library', 'Caches', 'ms-playwright'),
        docker: join(paths.home, 'Library', 'Containers', 'com.docker.docker', 'Data', 'vms'),
      };
    default:
      return { playwright: join(paths.home, '.cache', 'ms-playwright') };
  }
}

export async function auditDisk(paths: DiskPaths): Promise<DiskRow[]> {
  const rows: DiskRow[] = [];
  const add = (
    area: string,
    path: string,
    measured: Usage,
    extra: { items?: number; note?: string } = {},
  ): void => {
    rows.push({ area, path, bytes: measured.bytes, ...extra });
  };
  const { repo, temp } = paths;

  const bundles = await tempFolders(temp, (name) => name.startsWith('remotion-webpack-bundle-'));
  add(
    'Remotion temp bundles (OS temp)',
    join(temp, 'remotion-webpack-bundle-*'),
    sum(bundles.map((b) => b.usage)),
    {
      items: bundles.length,
      note: `${String(bundles.filter((b) => b.ageMs > STALE_TEMP_MS).length)} older than 1 day`,
    },
  );
  const renderTemp = await tempFolders(
    temp,
    (name) => name.startsWith('remotion-') && !name.startsWith('remotion-webpack-bundle-'),
  );
  add(
    'Other Remotion temp (OS temp)',
    join(temp, 'remotion-*'),
    sum(renderTemp.map((t) => t.usage)),
    {
      items: renderTemp.length,
      note: 'render assets left by killed renders',
    },
  );
  const testTemp = await tempFolders(temp, isShipreelTemp);
  add(
    'ShipReel test/run temp (OS temp)',
    join(temp, 'shipreel-*'),
    sum(testTemp.map((t) => t.usage)),
    {
      items: testTemp.length,
    },
  );

  const cached = await subdirs(paths.bundleCache);
  add('Bundle cache (reused)', paths.bundleCache, await usage(paths.bundleCache), {
    items: cached.length,
  });
  const caches = await webpackCaches(repo);
  add(
    'Webpack cache',
    caches.length === 1 && caches[0] !== undefined
      ? caches[0]
      : join('*', 'node_modules', '.cache', 'webpack'),
    sum(await Promise.all(caches.map(usage))),
    { items: caches.length },
  );

  const kits = join(repo, 'demo', 'kits');
  const kitsTotal = await usage(kits);
  const copies = await findDirs(kits, 'render-copies', 4);
  const copiesUsage = sum(await Promise.all(copies.map(usage)));
  add(
    'Demo kits (outputs, steps, inputs)',
    kits,
    {
      ...kitsTotal,
      bytes: kitsTotal.bytes - copiesUsage.bytes,
    },
    { items: (await subdirs(kits)).length, note: 'never pruned' },
  );
  add('Demo kits render copies', join(kits, '*', '**', 'render-copies'), copiesUsage, {
    items: copies.length,
  });

  const runsDir = join(repo, 'evals', 'runs');
  const runsTotal = await usage(runsDir);
  const videos = await findFiles(runsDir, '.mp4');
  const videoUsage = sum(await Promise.all(videos.map(usage)));
  add('Eval runs: MP4s', join(runsDir, '**', '*.mp4'), videoUsage, { items: videos.length });
  add(
    'Eval runs: reports, results, stills, steps',
    runsDir,
    {
      ...runsTotal,
      bytes: runsTotal.bytes - videoUsage.bytes,
    },
    { items: (await subdirs(runsDir)).length, note: 'never pruned' },
  );

  const diffs = join(repo, 'packages', 'compositions', 'render-diffs');
  add('Golden render diffs', diffs, await usage(diffs));

  const chrome: string[] = [];
  for (const dir of await packageDirs(repo)) {
    const shell = join(dir, 'node_modules', '.remotion');
    if (await exists(shell)) {
      chrome.push(shell);
    }
  }
  add(
    'Remotion Chrome Headless Shell',
    chrome.length === 1 && chrome[0] !== undefined
      ? chrome[0]
      : join('*', 'node_modules', '.remotion'),
    sum(await Promise.all(chrome.map(usage))),
    { items: chrome.length, note: 'needed for renders' },
  );
  const machine = machinePaths(paths);
  add('Playwright browsers', machine.playwright, await usage(machine.playwright), {
    note: 'needed for capture',
  });
  if (machine.docker !== undefined && (await exists(machine.docker))) {
    add('Docker Desktop data', machine.docker, await usage(machine.docker), {
      note: 'Docker Desktop > Troubleshoot to reclaim',
    });
  } else {
    rows.push({
      area: 'Docker data',
      path: machine.docker ?? '/var/lib/docker',
      bytes: 0,
      note: 'not visible',
    });
  }
  return rows;
}

/** What `--prune` deletes; never kit outputs, eval reports, results, stills, judge data or labels. */
export async function planPrune(paths: DiskPaths, now: number = Date.now()): Promise<PruneItem[]> {
  const items: PruneItem[] = [];
  const { repo, temp } = paths;
  for (const folder of await tempFolders(temp, isRemotionTemp)) {
    if (folder.ageMs > STALE_TEMP_MS) {
      items.push({ path: folder.path, bytes: folder.usage.bytes, reason: 'stale Remotion temp' });
    }
  }
  for (const folder of await tempFolders(temp, isShipreelTemp)) {
    if (folder.ageMs > STALE_TEMP_MS) {
      items.push({ path: folder.path, bytes: folder.usage.bytes, reason: 'stale ShipReel temp' });
    }
  }

  const bundles = [];
  for (const path of await subdirs(paths.bundleCache)) {
    bundles.push({ path, mtimeMs: (await stat(path)).mtimeMs });
  }
  bundles.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const bundle of bundles.slice(1)) {
    items.push({
      path: bundle.path,
      bytes: (await usage(bundle.path)).bytes,
      reason: 'older bundle',
    });
  }

  for (const cache of await webpackCaches(repo)) {
    items.push({
      path: cache,
      bytes: (await usage(cache)).bytes,
      reason: 'webpack cache (rebuilt on the next bundle)',
    });
  }

  for (const copies of await findDirs(join(repo, 'demo', 'kits'), 'render-copies', 4)) {
    const measured = await usage(copies);
    if (measured.files > 0 && now - measured.newestMs > RENDER_COPY_MAX_AGE_MS) {
      items.push({
        path: copies,
        bytes: measured.bytes,
        reason: 'render copies older than 14 days',
      });
    }
  }

  for (const run of (await evalRuns(repo)).slice(KEEP_EVAL_RUN_VIDEOS)) {
    for (const video of await findFiles(run.path, '.mp4')) {
      items.push({
        path: video,
        bytes: (await usage(video)).bytes,
        reason: `MP4 of eval run ${basename(run.path)}`,
      });
    }
  }
  return items;
}

export async function prune(
  items: readonly PruneItem[],
): Promise<{ removed: number; bytes: number; failed: string[] }> {
  let removed = 0;
  let bytes = 0;
  const failed: string[] = [];
  for (const item of items) {
    try {
      await rm(item.path, { recursive: true, force: true });
      removed += 1;
      bytes += item.bytes;
    } catch {
      failed.push(item.path);
    }
  }
  return { removed, bytes, failed };
}

export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? String(value) : value.toFixed(1)} ${units[unit] ?? 'B'}`;
}

const display = (path: string, repo: string): string => {
  const inside = relative(repo, path);
  return inside.startsWith('..') || inside === '' ? path : inside.replaceAll('\\', '/');
};

/** Markdown table (pastes into the HANDOFF), largest first, with a total. */
export function diskTable(rows: readonly DiskRow[], repo: string): string[] {
  const sorted = [...rows].sort((a, b) => b.bytes - a.bytes);
  const lines = ['| Area | Path | Items | Size | Note |', '|---|---|---:|---:|---|'];
  for (const row of sorted) {
    lines.push(
      `| ${row.area} | ${display(row.path, repo)} | ${row.items === undefined ? '' : String(row.items)} | ${formatBytes(row.bytes)} | ${row.note ?? ''} |`,
    );
  }
  const total = rows.reduce((value, row) => value + row.bytes, 0);
  lines.push(`| **Total** | | | **${formatBytes(total)}** | |`);
  return lines;
}

/** The prune list grouped by reason, then each path. */
export function pruneLines(items: readonly PruneItem[], repo: string): string[] {
  const groups = new Map<string, PruneItem[]>();
  for (const item of items) {
    groups.set(item.reason, [...(groups.get(item.reason) ?? []), item]);
  }
  const lines: string[] = [];
  for (const [reason, group] of groups) {
    const bytes = group.reduce((value, item) => value + item.bytes, 0);
    lines.push(`${reason}: ${String(group.length)} (${formatBytes(bytes)})`);
    const shown = group.slice(0, 10);
    for (const item of shown) {
      lines.push(`  ${display(item.path, repo)}  ${formatBytes(item.bytes)}`);
    }
    if (group.length > shown.length) {
      lines.push(`  … and ${String(group.length - shown.length)} more`);
    }
  }
  const total = items.reduce((value, item) => value + item.bytes, 0);
  lines.push(`Total: ${String(items.length)} items, ${formatBytes(total)}`);
  return lines;
}
