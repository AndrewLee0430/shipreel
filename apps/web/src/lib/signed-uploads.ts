import { rm } from 'node:fs/promises';
import { extname, join } from 'node:path';

import type { AssetRow, Repo } from '@shipreel/db';
import type { AssetProbe } from '@shipreel/schema';
import { UPLOAD_LIMITS } from '@shipreel/schema';
import { z } from 'zod';

import type { ObjectStore, StoredPart } from './storage';
import { SIGNED_URL_SECONDS } from './storage';
import type { UploadChip, UploadRecord } from './uploads';
import { safeName } from './uploads';

// Signed, resumable uploads for the UX4 pages (S7-W3 W2, W4; ARCH §10; PRD F-2): the browser asks to upload a file
// (its kind, name, type and size are checked before anything is signed), PUTs its parts straight to storage by
// presigned URL, and asks to complete. An interrupted upload resumes from the parts storage already holds. Completing
// copies the file next to the kits (W2: runKit reads local files until S8) and validates it again with ffprobe; only
// then is the asset ready for a kit. The UX3 thread keeps its multipart route.

/** 8 MiB parts: S3 needs ≥ 5 MiB for every part but the last; a 500 MB recording is 63 parts. */
export const PART_SIZE = 8 * 1024 * 1024;

/** Uploads expire after 30 days (ARCH §10; storage's lifecycle rule deletes the object, the purge job is S11). */
const EXPIRY_MS = 30 * 24 * 60 * 60 * 1000;

const MIB = 1024 * 1024;

export const UPLOAD_RULES = {
  recording: {
    extensions: UPLOAD_LIMITS.recordingExtensions.map((ext) => `.${ext}`),
    types: ['video/mp4', 'video/quicktime', 'video/webm'],
    maxBytes: UPLOAD_LIMITS.recordingMaxBytes,
  },
  screenshot: {
    extensions: UPLOAD_LIMITS.screenshotExtensions.map((ext) => `.${ext}`),
    types: ['image/png', 'image/jpeg'],
    maxBytes: 20 * MIB,
  },
  logo: { extensions: ['.png', '.svg'], types: ['image/png', 'image/svg+xml'], maxBytes: 5 * MIB },
} as const;

export const SignRequestSchema = z.object({
  kind: z.enum(['recording', 'screenshot', 'logo']),
  name: z.string().trim().min(1).max(200),
  contentType: z.string().trim().min(1).max(100),
  bytes: z.int().positive(),
});
export type SignRequest = z.infer<typeof SignRequestSchema>;

export class SignedUploadError extends Error {
  override readonly name = 'SignedUploadError';
  readonly status: 400 | 404 | 409 | 422;

  constructor(message: string, status: 400 | 404 | 409 | 422) {
    super(message);
    this.status = status;
  }
}

export interface SignedUploadDeps {
  readonly repo: Repo;
  readonly objects: ObjectStore;
  /** Where validated uploads are copied (`<outRoot>/uploads/<id>/<name>`). */
  readonly outRoot: string;
  readonly validate: (paths: readonly string[]) => Promise<AssetProbe[]>;
  readonly now?: () => Date;
  /** PART_SIZE unless a test sends small files in several parts. */
  readonly partSize?: number;
}

/** What the browser needs to send (or go on sending) a file: the parts left, each with its URL. */
export interface SignedUpload {
  readonly id: string;
  readonly bytes: number;
  readonly partSize: number;
  /** Parts storage already holds (a resumed upload). */
  readonly done: readonly number[];
  readonly parts: readonly { readonly partNumber: number; readonly url: string }[];
}

const partCount = (bytes: number, partSize: number): number => Math.ceil(bytes / partSize);

/** The size part `n` (1-based) must have. */
const partBytes = (n: number, bytes: number, partSize: number): number =>
  n < partCount(bytes, partSize) ? partSize : bytes - partSize * (partCount(bytes, partSize) - 1);

const what = (kind: SignRequest['kind']): string =>
  kind === 'recording'
    ? 'Add an mp4, mov or webm recording.'
    : kind === 'screenshot'
      ? 'Add png or jpg screenshots.'
      : 'Add a png or svg logo.';

/** Starts an upload: checks the file, opens the multipart upload, signs every part. */
export async function signUpload(
  request: SignRequest,
  deps: SignedUploadDeps,
): Promise<SignedUpload> {
  const rules = UPLOAD_RULES[request.kind];
  const ext = extname(request.name).toLowerCase();
  const type = request.contentType.toLowerCase();
  if (!(rules.extensions as readonly string[]).includes(ext)) {
    throw new SignedUploadError(
      `${request.name} is not a file we can use. ${what(request.kind)}`,
      400,
    );
  }
  if (!(rules.types as readonly string[]).includes(type)) {
    throw new SignedUploadError(
      `${request.name} is ${request.contentType}, not a file we can use. ${what(request.kind)}`,
      400,
    );
  }
  if (request.bytes > rules.maxBytes) {
    throw new SignedUploadError(
      `${request.name} is over ${String(Math.round(rules.maxBytes / MIB))} MB.`,
      400,
    );
  }
  const now = deps.now?.() ?? new Date();
  const id = `${request.kind}-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const key = `uploads/${deps.repo.identity.workspaceId}/${id}/${safeName(request.name)}`;
  const uploadId = await deps.objects.createUpload(key, type);
  await deps.repo.createAsset({
    id,
    kind: request.kind,
    name: request.name,
    contentType: type,
    bytes: request.bytes,
    objectKey: key,
    uploadId,
    partSize: deps.partSize ?? PART_SIZE,
    state: 'uploading',
    expiresAt: new Date(now.getTime() + EXPIRY_MS),
  });
  return signRemaining(
    id,
    key,
    uploadId,
    request.bytes,
    deps.partSize ?? PART_SIZE,
    [],
    deps.objects,
  );
}

async function signRemaining(
  id: string,
  key: string,
  uploadId: string,
  bytes: number,
  partSize: number,
  done: readonly number[],
  objects: ObjectStore,
): Promise<SignedUpload> {
  const numbers = Array.from({ length: partCount(bytes, partSize) }, (_, i) => i + 1).filter(
    (n) => !done.includes(n),
  );
  return {
    id,
    bytes,
    partSize,
    done,
    parts: await Promise.all(
      numbers.map(async (partNumber) => ({
        partNumber,
        url: await objects.signPart(key, uploadId, partNumber, SIGNED_URL_SECONDS),
      })),
    ),
  };
}

async function openUpload(
  id: string,
  deps: SignedUploadDeps,
): Promise<AssetRow & { objectKey: string; uploadId: string; partSize: number }> {
  const asset = await deps.repo.loadAsset(id);
  if (asset === undefined) {
    throw new SignedUploadError('This upload is gone. Add the file again.', 404);
  }
  if (
    asset.state !== 'uploading' ||
    asset.objectKey === null ||
    asset.uploadId === null ||
    asset.partSize === null
  ) {
    throw new SignedUploadError('This upload is already finished. Add the file again.', 409);
  }
  return {
    ...asset,
    objectKey: asset.objectKey,
    uploadId: asset.uploadId,
    partSize: asset.partSize,
  };
}

/** The parts of the right size, so a part cut short is sent again. */
function goodParts(stored: readonly StoredPart[], bytes: number, partSize: number): StoredPart[] {
  return stored.filter(
    (part) =>
      part.partNumber <= partCount(bytes, partSize) &&
      part.size === partBytes(part.partNumber, bytes, partSize),
  );
}

/** Resumes an interrupted upload: signs only the parts storage does not hold yet. */
export async function resumeUpload(id: string, deps: SignedUploadDeps): Promise<SignedUpload> {
  const asset = await openUpload(id, deps);
  const stored = await deps.objects.listParts(asset.objectKey, asset.uploadId);
  const done = goodParts(stored, asset.bytes, asset.partSize).map((part) => part.partNumber);
  return signRemaining(
    id,
    asset.objectKey,
    asset.uploadId,
    asset.bytes,
    asset.partSize,
    done,
    deps.objects,
  );
}

export const chipOfAsset = (asset: AssetRow): UploadChip => ({
  id: asset.id,
  kind: asset.kind,
  name: asset.name,
  bytes: asset.bytes,
  ...(asset.durationMs === null ? {} : { durationMs: asset.durationMs }),
  ...(asset.width === null ? {} : { width: asset.width }),
  ...(asset.height === null ? {} : { height: asset.height }),
});

/**
 * Completes an upload once every part is stored: joins the parts, copies the file next to the kits and validates it
 * again (ffprobe; PRD F-2 limits). A file that fails is rejected and deleted from storage; a missing part leaves the
 * upload open to resume.
 */
export async function completeUpload(id: string, deps: SignedUploadDeps): Promise<UploadChip> {
  const asset = await openUpload(id, deps);
  const stored = await deps.objects.listParts(asset.objectKey, asset.uploadId);
  const parts = goodParts(stored, asset.bytes, asset.partSize);
  if (parts.length !== partCount(asset.bytes, asset.partSize)) {
    throw new SignedUploadError(
      `${asset.name} is not fully uploaded yet (${String(parts.length)} of ${String(partCount(asset.bytes, asset.partSize))} parts). Resume the upload.`,
      409,
    );
  }
  await deps.objects.completeUpload(asset.objectKey, asset.uploadId, parts);
  const path = join(deps.outRoot, 'uploads', id, safeName(asset.name));
  const reject = async (message: string): Promise<never> => {
    await deps.repo.updateAsset(id, { state: 'rejected', uploadId: null, error: message });
    await deps.objects.remove(asset.objectKey).catch(() => undefined);
    await rm(join(deps.outRoot, 'uploads', id), { recursive: true, force: true });
    throw new SignedUploadError(message, 422);
  };
  await deps.objects.download(asset.objectKey, path);
  let probe: AssetProbe | undefined;
  if (asset.kind !== 'logo') {
    try {
      [probe] = await deps.validate([path]);
    } catch (error: unknown) {
      return reject(error instanceof Error ? error.message : String(error));
    }
    if (probe?.kind !== asset.kind) {
      return reject(`${asset.name} is not a file we can use. ${what(asset.kind)}`);
    }
  }
  const changes = {
    state: 'ready' as const,
    uploadId: null,
    localPath: path,
    ...(probe?.kind === 'recording' ? { durationMs: probe.durationMs } : {}),
    ...(probe === undefined ? {} : { width: probe.width, height: probe.height }),
  };
  await deps.repo.updateAsset(id, changes);
  return chipOfAsset({ ...asset, ...changes });
}

/** A ready upload as a kit reads it (W2: its local copy), or undefined. */
export async function uploadRecordOf(id: string, repo: Repo): Promise<UploadRecord | undefined> {
  const asset = await repo.loadAsset(id);
  if (asset?.state !== 'ready' || asset.localPath === null) {
    return undefined;
  }
  return { ...chipOfAsset(asset), path: asset.localPath };
}
