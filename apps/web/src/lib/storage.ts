import { createWriteStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline as pipe } from 'node:stream/promises';

import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListMultipartUploadsCommand,
  ListObjectsV2Command,
  ListPartsCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { StorageConfig } from '@shipreel/config';

// Object storage for uploads (S7-W3 W2, W4; ARCH §10): S3 multipart uploads whose parts the browser PUTs straight to
// storage by presigned URL (15 min), so no file streams through an API route. The docker compose MinIO locally,
// Cloudflare R2 once deployed (S8); both speak S3. The server reads the stored parts itself (ListParts) to resume and
// to complete, so the browser never needs a part's ETag. Objects are private.

export interface StoredPart {
  readonly partNumber: number;
  readonly size: number;
  readonly etag: string;
}

export interface ObjectStore {
  createUpload(key: string, contentType: string): Promise<string>;
  /** A URL the browser PUTs one part to, valid for `expiresSeconds`. */
  signPart(
    key: string,
    uploadId: string,
    partNumber: number,
    expiresSeconds: number,
  ): Promise<string>;
  /** The parts stored so far, in part order. */
  listParts(key: string, uploadId: string): Promise<StoredPart[]>;
  completeUpload(key: string, uploadId: string, parts: readonly StoredPart[]): Promise<void>;
  abortUpload(key: string, uploadId: string): Promise<void>;
  /** Copies the object to a local file. */
  download(key: string, path: string): Promise<void>;
  remove(key: string): Promise<void>;
  /**
   * Removes every object whose key starts with `prefix` and aborts every upload still open under it (a deleted
   * workspace, S7-W5 C4); answers how many objects it removed.
   */
  removePrefix(prefix: string): Promise<number>;
}

/** Presigned URLs live 15 minutes (ARCH §10). */
export const SIGNED_URL_SECONDS = 15 * 60;

export function s3ObjectStore(config: StorageConfig): ObjectStore {
  const client = new S3Client({
    region: 'auto',
    endpoint: config.endpoint,
    // MinIO serves buckets by path (http://localhost:9000/<bucket>/<key>); R2 accepts both.
    forcePathStyle: true,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
  });
  const Bucket = config.bucket;
  return {
    async createUpload(key, contentType) {
      const result = await client.send(
        new CreateMultipartUploadCommand({ Bucket, Key: key, ContentType: contentType }),
      );
      if (result.UploadId === undefined) {
        throw new Error('Storage did not start the upload.');
      }
      return result.UploadId;
    },
    signPart: (key, uploadId, partNumber, expiresSeconds) =>
      getSignedUrl(
        client,
        new UploadPartCommand({ Bucket, Key: key, UploadId: uploadId, PartNumber: partNumber }),
        { expiresIn: expiresSeconds },
      ),
    async listParts(key, uploadId) {
      const parts: StoredPart[] = [];
      let marker: string | undefined;
      for (;;) {
        const page = await client.send(
          new ListPartsCommand({
            Bucket,
            Key: key,
            UploadId: uploadId,
            ...(marker === undefined ? {} : { PartNumberMarker: marker }),
          }),
        );
        for (const part of page.Parts ?? []) {
          if (part.PartNumber !== undefined && part.ETag !== undefined) {
            parts.push({ partNumber: part.PartNumber, size: part.Size ?? 0, etag: part.ETag });
          }
        }
        if (page.IsTruncated !== true || page.NextPartNumberMarker === undefined) {
          return parts.sort((a, b) => a.partNumber - b.partNumber);
        }
        marker = page.NextPartNumberMarker;
      }
    },
    async completeUpload(key, uploadId, parts) {
      await client.send(
        new CompleteMultipartUploadCommand({
          Bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: {
            Parts: parts.map((part) => ({ PartNumber: part.partNumber, ETag: part.etag })),
          },
        }),
      );
    },
    async abortUpload(key, uploadId) {
      await client.send(new AbortMultipartUploadCommand({ Bucket, Key: key, UploadId: uploadId }));
    },
    async download(key, path) {
      const result = await client.send(new GetObjectCommand({ Bucket, Key: key }));
      if (!(result.Body instanceof Readable)) {
        throw new Error('Storage returned no file.');
      }
      await mkdir(dirname(path), { recursive: true });
      await pipe(result.Body, createWriteStream(path));
    },
    async remove(key) {
      await client.send(new DeleteObjectCommand({ Bucket, Key: key }));
    },
    async removePrefix(prefix) {
      if (prefix === '') {
        throw new Error('Refusing to remove every object: the prefix is empty.');
      }
      for (;;) {
        const open = await client.send(new ListMultipartUploadsCommand({ Bucket, Prefix: prefix }));
        const uploads = (open.Uploads ?? []).flatMap((upload) =>
          upload.Key === undefined || upload.UploadId === undefined
            ? []
            : [{ Key: upload.Key, UploadId: upload.UploadId }],
        );
        for (const upload of uploads) {
          await client.send(new AbortMultipartUploadCommand({ Bucket, ...upload }));
        }
        if (open.IsTruncated !== true || uploads.length === 0) {
          break;
        }
      }
      let removed = 0;
      for (;;) {
        // Always the first page: the objects listed before are gone.
        const page = await client.send(new ListObjectsV2Command({ Bucket, Prefix: prefix }));
        const keys = (page.Contents ?? []).flatMap((object) =>
          object.Key === undefined ? [] : [{ Key: object.Key }],
        );
        if (keys.length === 0) {
          return removed;
        }
        const result = await client.send(
          new DeleteObjectsCommand({ Bucket, Delete: { Objects: keys, Quiet: true } }),
        );
        const failed = result.Errors ?? [];
        if (failed.length > 0) {
          throw new Error(
            `Storage could not remove ${String(failed.length)} objects under ${prefix} (${failed[0]?.Message ?? 'no reason given'}).`,
          );
        }
        removed += keys.length;
      }
    },
  };
}

/**
 * Storage in memory, for unit tests (no Docker, W3): `signPart` answers `memory://<upload>/<part>` URLs and `put`
 * stores what a browser would PUT to one; a stored part can be dropped to model a PUT that never arrived.
 */
export interface MemoryObjectStore extends ObjectStore {
  put(url: string, bytes: Uint8Array): void;
  readonly objects: Map<string, Uint8Array>;
  /** The keys of the uploads still open. */
  openUploads(): string[];
}

export function memoryObjectStore(): MemoryObjectStore {
  const uploads = new Map<string, { key: string; parts: Map<number, Uint8Array> }>();
  const objects = new Map<string, Uint8Array>();
  let next = 0;
  const open = (uploadId: string) => {
    const upload = uploads.get(uploadId);
    if (upload === undefined) {
      throw new Error(`NoSuchUpload ${uploadId}`);
    }
    return upload;
  };
  return {
    objects,
    createUpload(key) {
      next += 1;
      const uploadId = `upload-${String(next)}`;
      uploads.set(uploadId, { key, parts: new Map() });
      return Promise.resolve(uploadId);
    },
    signPart(_key, uploadId, partNumber) {
      return Promise.resolve(`memory://${uploadId}/${String(partNumber)}`);
    },
    put(url, bytes) {
      const match = /^memory:\/\/([^/]+)\/(\d+)$/.exec(url);
      if (match === null) {
        throw new Error(`Not a memory URL: ${url}`);
      }
      open(match[1] ?? '').parts.set(Number(match[2]), bytes);
    },
    listParts(_key, uploadId) {
      return Promise.resolve(
        [...open(uploadId).parts]
          .sort(([a], [b]) => a - b)
          .map(([partNumber, bytes]) => ({
            partNumber,
            size: bytes.length,
            etag: `"${String(partNumber)}-${String(bytes.length)}"`,
          })),
      );
    },
    completeUpload(key, uploadId, parts) {
      const upload = open(uploadId);
      const chunks = parts.map((part) => upload.parts.get(part.partNumber) ?? new Uint8Array());
      objects.set(key, Buffer.concat(chunks));
      uploads.delete(uploadId);
      return Promise.resolve();
    },
    abortUpload(_key, uploadId) {
      uploads.delete(uploadId);
      return Promise.resolve();
    },
    async download(key, path) {
      const bytes = objects.get(key);
      if (bytes === undefined) {
        throw new Error(`NoSuchKey ${key}`);
      }
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes);
    },
    remove(key) {
      objects.delete(key);
      return Promise.resolve();
    },
    removePrefix(prefix) {
      if (prefix === '') {
        return Promise.reject(new Error('Refusing to remove every object: the prefix is empty.'));
      }
      for (const [uploadId, upload] of uploads) {
        if (upload.key.startsWith(prefix)) {
          uploads.delete(uploadId);
        }
      }
      const keys = [...objects.keys()].filter((key) => key.startsWith(prefix));
      for (const key of keys) {
        objects.delete(key);
      }
      return Promise.resolve(keys.length);
    },
    openUploads: () => [...uploads.values()].map((upload) => upload.key),
  };
}
