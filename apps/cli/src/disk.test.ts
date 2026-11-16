import { mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { parseDiskArgs } from './args.js';
import type { DiskPaths } from './disk.js';
import { auditDisk, diskTable, formatBytes, planPrune, prune } from './disk.js';

// `pnpm disk` on a fake repo, OS temp and home (P0-4): the audit measures, prune deletes only what it may.

let dir: string;
let paths: DiskPaths;
const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();

async function file(path: string, bytes: number, ageDays = 0): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, Buffer.alloc(bytes));
  const time = new Date(now - ageDays * DAY);
  await utimes(path, time, time);
}

async function age(path: string, days: number): Promise<void> {
  const time = new Date(now - days * DAY);
  await utimes(path, time, time);
}

async function manifest(run: string, createdAt: string): Promise<void> {
  await mkdir(run, { recursive: true });
  await writeFile(join(run, 'manifest.json'), JSON.stringify({ name: 'run', createdAt }));
}

/** Every file under `root`, relative and with forward slashes. */
async function tree(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
    .sort();
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'shipreel-disk-'));
  const repo = join(dir, 'repo');
  paths = {
    repo,
    temp: join(dir, 'temp'),
    home: join(dir, 'home'),
    bundleCache: join(repo, '.cache', 'remotion-bundle'),
    platform: 'win32',
  };
  const { temp } = paths;
  // OS temp: stale and fresh Remotion bundles, a stale render asset folder, a stale test folder, someone else's.
  await file(join(temp, 'remotion-webpack-bundle-old', 'bundle.js'), 4000);
  await age(join(temp, 'remotion-webpack-bundle-old'), 3);
  await file(join(temp, 'remotion-webpack-bundle-new', 'bundle.js'), 4000);
  await file(join(temp, 'remotion-v4.0.535-assetsab12', 'frame.jpg'), 100);
  await age(join(temp, 'remotion-v4.0.535-assetsab12'), 2);
  await file(join(temp, 'shipreel-render-x', 'rec.mp4'), 100);
  await age(join(temp, 'shipreel-render-x'), 2);
  await file(join(temp, 'other-app-old', 'data.bin'), 100);
  await age(join(temp, 'other-app-old'), 30);
  // Bundle cache: the newest bundle stays, an older one goes.
  await file(join(paths.bundleCache, 'aaaa', 'index.html'), 10);
  await age(join(paths.bundleCache, 'aaaa'), 5);
  await file(join(paths.bundleCache, 'bbbb', 'index.html'), 10);
  // Webpack cache.
  await file(
    join(repo, 'packages', 'compositions', 'node_modules', '.cache', 'webpack', 'pack', '0.pack'),
    500,
  );
  // Kits: outputs and inputs stay; render copies of an old kit go, of a recent kit stay.
  const oldKit = join(repo, 'demo', 'kits', 'old-kit');
  await file(join(oldKit, 'video-16x9-en-abc.mp4'), 2000, 30);
  await file(join(oldKit, 'carousel-en-abc.pdf'), 300, 30);
  await file(join(oldKit, 'steps', 'storyboard.json'), 50, 30);
  await file(join(oldKit, 'work', 'assets', 'recording.mp4'), 1500, 30);
  await file(join(oldKit, 'work', 'assets', 'render-copies', 'rec-1920x1080.mp4'), 1200, 30);
  const newKit = join(repo, 'demo', 'kits', 'new-kit');
  await file(join(newKit, 'video-16x9-en-def.mp4'), 2000, 1);
  await file(join(newKit, 'work', 'assets', 'render-copies', 'rec-1920x1080.mp4'), 1200, 1);
  // Eval runs: three, the oldest by manifest loses its MP4s only.
  for (const [name, createdAt] of [
    ['v1', '2026-09-01T00:00:00Z'],
    ['v2', '2026-10-01T00:00:00Z'],
    ['v3', '2026-10-20T00:00:00Z'],
  ] as const) {
    const run = join(repo, 'evals', 'runs', name);
    await manifest(run, createdAt);
    await file(join(run, 'report.md'), 40);
    await file(join(run, 'results.jsonl'), 40);
    await file(join(run, 'outputs', 'c001', 'video-16x9-en-1.mp4'), 800);
    await file(join(run, 'outputs', 'c001', 'stills', '16x9', 'frame-1.png'), 60);
    await file(join(run, 'outputs', 'c001', 'steps', 'judge.json'), 20);
    await file(join(run, 'outputs', 'c001', 'work', 'render-copies', 'rec.mp4'), 700);
  }
  // An imported benchmark (older than all three) keeps its video: it cannot be rendered again.
  const benchmark = join(repo, 'evals', 'runs', 'benchmark');
  await mkdir(benchmark, { recursive: true });
  await writeFile(
    join(benchmark, 'manifest.json'),
    JSON.stringify({ name: 'benchmark', createdAt: '2026-08-01T00:00:00Z', imported: true }),
  );
  await file(join(benchmark, 'outputs', 'c008', 'video-16x9-en-bench.mp4'), 600);
  await file(join(repo, 'evals', 'labels', 'v2.0-baseline.jsonl'), 30);
  // Machine folders.
  await file(join(paths.home, 'AppData', 'Local', 'ms-playwright', 'chromium', 'chrome.exe'), 900);
  await file(join(repo, 'node_modules', '.remotion', 'chrome-headless-shell', 'shell.exe'), 700);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('auditDisk', () => {
  it('measures each area and splits kit render copies and eval MP4s from what stays', async () => {
    const rows = await auditDisk(paths);
    const bytes = (area: string): number | undefined =>
      rows.find((row) => row.area === area)?.bytes;
    expect(bytes('Remotion temp bundles (OS temp)')).toBe(8000);
    expect(rows.find((row) => row.area === 'Remotion temp bundles (OS temp)')?.note).toBe(
      '1 older than 1 day',
    );
    expect(bytes('Other Remotion temp (OS temp)')).toBe(100);
    expect(bytes('ShipReel test/run temp (OS temp)')).toBe(100);
    expect(bytes('Bundle cache (reused)')).toBe(20);
    expect(bytes('Webpack cache')).toBe(500);
    expect(bytes('Demo kits render copies')).toBe(2400);
    expect(bytes('Demo kits (outputs, steps, inputs)')).toBe(2000 + 300 + 50 + 1500 + 2000);
    expect(bytes('Eval runs: MP4s')).toBe(3 * (800 + 700) + 600);
    expect(bytes('Playwright browsers')).toBe(900);
    expect(bytes('Remotion Chrome Headless Shell')).toBe(700);
    const table = diskTable(rows, paths.repo);
    expect(table[0]).toBe('| Area | Path | Items | Size | Note |');
    expect(table.at(-1)).toContain('**Total**');
  });
});

describe('planPrune and prune', () => {
  it('deletes stale temp, older bundles, the webpack cache, old render copies and old eval MP4s only', async () => {
    const before = await tree(paths.repo);
    const items = await planPrune(paths, now);
    const planned = items.map((item) => relative(dir, item.path).replaceAll('\\', '/')).sort();
    expect(planned).toEqual(
      [
        'repo/.cache/remotion-bundle/aaaa',
        'repo/demo/kits/old-kit/work/assets/render-copies',
        'repo/evals/runs/v1/outputs/c001/video-16x9-en-1.mp4',
        'repo/evals/runs/v1/outputs/c001/work/render-copies/rec.mp4',
        'repo/packages/compositions/node_modules/.cache/webpack',
        'temp/remotion-v4.0.535-assetsab12',
        'temp/remotion-webpack-bundle-old',
        'temp/shipreel-render-x',
      ].sort(),
    );

    const result = await prune(items);
    expect(result).toEqual({
      removed: 8,
      bytes: items.reduce((s, i) => s + i.bytes, 0),
      failed: [],
    });
    const after = await tree(paths.repo);
    const gone = before.filter((path) => !after.includes(path));
    expect(gone.sort()).toEqual(
      [
        '.cache/remotion-bundle/aaaa/index.html',
        'demo/kits/old-kit/work/assets/render-copies/rec-1920x1080.mp4',
        'evals/runs/v1/outputs/c001/video-16x9-en-1.mp4',
        'evals/runs/v1/outputs/c001/work/render-copies/rec.mp4',
        'packages/compositions/node_modules/.cache/webpack/pack/0.pack',
      ].sort(),
    );
    // Kit outputs, inputs and steps; eval reports, results, stills, judge data and labels all stay.
    for (const kept of [
      'demo/kits/old-kit/video-16x9-en-abc.mp4',
      'demo/kits/old-kit/carousel-en-abc.pdf',
      'demo/kits/old-kit/steps/storyboard.json',
      'demo/kits/old-kit/work/assets/recording.mp4',
      'demo/kits/new-kit/work/assets/render-copies/rec-1920x1080.mp4',
      'evals/runs/v1/report.md',
      'evals/runs/v1/results.jsonl',
      'evals/runs/v1/manifest.json',
      'evals/runs/v1/outputs/c001/stills/16x9/frame-1.png',
      'evals/runs/v1/outputs/c001/steps/judge.json',
      'evals/runs/v2/outputs/c001/video-16x9-en-1.mp4',
      'evals/runs/v3/outputs/c001/video-16x9-en-1.mp4',
      'evals/runs/benchmark/outputs/c008/video-16x9-en-bench.mp4',
      'evals/labels/v2.0-baseline.jsonl',
    ]) {
      expect(after).toContain(kept);
    }
    expect((await readdir(paths.temp)).sort()).toEqual([
      'other-app-old',
      'remotion-webpack-bundle-new',
    ]);
    expect(await stat(join(paths.home, 'AppData', 'Local', 'ms-playwright'))).toBeDefined();
  });

  it('plans nothing on a clean machine', async () => {
    const empty: DiskPaths = {
      ...paths,
      repo: join(dir, 'none'),
      temp: join(dir, 'none-temp'),
      bundleCache: join(dir, 'none', 'c'),
    };
    expect(await planPrune(empty, now)).toEqual([]);
  });
});

describe('disk arguments and sizes', () => {
  it('parses --prune and --yes', () => {
    expect(parseDiskArgs([])).toEqual({ prune: false, yes: false });
    expect(parseDiskArgs(['--prune', '-y'])).toEqual({ prune: true, yes: true });
    expect(() => parseDiskArgs(['--yes'])).toThrow('--yes only goes with --prune');
    expect(() => parseDiskArgs(['now'])).toThrow('Unexpected argument');
  });

  it('formats sizes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(43 * 1024 * 1024)).toBe('43.0 MB');
    expect(formatBytes(41.5 * 1024 ** 3)).toBe('41.5 GB');
  });
});
