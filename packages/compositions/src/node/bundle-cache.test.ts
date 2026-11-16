import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CacheRestoreWatch } from './bundle-cache.js';
import {
  buildWithFreshCache,
  cachedBundle,
  hashBundleInputs,
  isRemotionTemp,
  removeStaleTemp,
} from './bundle-cache.js';

// The bundle cache with a stubbed bundler (P0-4): no webpack, no Remotion, no render.

let dir: string;
let src: string;
let root: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'shipreel-bundle-cache-'));
  src = join(dir, 'src');
  root = join(dir, 'cache');
  await mkdir(join(src, 'nested'), { recursive: true });
  await writeFile(join(src, 'index.ts'), 'export const a = 1;\n');
  await writeFile(join(src, 'nested', 'scene.tsx'), 'export const b = 2;\n');
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A stub bundler that writes what Remotion writes last (index.html) and counts its builds. */
function stubBuild(): { build: (outDir: string) => Promise<void>; builds: string[] } {
  const builds: string[] = [];
  return {
    builds,
    build: async (outDir) => {
      builds.push(outDir);
      await mkdir(outDir, { recursive: true });
      await writeFile(join(outDir, 'bundle.js'), 'bundle');
      await writeFile(join(outDir, 'index.html'), '<html></html>');
    },
  };
}

describe('cachedBundle', () => {
  it('builds once for two renders and leaves one bundle folder, reused by a later process', async () => {
    const stub = stubBuild();
    const first = await cachedBundle({ root, inputs: [src], build: stub.build });
    const second = await cachedBundle({ root, inputs: [src], build: stub.build });
    expect(second).toBe(first);
    expect(stub.builds).toHaveLength(1);
    expect(await readdir(root)).toEqual([await hashBundleInputs([src])]);

    // A new process has no in-memory promise, finds the folder and does not bundle.
    vi.resetModules();
    const fresh = await import('./bundle-cache.js');
    const later = stubBuild();
    expect(await fresh.cachedBundle({ root, inputs: [src], build: later.build })).toBe(first);
    expect(later.builds).toHaveLength(0);
  });

  it('shares one build between concurrent callers', async () => {
    const stub = stubBuild();
    const [a, b] = await Promise.all([
      cachedBundle({ root, inputs: [src], build: stub.build }),
      cachedBundle({ root, inputs: [src], build: stub.build }),
    ]);
    expect(a).toBe(b);
    expect(stub.builds).toHaveLength(1);
  });

  it('a changed source makes a new folder and removes the old one', async () => {
    const stub = stubBuild();
    const before = await cachedBundle({ root, inputs: [src], build: stub.build });
    await writeFile(join(src, 'nested', 'scene.tsx'), 'export const b = 3;\n');
    const after = await cachedBundle({ root, inputs: [src], build: stub.build });
    expect(after).not.toBe(before);
    expect(stub.builds).toHaveLength(2);
    expect(await readdir(root)).toEqual([await hashBundleInputs([src])]);
  });

  it('a changed salt (Remotion version) or ignored file decides the key as configured', async () => {
    const ignore = (path: string): boolean => path.endsWith('.test.ts');
    const base = await hashBundleInputs([src], { salt: 'remotion@1', ignore });
    expect(await hashBundleInputs([src], { salt: 'remotion@2', ignore })).not.toBe(base);
    await writeFile(join(src, 'index.test.ts'), 'test');
    expect(await hashBundleInputs([src], { salt: 'remotion@1', ignore })).toBe(base);
  });

  it('a failed build leaves no folder behind and the next call builds again', async () => {
    await expect(
      cachedBundle({
        root,
        inputs: [src],
        build: async (outDir) => {
          await mkdir(outDir, { recursive: true });
          await writeFile(join(outDir, 'bundle.js'), 'half');
          throw new Error('webpack failed');
        },
      }),
    ).rejects.toThrow('webpack failed');
    expect(await readdir(root)).toEqual([]);

    const stub = stubBuild();
    await cachedBundle({ root, inputs: [src], build: stub.build });
    expect(stub.builds).toHaveLength(1);
  });

  it('a build without index.html is not cached', async () => {
    await expect(
      cachedBundle({
        root,
        inputs: [src],
        build: (outDir) => mkdir(outDir, { recursive: true }).then(() => undefined),
      }),
    ).rejects.toThrow('no index.html');
    expect(await readdir(root)).toEqual([]);
  });

  it("keeps another process's fresh temporary build folder, removes a stale one", async () => {
    await mkdir(join(root, 'old.tmp-1-aa'), { recursive: true });
    await mkdir(join(root, 'busy.tmp-2-bb'), { recursive: true });
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await utimes(join(root, 'old.tmp-1-aa'), old, old);
    await cachedBundle({ root, inputs: [src], build: stubBuild().build });
    expect((await readdir(root)).sort()).toEqual(
      ['busy.tmp-2-bb', await hashBundleInputs([src])].sort(),
    );
  });
});

describe('buildWithFreshCache', () => {
  const restoreFailed = (watch: CacheRestoreWatch): boolean | undefined => {
    let tapped:
      ((origin: string, type: string, args: unknown[]) => boolean | undefined) | undefined;
    const compiler = {
      hooks: {
        infrastructureLog: {
          tap: (_name: string, fn: typeof tapped) => {
            tapped = fn;
          },
        },
      },
    };
    watch.apply(compiler as unknown as Parameters<CacheRestoreWatch['apply']>[0]);
    return tapped?.('webpack.cache.PackFileCacheStrategy', 'warn', [
      'Restoring failed for x from pack: Error: bad',
    ]);
  };

  it('deletes the webpack cache after a build that logged restore failures, and hides them', async () => {
    const cache = join(dir, 'webpack');
    await mkdir(cache, { recursive: true });
    const warn = vi.fn();
    let hidden: boolean | undefined;
    await buildWithFreshCache({
      outDir: join(dir, 'out'),
      webpackCacheDir: cache,
      run: (_outDir, watch) => {
        hidden = restoreFailed(watch);
        return Promise.resolve();
      },
      warn,
    });
    expect(hidden).toBe(true);
    expect(warn).toHaveBeenCalledOnce();
    expect(await readdir(dir)).not.toContain('webpack');
  });

  it('retries a build broken by a corrupt cache once on a fresh cache; other errors throw at once', async () => {
    const cache = join(dir, 'webpack');
    await mkdir(cache, { recursive: true });
    const run = vi
      .fn<(outDir: string, watch: CacheRestoreWatch) => Promise<unknown>>()
      .mockRejectedValueOnce(new Error('DeserializeError: Unexpected end of data'))
      .mockResolvedValueOnce(undefined);
    await buildWithFreshCache({
      outDir: join(dir, 'out'),
      webpackCacheDir: cache,
      run,
      warn: vi.fn(),
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(await readdir(dir)).not.toContain('webpack');

    const failing = vi.fn(() => Promise.reject(new Error('Module not found: ./missing.js')));
    await expect(
      buildWithFreshCache({
        outDir: join(dir, 'out'),
        webpackCacheDir: cache,
        run: failing,
        warn: vi.fn(),
      }),
    ).rejects.toThrow('Module not found');
    expect(failing).toHaveBeenCalledOnce();
  });
});

describe('removeStaleTemp', () => {
  it('deletes only matching Remotion temp folders older than the limit', async () => {
    const temp = join(dir, 'os-temp');
    const names = [
      'remotion-webpack-bundle-old',
      'remotion-webpack-bundle-new',
      'remotion-v4.0.535-assets1a2b',
      'other-tool-old',
    ];
    const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    for (const name of names) {
      await mkdir(join(temp, name), { recursive: true });
      if (name !== 'remotion-webpack-bundle-new') {
        await utimes(join(temp, name), old, old);
      }
    }
    const removed = await removeStaleTemp(temp, isRemotionTemp, 24 * 60 * 60 * 1000);
    expect(removed.sort()).toEqual(['remotion-v4.0.535-assets1a2b', 'remotion-webpack-bundle-old']);
    expect((await readdir(temp)).sort()).toEqual(['other-tool-old', 'remotion-webpack-bundle-new']);
  });
});
