import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, utimes } from 'node:fs/promises';
import { join } from 'node:path';

import type { webpack } from '@remotion/bundler';

// Remotion bundle cache (P0-4). Without an outDir, every bundle() call wrote a new ~40 MB folder into the OS temp dir
// and never deleted it. Bundles now live in <root>/<hash of everything webpack reads>, built in a temporary sibling
// and renamed into place (so a half-written bundle is never reused), shared by every render in a process and across
// processes, and older bundles are removed. The bundle holds code only, so reusing it changes no pixels.

export interface BundleCacheOptions {
  /** One sub-folder per bundle hash (git-ignored). */
  readonly root: string;
  /** Files and folders (read recursively) whose content decides the bundle. */
  readonly inputs: readonly string[];
  /** Extra key text, e.g. the Remotion version. */
  readonly salt?: string;
  /** Files under `inputs` left out of the hash, e.g. tests. */
  readonly ignore?: (path: string) => boolean;
  /** Writes a complete bundle (with index.html) into `outDir`. */
  readonly build: (outDir: string) => Promise<void>;
}

const TMP_MARK = '.tmp-';
/** A temporary build folder this old belongs to a process that died; younger ones may still be in use. */
const TMP_MAX_AGE_MS = 60 * 60 * 1000;

const inFlight = new Map<string, Promise<string>>();

async function filesUnder(path: string, ignore: (path: string) => boolean): Promise<string[]> {
  const info = await stat(path).catch(() => undefined);
  if (info === undefined) {
    return [];
  }
  if (!info.isDirectory()) {
    return ignore(path) ? [] : [path];
  }
  const entries = await readdir(path, { withFileTypes: true });
  const nested = await Promise.all(
    entries
      .map((entry) => join(path, entry.name))
      .sort()
      .map((child) => filesUnder(child, ignore)),
  );
  return nested.flat();
}

/** Hash of the inputs' paths (relative to each input, so the repo location does not matter) and contents. */
export async function hashBundleInputs(
  inputs: readonly string[],
  options: { readonly salt?: string; readonly ignore?: (path: string) => boolean } = {},
): Promise<string> {
  const hash = createHash('sha256').update(options.salt ?? '');
  for (const [index, input] of inputs.entries()) {
    const files = await filesUnder(input, options.ignore ?? (() => false));
    hash.update(`\0input ${String(index)} ${String(files.length)}\0`);
    for (const file of files) {
      hash.update(file.slice(input.length).replaceAll('\\', '/'));
      hash.update('\0');
      hash.update(await readFile(file));
      hash.update('\0');
    }
  }
  return hash.digest('hex').slice(0, 16);
}

const isComplete = (dir: string): Promise<boolean> =>
  stat(join(dir, 'index.html')).then(
    (info) => info.isFile(),
    () => false,
  );

/** Removes every bundle but `keep`; temporary build folders only once they are stale. Busy folders stay. */
export async function removeOtherBundles(
  root: string,
  keep: string,
  now: number = Date.now(),
): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const removed: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === keep) {
      continue;
    }
    const path = join(root, entry.name);
    if (entry.name.includes(TMP_MARK)) {
      const info = await stat(path).catch(() => undefined);
      if (info === undefined || now - info.mtimeMs < TMP_MAX_AGE_MS) {
        continue;
      }
    }
    // Windows refuses to delete files another process still serves from (EBUSY); the next run retries.
    const gone = await rm(path, { recursive: true, force: true }).then(
      () => true,
      () => false,
    );
    if (gone) {
      removed.push(entry.name);
    }
  }
  return removed;
}

async function bundleInto(
  root: string,
  hash: string,
  options: BundleCacheOptions,
): Promise<string> {
  const dir = join(root, hash);
  if (await isComplete(dir)) {
    const now = new Date();
    await utimes(dir, now, now).catch(() => undefined);
  } else {
    await mkdir(root, { recursive: true });
    const tmp = join(
      root,
      `${hash}${TMP_MARK}${String(process.pid)}-${randomBytes(4).toString('hex')}`,
    );
    try {
      await options.build(tmp);
      if (!(await isComplete(tmp))) {
        throw new Error(`The bundler wrote no index.html into ${tmp}`);
      }
      await rename(tmp, dir).catch(async (error: unknown) => {
        // Another process finished the same bundle first; use theirs.
        if (!(await isComplete(dir))) {
          throw error;
        }
      });
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }
  await removeOtherBundles(root, hash);
  return dir;
}

/**
 * The bundle folder for the current inputs: reused when one with the same hash exists, else built once per process
 * (concurrent callers share the build). A failed build leaves no folder behind and is retried on the next call.
 */
export async function cachedBundle(options: BundleCacheOptions): Promise<string> {
  const hash = await hashBundleInputs(options.inputs, {
    ...(options.salt === undefined ? {} : { salt: options.salt }),
    ...(options.ignore === undefined ? {} : { ignore: options.ignore }),
  });
  const key = join(options.root, hash);
  let pending = inFlight.get(key);
  if (pending === undefined) {
    pending = bundleInto(options.root, hash, options);
    inFlight.set(key, pending);
    pending.catch(() => inFlight.delete(key));
  }
  return pending;
}

/** Counts webpack's "Restoring failed … from pack" warnings (a corrupt cache) and keeps them off the terminal. */
export class CacheRestoreWatch {
  // Private, so Remotion's config hash (a JSON dump of the config) never sees it and the webpack cache key holds.
  #failures = 0;

  get failures(): number {
    return this.#failures;
  }

  apply(compiler: webpack.Compiler): void {
    compiler.hooks.infrastructureLog.tap('ShipreelCacheRestoreWatch', (origin, type, args) => {
      if (
        type === 'warn' &&
        origin.startsWith('webpack.cache') &&
        String(args?.[0]).startsWith('Restoring failed')
      ) {
        this.#failures += 1;
        return true;
      }
      return undefined;
    });
  }
}

const CORRUPT_CACHE =
  /Restoring failed|PackFileCacheStrategy|DeserializeError|wasm-hash|Unexpected end of data/;

/**
 * Runs one bundle with a CacheRestoreWatch. A corrupt webpack cache is deleted: after a build that worked (webpack
 * rebuilt what it could not restore, so the next build starts fresh), or before one retry of a build it broke.
 */
export async function buildWithFreshCache(options: {
  readonly outDir: string;
  readonly webpackCacheDir: string;
  readonly run: (outDir: string, watch: CacheRestoreWatch) => Promise<unknown>;
  readonly warn: (line: string) => void;
}): Promise<void> {
  const { outDir, webpackCacheDir } = options;
  const watch = new CacheRestoreWatch();
  try {
    await options.run(outDir, watch);
  } catch (error) {
    if (watch.failures === 0 && !CORRUPT_CACHE.test(String(error))) {
      throw error;
    }
    options.warn(`Webpack cache looks corrupt; deleted ${webpackCacheDir}, bundling again`);
    await rm(webpackCacheDir, { recursive: true, force: true });
    await rm(outDir, { recursive: true, force: true });
    await options.run(outDir, new CacheRestoreWatch());
    return;
  }
  if (watch.failures > 0) {
    options.warn(
      `Webpack cache was corrupt (${String(watch.failures)} entries failed to restore); deleted ${webpackCacheDir}`,
    );
    await rm(webpackCacheDir, { recursive: true, force: true });
  }
}

/** Folders in `dir` whose name matches and that were last changed more than `olderThanMs` ago are deleted. */
export async function removeStaleTemp(
  dir: string,
  matches: (name: string) => boolean,
  olderThanMs: number,
  now: number = Date.now(),
): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const removed: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !matches(entry.name)) {
      continue;
    }
    const path = join(dir, entry.name);
    const info = await stat(path).catch(() => undefined);
    if (info === undefined || now - info.mtimeMs < olderThanMs) {
      continue;
    }
    const gone = await rm(path, { recursive: true, force: true }).then(
      () => true,
      () => false,
    );
    if (gone) {
      removed.push(entry.name);
    }
  }
  return removed;
}

/** Remotion's own OS-temp folders: bundles made without an outDir and per-render asset folders a killed render left. */
export const isRemotionTemp = (name: string): boolean =>
  name.startsWith('remotion-webpack-bundle-') || /^remotion-v\d[\w.-]*-assets/.test(name);
