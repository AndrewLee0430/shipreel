import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { ReferenceCapture, UrlCapture } from '@shipreel/schema';
import { ReferenceCaptureSchema, UrlCaptureSchema } from '@shipreel/schema';

import type { LoadedCase } from './case.js';

// Capture snapshots (EVALS §3 item 6, §4.3 `capture/`): the product, reference and competitor pages of a case are
// captured once when the case is created and saved under cases/<id>/capture/<slot>/ with a capture.json whose paths
// are relative to that folder. Eval runs replay them; they never capture a live site.

export type SnapshotKind = 'product' | 'reference' | 'competitor';

export interface SnapshotSlot {
  readonly kind: SnapshotKind;
  readonly url: string;
  /** Folder name under capture/: product, reference, competitor-1… */
  readonly name: string;
}

/** The URLs of a case that need a snapshot, in a fixed order. */
export function snapshotSlots(loaded: LoadedCase): SnapshotSlot[] {
  const { input } = loaded.case;
  return [
    ...(input.productUrl === undefined
      ? []
      : [{ kind: 'product' as const, url: input.productUrl, name: 'product' }]),
    ...(input.referenceUrl === undefined
      ? []
      : [{ kind: 'reference' as const, url: input.referenceUrl, name: 'reference' }]),
    ...(input.competitorUrls ?? []).map((url, i) => ({
      kind: 'competitor' as const,
      url,
      name: `competitor-${String(i + 1)}`,
    })),
  ];
}

const FILE_PREFIX = 'file:';
const REL_PREFIX = 'snapshot:';

/** Replaces absolute paths and file: URLs under `root` with `snapshot:<relative path>` (or back, with `toAbsolute`). */
function rewritePaths(value: unknown, map: (text: string) => string): unknown {
  if (typeof value === 'string') {
    return map(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => rewritePaths(item, map));
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, rewritePaths(item, map)]),
    );
  }
  return value;
}

export function toPortable(value: unknown, root: string): unknown {
  const base = resolve(root);
  const inside = (path: string): string | undefined => {
    const absolute = resolve(path);
    return absolute === base || absolute.startsWith(base + sep)
      ? relative(base, absolute).split(sep).join('/')
      : undefined;
  };
  return rewritePaths(value, (text) => {
    if (text.startsWith(FILE_PREFIX)) {
      const rel = inside(fileURLToPath(text));
      return rel === undefined ? text : `${REL_PREFIX}url:${rel}`;
    }
    if (/^([a-zA-Z]:[\\/]|\/)/.test(text)) {
      const rel = inside(text);
      return rel === undefined ? text : `${REL_PREFIX}${rel}`;
    }
    return text;
  });
}

export function fromPortable(value: unknown, root: string): unknown {
  return rewritePaths(value, (text) => {
    if (!text.startsWith(REL_PREFIX)) {
      return text;
    }
    const rest = text.slice(REL_PREFIX.length);
    return rest.startsWith('url:')
      ? pathToFileURL(join(root, rest.slice('url:'.length))).toString()
      : join(root, rest);
  });
}

const snapshotDir = (loaded: LoadedCase, slot: SnapshotSlot): string =>
  join(loaded.dir, 'capture', slot.name);

export interface LiveCapture {
  readonly capture: (url: string, outDir: string, maxPages?: number) => Promise<UrlCapture>;
  readonly captureReference: (url: string, outDir: string) => Promise<ReferenceCapture>;
}

/**
 * Captures every URL of a case once and saves the snapshots (dataset creation only, `pnpm eval snapshot <id>`).
 * Blocked captures are saved too: they are what B07 and A16 check.
 */
export async function takeSnapshots(
  loaded: LoadedCase,
  live: LiveCapture,
  options: { readonly competitorMaxPages?: number } = {},
): Promise<{ slot: SnapshotSlot; status: string }[]> {
  const done: { slot: SnapshotSlot; status: string }[] = [];
  for (const slot of snapshotSlots(loaded)) {
    const dir = snapshotDir(loaded, slot);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    const result =
      slot.kind === 'reference'
        ? await live.captureReference(slot.url, dir)
        : await live.capture(
            slot.url,
            dir,
            slot.kind === 'competitor' ? options.competitorMaxPages : undefined,
          );
    await writeFile(
      join(dir, 'capture.json'),
      `${JSON.stringify({ kind: slot.kind, url: slot.url, capturedAt: new Date().toISOString(), result: toPortable(result, dir) }, null, 2)}\n`,
    );
    done.push({ slot, status: result.status });
  }
  return done;
}

export class SnapshotMissing extends Error {
  override readonly name = 'SnapshotMissing';
}

async function readSnapshot(loaded: LoadedCase, url: string, kind: SnapshotKind): Promise<unknown> {
  const slot = snapshotSlots(loaded).find(
    (candidate) => candidate.url === url && candidate.kind === kind,
  );
  if (slot === undefined) {
    throw new SnapshotMissing(`${loaded.case.id}: ${url} is not a ${kind} URL of the case`);
  }
  const dir = snapshotDir(loaded, slot);
  let raw: string;
  try {
    raw = await readFile(join(dir, 'capture.json'), 'utf8');
  } catch {
    throw new SnapshotMissing(
      `${loaded.case.id}: no capture snapshot for ${url}; run \`pnpm eval snapshot ${loaded.case.id}\` once (evals never capture live, EVALS §3.6)`,
    );
  }
  return (JSON.parse(raw) as { result: unknown }).result;
}

/** Copies a snapshot into `outDir` (so the renderer can serve its logo) and returns it with paths there. */
async function replay(
  loaded: LoadedCase,
  url: string,
  kind: SnapshotKind,
  outDir: string,
): Promise<unknown> {
  const portable = await readSnapshot(loaded, url, kind);
  const slot = snapshotSlots(loaded).find(
    (candidate) => candidate.url === url && candidate.kind === kind,
  );
  if (slot !== undefined) {
    await mkdir(outDir, { recursive: true });
    await cp(snapshotDir(loaded, slot), outDir, { recursive: true });
  }
  return fromPortable(portable, outDir);
}

/** Capture functions for the kit and research runners that replay the case's snapshots. */
export function snapshotCapture(loaded: LoadedCase): LiveCapture {
  const competitorUrls = loaded.case.input.competitorUrls ?? [];
  return {
    capture: async (url, outDir) =>
      UrlCaptureSchema.parse(
        await replay(
          loaded,
          url,
          competitorUrls.includes(url) && url !== loaded.case.input.productUrl
            ? 'competitor'
            : 'product',
          outDir,
        ),
      ),
    captureReference: async (url, outDir) =>
      ReferenceCaptureSchema.parse(await replay(loaded, url, 'reference', outDir)),
  };
}

/** The page text of a case's product snapshot (A19 website evidence), or undefined when it has none or was blocked. */
export async function snapshotPageText(loaded: LoadedCase): Promise<string | undefined> {
  const url = loaded.case.input.productUrl;
  if (url === undefined) {
    return undefined;
  }
  const parsed = UrlCaptureSchema.safeParse(
    fromPortable(await readSnapshot(loaded, url, 'product'), loaded.dir),
  );
  return parsed.success && parsed.data.status === 'ok'
    ? parsed.data.pages.map((page) => page.text).join('\n\n')
    : undefined;
}

/** The status (ok or blocked) of a case's product or reference snapshot, for B07; undefined without a snapshot. */
export async function snapshotStatus(
  loaded: LoadedCase,
  kind: 'product' | 'reference',
): Promise<'ok' | 'blocked' | undefined> {
  const url = kind === 'product' ? loaded.case.input.productUrl : loaded.case.input.referenceUrl;
  if (url === undefined) {
    return undefined;
  }
  try {
    const raw = (await readSnapshot(loaded, url, kind)) as { status?: unknown };
    return raw.status === 'ok' || raw.status === 'blocked' ? raw.status : undefined;
  } catch {
    return undefined;
  }
}
