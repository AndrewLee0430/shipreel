import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SignedUpload, SignedUploadDeps } from './signed-uploads';
import type { MemoryObjectStore } from './storage';
import { memoryObjectStore } from './storage';
import { closeStores, testStore } from './test-store';

// The signed-upload routes (S7-W3) over memory storage and PGlite: POST /api/uploads/signed checks the body and the file
// (400) and answers 201 with the part URLs; GET /api/uploads/signed/:id resumes (404 unknown); POST …/complete answers
// 409 while a part is missing, 422 for a file that fails validation, and the chip once it is ready.

const holder = vi.hoisted(() => ({ deps: undefined as SignedUploadDeps | undefined }));
// The acting workspace (S7-W5): the routes take their upload deps from its scope.
vi.mock('./scope', () => ({
  scoped: (run: (scope: { uploadDeps: () => Promise<unknown> }) => Promise<Response>) =>
    run({ uploadDeps: () => Promise.resolve(holder.deps) }),
}));

const sign = await import('../app/api/uploads/signed/route');
const resume = await import('../app/api/uploads/signed/[id]/route');
const complete = await import('../app/api/uploads/signed/[id]/complete/route');

let objects: MemoryObjectStore;
let valid = true;

beforeEach(async () => {
  const store = await testStore();
  objects = memoryObjectStore();
  valid = true;
  holder.deps = {
    repo: await store.repo(),
    objects,
    outRoot: await mkdtemp(join(tmpdir(), 'shipreel-uploads-')),
    validate: () =>
      valid
        ? Promise.resolve([
            {
              kind: 'screenshot',
              format: 'png',
              width: 1920,
              height: 1080,
              durationMs: 0,
              hasAudio: false,
              sizeBytes: 10,
            },
          ])
        : Promise.reject(new Error('shot.png is not an image we can read.')),
    partSize: 1024,
  };
});

afterEach(async () => {
  await closeStores();
});

const post = (body: unknown): Request =>
  new Request('http://localhost/api/uploads/signed', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

describe('signed upload routes', () => {
  it('signs a file it can use and refuses the rest with 400', async () => {
    const bad = await sign.POST(post({ kind: 'recording', name: 'x.mp4' }));
    expect(bad.status).toBe(400);
    const gif = await sign.POST(
      post({ kind: 'screenshot', name: 'shot.gif', contentType: 'image/gif', bytes: 10 }),
    );
    expect(gif.status).toBe(400);
    expect(await gif.json()).toEqual({
      error: 'shot.gif is not a file we can use. Add png or jpg screenshots.',
    });
    const huge = await sign.POST(
      post({
        kind: 'recording',
        name: 'x.mp4',
        contentType: 'video/mp4',
        bytes: 600 * 1024 * 1024,
      }),
    );
    expect(huge.status).toBe(400);
    const ok = await sign.POST(
      post({ kind: 'screenshot', name: 'shot.png', contentType: 'image/png', bytes: 1500 }),
    );
    expect(ok.status).toBe(201);
    const signed = (await ok.json()) as SignedUpload;
    expect(signed.parts.map((part) => part.partNumber)).toEqual([1, 2]);
  });

  it('resumes, completes once every part is stored, and refuses a file that fails validation', async () => {
    const ok = await sign.POST(
      post({ kind: 'screenshot', name: 'shot.png', contentType: 'image/png', bytes: 1500 }),
    );
    const signed = (await ok.json()) as SignedUpload;
    objects.put(signed.parts[0]?.url ?? '', new Uint8Array(1024));
    const early = await complete.POST(new Request('http://localhost'), params(signed.id));
    expect(early.status).toBe(409);
    const resumed = await resume.GET(new Request('http://localhost'), params(signed.id));
    expect(resumed.status).toBe(200);
    const left = (await resumed.json()) as SignedUpload;
    expect([left.done, left.parts.map((part) => part.partNumber)]).toEqual([[1], [2]]);
    objects.put(left.parts[0]?.url ?? '', new Uint8Array(476));
    const done = await complete.POST(new Request('http://localhost'), params(signed.id));
    expect(done.status).toBe(200);
    expect(await done.json()).toEqual({
      chip: {
        id: signed.id,
        kind: 'screenshot',
        name: 'shot.png',
        bytes: 1500,
        width: 1920,
        height: 1080,
      },
    });
    expect((await resume.GET(new Request('http://localhost'), params('nope'))).status).toBe(404);

    valid = false;
    const second = (await (
      await sign.POST(
        post({ kind: 'screenshot', name: 'shot.png', contentType: 'image/png', bytes: 10 }),
      )
    ).json()) as SignedUpload;
    objects.put(second.parts[0]?.url ?? '', new Uint8Array(10));
    const refused = await complete.POST(new Request('http://localhost'), params(second.id));
    expect(refused.status).toBe(422);
    expect(await refused.json()).toEqual({ error: 'shot.png is not an image we can read.' });
  });
});
