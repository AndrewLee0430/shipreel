import { mkdir, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

import type { AssetProbe } from '@shipreel/schema';

import { pipeline } from './pipeline';

// Composer uploads (UX3 Step 2): a file becomes a chip as soon as the server has validated it with
// `validateUploads` (packages/media: ffprobe, PRD F-2 limits). Files live under `<outRoot>/uploads/` and are
// referenced by id in the turn that creates a kit; the kit copies them into its own folder.

export type UploadKind = 'recording' | 'screenshot' | 'logo';

export interface UploadRecord {
  readonly id: string;
  readonly kind: UploadKind;
  readonly name: string;
  readonly path: string;
  readonly bytes: number;
  /** Recordings only. */
  readonly durationMs?: number;
  /** Recordings and screenshots (UX4: the < 1920 px hint, the file card). */
  readonly width?: number;
  readonly height?: number;
}

/** What the chip shows. */
export type UploadChip = Omit<UploadRecord, 'path'>;

export class UploadError extends Error {
  override readonly name = 'UploadError';
}

const RECORDING = new Set(['.mp4', '.mov', '.webm']);
const SCREENSHOT = new Set(['.png', '.jpg', '.jpeg']);
const LOGO = new Set(['.png', '.svg']);

const GLOBAL_KEY = '__shipreelUploads';
const globalStore = globalThis as typeof globalThis & { [GLOBAL_KEY]?: Map<string, UploadRecord> };

export function uploadStore(): Map<string, UploadRecord> {
  globalStore[GLOBAL_KEY] ??= new Map();
  return globalStore[GLOBAL_KEY];
}

export const safeName = (name: string): string =>
  (name.split(/[\\/]/).pop() ?? 'upload').replace(/[^A-Za-z0-9._-]+/g, '-');

export function chipOf(record: UploadRecord): UploadChip {
  return {
    id: record.id,
    kind: record.kind,
    name: record.name,
    bytes: record.bytes,
    ...(record.durationMs === undefined ? {} : { durationMs: record.durationMs }),
    ...(record.width === undefined ? {} : { width: record.width }),
    ...(record.height === undefined ? {} : { height: record.height }),
  };
}

/**
 * Saves one file for the given button, validates it, and returns its chip. Logos are checked by extension only;
 * recordings and screenshots go through ffprobe.
 */
export async function saveUpload(
  file: File,
  kind: UploadKind,
  outRoot: string,
  store: Map<string, UploadRecord> = uploadStore(),
  validate?: (paths: readonly string[]) => Promise<AssetProbe[]>,
): Promise<UploadChip> {
  const ext = extname(file.name).toLowerCase();
  const allowed = kind === 'recording' ? RECORDING : kind === 'screenshot' ? SCREENSHOT : LOGO;
  if (!allowed.has(ext)) {
    throw new UploadError(
      kind === 'recording'
        ? `${file.name} is not a recording we can use. Add an mp4, mov or webm file.`
        : kind === 'screenshot'
          ? `${file.name} is not a screenshot we can use. Add png or jpg files.`
          : `${file.name} is not a logo we can use. Add a png or svg file.`,
    );
  }
  const id = `${kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const dir = join(outRoot, 'uploads', id);
  await mkdir(dir, { recursive: true });
  const path = join(dir, safeName(file.name));
  const bytes = Buffer.from(await file.arrayBuffer());
  await writeFile(path, bytes);
  let durationMs: number | undefined;
  let size: { width: number; height: number } | undefined;
  if (kind !== 'logo') {
    const check = validate ?? (await pipeline()).validateUploads;
    const [probe] = await check([path]);
    if (probe === undefined || (kind === 'recording' && probe.kind !== 'recording')) {
      throw new UploadError(
        `${file.name} is not a recording we can use. Add an mp4, mov or webm file.`,
      );
    }
    if (kind === 'screenshot' && probe.kind !== 'screenshot') {
      throw new UploadError(`${file.name} is not a screenshot we can use. Add png or jpg files.`);
    }
    durationMs = probe.kind === 'recording' ? probe.durationMs : undefined;
    size = { width: probe.width, height: probe.height };
  }
  const record: UploadRecord = {
    id,
    kind,
    name: file.name,
    path,
    bytes: bytes.length,
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(size ?? {}),
  };
  store.set(id, record);
  return chipOf(record);
}

export function uploadPath(
  id: string,
  store: Map<string, UploadRecord> = uploadStore(),
): UploadRecord | undefined {
  return store.get(id);
}
