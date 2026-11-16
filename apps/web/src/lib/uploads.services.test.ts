import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { loadConfig } from '@shipreel/config';
import {
  deleteWorkspaceRows,
  DEV_IDENTITY,
  openPostgres,
  repoFor,
  seedDev,
  syncWorkspace,
} from '@shipreel/db';
import { validateUploads } from '@shipreel/media';
import { afterAll, describe, expect, it } from 'vitest';

import { completeUpload, resumeUpload, signUpload, uploadRecordOf } from './signed-uploads';
import { s3ObjectStore, SIGNED_URL_SECONDS } from './storage';
import { deleteWorkspaceData } from './workspace-delete';

// `pnpm test:services` (docker compose up -d and pnpm db:migrate first): resumable uploads against the real MinIO and
// Postgres, with plain HTTP PUTs to the presigned URLs as a browser sends them.

const ROOT = resolve(import.meta.dirname, '../../../..');
const FIXTURE = join(ROOT, 'fixtures', 'media', 'acme-export-demo.webm');
const MIB = 1024 * 1024;

const config = loadConfig(['database', 'storage']);
const handle = openPostgres(config.database.url);
const objects = s3ObjectStore(config.storage);

afterAll(async () => {
  await handle.close();
});

describe('signed uploads on MinIO + Postgres', () => {
  it('stores a three-part upload with a part held back, lists what arrived, completes it', async () => {
    const key = `uploads/${DEV_IDENTITY.workspaceId}/services-test/data.bin`;
    const data = Buffer.alloc(11 * MIB);
    for (let i = 0; i < data.length; i += 4096) {
      data[i] = i % 251;
    }
    const uploadId = await objects.createUpload(key, 'application/octet-stream');
    const urls = await Promise.all(
      [1, 2, 3].map((n) => objects.signPart(key, uploadId, n, SIGNED_URL_SECONDS)),
    );
    const part = (n: number) => data.subarray((n - 1) * 5 * MIB, n * 5 * MIB);
    for (const n of [1, 3]) {
      const response = await fetch(urls[n - 1] ?? '', { method: 'PUT', body: part(n) });
      expect(response.status).toBe(200);
    }
    // The interrupted upload: storage holds parts 1 and 3.
    expect((await objects.listParts(key, uploadId)).map((p) => [p.partNumber, p.size])).toEqual([
      [1, 5 * MIB],
      [3, 1 * MIB],
    ]);
    await fetch(urls[1] ?? '', { method: 'PUT', body: part(2) });
    await objects.completeUpload(key, uploadId, await objects.listParts(key, uploadId));
    const path = join(await mkdtemp(join(tmpdir(), 'shipreel-services-')), 'data.bin');
    await objects.download(key, path);
    expect((await readFile(path)).equals(data)).toBe(true);
    await objects.remove(key);
  });

  it('deleting a workspace leaves no object and no open upload under its prefix, and no row (S7-W5 C4)', async () => {
    await handle.migrate();
    const stamp = Date.now().toString(36);
    const [gone, kept] = [`org_services_a_${stamp}`, `org_services_b_${stamp}`];
    const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-services-'));
    for (const id of [gone, kept]) {
      await syncWorkspace(handle.db, { id, name: id });
      // A stored object, and a multipart upload left open with one part.
      const key = `uploads/${id}/asset-1/data.bin`;
      const done = await objects.createUpload(key, 'application/octet-stream');
      const url = await objects.signPart(key, done, 1, SIGNED_URL_SECONDS);
      expect((await fetch(url, { method: 'PUT', body: Buffer.alloc(1024, 7) })).status).toBe(200);
      await objects.completeUpload(key, done, await objects.listParts(key, done));
      const openKey = `uploads/${id}/asset-2/open.bin`;
      const openId = await objects.createUpload(openKey, 'application/octet-stream');
      const openUrl = await objects.signPart(openKey, openId, 1, SIGNED_URL_SECONDS);
      await fetch(openUrl, { method: 'PUT', body: Buffer.alloc(1024, 9) });
    }

    const result = await deleteWorkspaceData(gone, {
      db: handle.db,
      deleteRows: deleteWorkspaceRows,
      objects,
      outRoot,
      forget: () => undefined,
    });
    expect(result).toEqual({ workspaceId: gone, objects: 1, rows: true });
    // Nothing is left to remove under the deleted workspace's prefix; the other workspace still has its object.
    expect(await objects.removePrefix(`uploads/${gone}/`)).toBe(0);
    await expect(
      objects.download(`uploads/${gone}/asset-1/data.bin`, join(outRoot, 'gone.bin')),
    ).rejects.toThrow();
    await objects.download(`uploads/${kept}/asset-1/data.bin`, join(outRoot, 'kept.bin'));
    expect((await readFile(join(outRoot, 'kept.bin'))).length).toBe(1024);
    // Clean up the other test workspace the same way (its open upload included).
    expect(
      await deleteWorkspaceData(kept, {
        db: handle.db,
        deleteRows: deleteWorkspaceRows,
        objects,
        outRoot,
        forget: () => undefined,
      }),
    ).toEqual({ workspaceId: kept, objects: 1, rows: true });
  });

  it('signs a recording, resumes it, completes it and validates it with ffprobe', async () => {
    await handle.migrate();
    await seedDev(handle.db);
    const repo = repoFor(handle.db, DEV_IDENTITY);
    const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-services-'));
    const deps = { repo, objects, outRoot, validate: validateUploads };
    const bytes = await readFile(FIXTURE);
    const signed = await signUpload(
      {
        kind: 'recording',
        name: 'acme-export-demo.webm',
        contentType: 'video/webm',
        bytes: bytes.length,
      },
      deps,
    );
    // Nothing stored yet: completing waits, and resuming signs the part again.
    await expect(completeUpload(signed.id, deps)).rejects.toMatchObject({ status: 409 });
    const resumed = await resumeUpload(signed.id, deps);
    expect(resumed.done).toEqual([]);
    const put = await fetch(resumed.parts[0]?.url ?? '', { method: 'PUT', body: bytes });
    expect(put.status).toBe(200);
    expect((await resumeUpload(signed.id, deps)).done).toEqual([1]);

    const chip = await completeUpload(signed.id, deps);
    expect(chip.kind).toBe('recording');
    expect(chip.durationMs).toBeGreaterThan(10_000);
    const record = await uploadRecordOf(signed.id, repo);
    expect((await readFile(record?.path ?? '')).equals(bytes)).toBe(true);
    await objects.remove(`uploads/${DEV_IDENTITY.workspaceId}/${signed.id}/acme-export-demo.webm`);
  });
});
