import { readFile, mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { AssetProbe } from '@shipreel/schema';
import { afterEach, describe, expect, it } from 'vitest';

import type { SignedUploadDeps } from './signed-uploads';
import {
  completeUpload,
  resumeUpload,
  SignedUploadError,
  SignRequestSchema,
  signUpload,
  uploadRecordOf,
} from './signed-uploads';
import { memoryObjectStore } from './storage';
import { closeStores, testStore } from './test-store';
import { uploadFile, UploadInterrupted } from './upload-client';

// Signed, resumable uploads (S7-W3 W4) without Docker: PGlite for the asset rows and storage in memory. Signing refuses
// a wrong type or size; an upload cut off part-way resumes from the parts storage holds (server, then the browser
// client end to end); completing re-validates the file and deletes a bad one.

afterEach(async () => {
  await closeStores();
});

const recordingProbe: AssetProbe = {
  kind: 'recording',
  format: 'webm',
  width: 1920,
  height: 1080,
  durationMs: 13_000,
  hasAudio: false,
  sizeBytes: 2500,
};

async function setup(validate?: SignedUploadDeps['validate']) {
  const store = await testStore();
  const objects = memoryObjectStore();
  const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-uploads-'));
  const deps: SignedUploadDeps = {
    repo: await store.repo(),
    objects,
    outRoot,
    validate: validate ?? (() => Promise.resolve([recordingProbe])),
    partSize: 1024,
  };
  return { deps, objects, outRoot };
}

const bytes = (n: number, fill = 7): Uint8Array<ArrayBuffer> => new Uint8Array(n).fill(fill);

describe('signed uploads (server)', () => {
  it('refuses a wrong extension, content type or size before signing anything', async () => {
    const { deps, objects } = await setup();
    const refuse = async (request: Parameters<typeof signUpload>[0]) => {
      await expect(signUpload(request, deps)).rejects.toMatchObject({
        name: 'SignedUploadError',
        status: 400,
      });
    };
    await refuse({
      kind: 'recording',
      name: 'demo.avi',
      contentType: 'video/x-msvideo',
      bytes: 10,
    });
    await refuse({ kind: 'recording', name: 'demo.mp4', contentType: 'image/png', bytes: 10 });
    await refuse({
      kind: 'recording',
      name: 'demo.mp4',
      contentType: 'video/mp4',
      bytes: 501 * 1024 * 1024,
    });
    await refuse({ kind: 'screenshot', name: 'shot.gif', contentType: 'image/gif', bytes: 10 });
    await refuse({
      kind: 'screenshot',
      name: 'shot.png',
      contentType: 'image/png',
      bytes: 21 * 1024 * 1024,
    });
    await refuse({ kind: 'logo', name: 'logo.jpg', contentType: 'image/jpeg', bytes: 10 });
    expect(objects.objects.size).toBe(0);
    // A 500 MB recording is fine: 63 parts of 8 MiB at the real part size.
    const big = await signUpload(
      { kind: 'recording', name: 'demo.mp4', contentType: 'video/mp4', bytes: 500 * 1024 * 1024 },
      { ...deps, partSize: 8 * 1024 * 1024 },
    );
    expect(big.parts).toHaveLength(63);
    expect(big.partSize).toBe(8 * 1024 * 1024);
  });

  it('resumes an interrupted upload from the parts stored, then completes and validates it', async () => {
    const { deps, objects, outRoot } = await setup();
    const data = new Uint8Array([...bytes(1024, 1), ...bytes(1024, 2), ...bytes(452, 3)]);
    const signed = await signUpload(
      { kind: 'recording', name: 'demo.webm', contentType: 'video/webm', bytes: data.length },
      deps,
    );
    expect(signed.parts.map((part) => part.partNumber)).toEqual([1, 2, 3]);
    expect(signed.done).toEqual([]);
    objects.put(signed.parts[0]?.url ?? '', data.slice(0, 1024));
    // Part 2 arrived cut short: it is signed again.
    objects.put(signed.parts[1]?.url ?? '', data.slice(1024, 1500));
    await expect(completeUpload(signed.id, deps)).rejects.toMatchObject({ status: 409 });

    const resumed = await resumeUpload(signed.id, deps);
    expect(resumed.done).toEqual([1]);
    expect(resumed.parts.map((part) => part.partNumber)).toEqual([2, 3]);
    objects.put(resumed.parts[0]?.url ?? '', data.slice(1024, 2048));
    objects.put(resumed.parts[1]?.url ?? '', data.slice(2048));
    const chip = await completeUpload(signed.id, deps);
    expect(chip).toEqual({
      id: signed.id,
      kind: 'recording',
      name: 'demo.webm',
      bytes: data.length,
      durationMs: 13_000,
      width: 1920,
      height: 1080,
    });
    const record = await uploadRecordOf(signed.id, deps.repo);
    expect(record?.path).toBe(join(outRoot, 'uploads', signed.id, 'demo.webm'));
    expect(new Uint8Array(await readFile(record?.path ?? ''))).toEqual(data);
    const asset = await deps.repo.loadAsset(signed.id);
    expect(asset).toMatchObject({ state: 'ready', uploadId: null, workspaceId: 'ws_dev' });
    expect(asset?.objectKey).toBe(`uploads/ws_dev/${signed.id}/demo.webm`);
    expect(asset?.expiresAt.getTime()).toBeGreaterThan(Date.now() + 29 * 24 * 3600 * 1000);
    // Finished: no resume, no second completion.
    await expect(resumeUpload(signed.id, deps)).rejects.toMatchObject({ status: 409 });
    await expect(resumeUpload('recording-nope', deps)).rejects.toBeInstanceOf(SignedUploadError);
  });

  it('a file that fails validation is rejected, deleted from storage and never reaches a kit', async () => {
    const { deps, objects, outRoot } = await setup(() =>
      Promise.reject(new Error('demo.webm runs 140 s; the limit is 90 s.')),
    );
    const signed = await signUpload(
      { kind: 'recording', name: 'demo.webm', contentType: 'video/webm', bytes: 100 },
      deps,
    );
    objects.put(signed.parts[0]?.url ?? '', bytes(100));
    await expect(completeUpload(signed.id, deps)).rejects.toMatchObject({
      status: 422,
      message: 'demo.webm runs 140 s; the limit is 90 s.',
    });
    expect(await deps.repo.loadAsset(signed.id)).toMatchObject({
      state: 'rejected',
      error: 'demo.webm runs 140 s; the limit is 90 s.',
    });
    expect(objects.objects.size).toBe(0);
    await expect(stat(join(outRoot, 'uploads', signed.id))).rejects.toThrow();
    expect(await uploadRecordOf(signed.id, deps.repo)).toBeUndefined();

    // A screenshot sent as a recording is refused too.
    const { deps: other, objects: store } = await setup(() =>
      Promise.resolve([{ ...recordingProbe, kind: 'screenshot' as const }]),
    );
    const shot = await signUpload(
      { kind: 'recording', name: 'demo.mp4', contentType: 'video/mp4', bytes: 10 },
      other,
    );
    store.put(shot.parts[0]?.url ?? '', bytes(10));
    await expect(completeUpload(shot.id, other)).rejects.toMatchObject({ status: 422 });
  });
});

describe('signed uploads (browser client against the server)', () => {
  it('stops when a part fails, then resumes with only the missing parts', async () => {
    const { deps, objects } = await setup();
    const remembered = new Map<string, string>();
    const storage = {
      getItem: (key: string) => remembered.get(key) ?? null,
      setItem: (key: string, value: string) => {
        remembered.set(key, value);
      },
      removeItem: (key: string) => {
        remembered.delete(key);
      },
    };
    const puts: number[] = [];
    let failPart: number | undefined = 2;
    const json = (status: number, body: unknown): Response =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    const server = async (url: string, init?: RequestInit): Promise<Response> => {
      try {
        if (url === '/api/uploads/signed' && init?.method === 'POST') {
          return json(
            201,
            await signUpload(SignRequestSchema.parse(JSON.parse(init.body as string)), deps),
          );
        }
        const complete = /^\/api\/uploads\/signed\/([^/]+)\/complete$/.exec(url);
        if (complete !== null) {
          return json(200, { chip: await completeUpload(complete[1] ?? '', deps) });
        }
        const resume = /^\/api\/uploads\/signed\/([^/]+)$/.exec(url);
        if (resume !== null) {
          return json(200, await resumeUpload(resume[1] ?? '', deps));
        }
      } catch (error) {
        if (error instanceof SignedUploadError) {
          return json(error.status, { error: error.message });
        }
        throw error;
      }
      // A PUT straight to storage.
      const part = Number(/\/(\d+)$/.exec(url)?.[1]);
      puts.push(part);
      if (part === failPart) {
        failPart = undefined;
        throw new TypeError('Failed to fetch');
      }
      objects.put(url, new Uint8Array(await (init?.body as Blob).arrayBuffer()));
      return new Response(null, { status: 200 });
    };
    const fetchStub = ((input: string, init?: RequestInit) => server(input, init)) as typeof fetch;
    const file = new File([bytes(1024, 1), bytes(1024, 2), bytes(300, 3)], 'demo.webm', {
      type: 'video/webm',
      lastModified: 1,
    });
    const seen: number[] = [];
    const first = uploadFile(file, 'recording', {
      fetch: fetchStub,
      storage,
      onProgress: (sent) => seen.push(sent),
    });
    await expect(first).rejects.toBeInstanceOf(UploadInterrupted);
    await expect(first).rejects.toMatchObject({ sent: 1024, total: 2348 });
    expect(puts).toEqual([1, 2]);
    expect(remembered.size).toBe(1);

    puts.length = 0;
    seen.length = 0;
    const chip = await uploadFile(file, 'recording', {
      fetch: fetchStub,
      storage,
      onProgress: (sent) => seen.push(sent),
    });
    // Only the parts storage did not hold were sent again; progress starts where it stopped.
    expect(puts).toEqual([2, 3]);
    expect(seen).toEqual([1024, 2048, 2348]);
    expect(chip).toMatchObject({ kind: 'recording', name: 'demo.webm', bytes: 2348 });
    expect(remembered.size).toBe(0);
    expect(objects.objects.size).toBe(1);
  });
});
