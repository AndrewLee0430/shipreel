import { access, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Identity } from '@shipreel/db';
import {
  assets,
  briefs,
  deleteWorkspaceRows,
  kits,
  members,
  outputVersions,
  syncMember,
  syncWorkspace,
  workspaces,
} from '@shipreel/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { defaultBrandStore } from './brand';
import { workspaceRoot } from './local';
import { defaultResearchStore } from './research';
import type { Scope } from './scope';
import type { SignedUpload, SignedUploadDeps } from './signed-uploads';
import { uploadRecordOf } from './signed-uploads';
import type { MemoryObjectStore } from './storage';
import { memoryObjectStore } from './storage';
import type { TestStore } from './test-store';
import { closeStores, storeAs, testStore } from './test-store';
import { deleteWorkspaceData } from './workspace-delete';

// PRD F-11 with two workspaces (S7-W5 segment B), on PGlite, memory storage and a temp kits folder, through the real
// routes and the real job module: a signed-in user of workspace A gets 404 for workspace B's kit, upload, frames, zip
// and edits (and for everything else of it), while B's own user reads them; deleting a workspace leaves no row, no
// object, no open upload and no local folder of it, and leaves the other workspace whole. Only the session is stubbed:
// `scoped` hands the routes the scope of whoever is "signed in".

const session = vi.hoisted((): { scope: unknown } => ({ scope: undefined }));
vi.mock('./scope', () => ({
  scoped: (run: (scope: unknown) => Promise<Response>) => run(session.scope),
}));

const kit = await import('../app/api/kits/[id]/route');
const edits = await import('../app/api/kits/[id]/edits/route');
const frames = await import('../app/api/kits/[id]/frames/route');
const frame = await import('../app/api/kits/[id]/frames/[index]/route');
const zip = await import('../app/api/kits/[id]/zip/route');
const files = await import('../app/api/kits/[id]/files/[...path]/route');
const logo = await import('../app/api/kits/[id]/logo/route');
const preview = await import('../app/api/kits/[id]/preview/route');
const render = await import('../app/api/kits/[id]/render/route');
const sign = await import('../app/api/uploads/signed/route');
const resume = await import('../app/api/uploads/signed/[id]/route');
const complete = await import('../app/api/uploads/signed/[id]/complete/route');
const brandOne = await import('../app/api/brand/[id]/route');
const researchOne = await import('../app/api/research/[id]/route');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

interface Workspace {
  readonly identity: Identity;
  readonly scope: Scope;
  readonly store: TestStore;
  readonly kitId: string;
}

let base: TestStore;
let objects: MemoryObjectStore;
let outRoot: string;
let a: Workspace;
let b: Workspace;

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

/** A workspace with its owner, signed in through its own scope, and one finished kit on disk and in the database. */
async function workspace(id: string, userId: string): Promise<Workspace> {
  const { db } = base.handle;
  await syncWorkspace(db, { id, name: id });
  const identity = await syncMember(db, {
    workspaceId: id,
    userId,
    email: `${userId}@example.com`,
    role: 'owner',
  });
  const store = storeAs(base, identity);
  const root = workspaceRoot(outRoot, id);
  const uploadDeps: SignedUploadDeps = {
    repo: await store.repo(),
    objects,
    outRoot: root,
    validate: () =>
      Promise.resolve([
        {
          kind: 'screenshot',
          format: 'png',
          width: 1920,
          height: 1080,
          durationMs: 0,
          hasAudio: false,
          sizeBytes: 10,
        },
      ]),
    partSize: 1024,
  };
  const scope: Scope = {
    identity,
    role: 'owner',
    store,
    root,
    brand: defaultBrandStore(id),
    research: defaultResearchStore(id),
    uploads: async (uploadId) => uploadRecordOf(uploadId, await store.repo()),
    uploadDeps: () => Promise.resolve(uploadDeps),
  };

  const kitId = `kit-of-${id}`;
  const outDir = join(root, kitId);
  await mkdir(join(outDir, 'steps'), { recursive: true });
  await writeFile(join(outDir, 'video-16x9-en-aaa.mp4'), 'video');
  await writeFile(join(outDir, 'frame-0.png'), PNG);
  await writeFile(join(outDir, 'logo.png'), PNG);
  await writeFile(
    join(outDir, 'steps', 'ingest.upload.json'),
    JSON.stringify({
      data: {
        assets: [{ id: 'rec', kind: 'recording' }],
        frames: [
          { assetId: 'rec', atMs: 0, path: join(outDir, 'frame-0.png'), width: 1, height: 1 },
        ],
      },
    }),
  );
  const selection = {
    videoRatios: ['16:9'],
    carousel: false,
    gif: false,
    imageCardRatios: [],
    copyPlatforms: [],
    changelog: false,
    newsletter: false,
    locales: ['en'],
  };
  const repo = await store.repo();
  await repo.saveKit({
    id: kitId,
    state: 'done',
    outDir,
    input: { kitId, outDir, uploads: [], selection, updateFile: join(outDir, 'update.md') },
    report: {
      brief: {
        audience: 'existing_users',
        claim: `The claim of ${id}`,
        cta: { label: 'Try it' },
        hooks: {},
        userProvidedFacts: [],
        flags: [],
      },
      briefVersion: 1,
      selection,
      template: 'feature-drop',
      mode: 'standard',
      transitions: 'default',
      brandKit: { colors: ['#112233'], logoUrl: `file:///${outDir.replace(/\\/g, '/')}/logo.png` },
      cost: { usd: { total: 0 } },
      files: ['video-16x9-en-aaa.mp4'],
      flags: [],
      skipped: [],
    },
    files: ['video-16x9-en-aaa.mp4'],
    produced: ['video-16x9-en-aaa.mp4'],
    startedAt: new Date('2026-11-11T09:00:00.000Z'),
  });
  await repo.saveOutputVersion(kitId, {
    number: 1,
    label: { kind: 'created' },
    state: 'done',
    files: ['video-16x9-en-aaa.mp4'],
    createdAt: new Date('2026-11-11T09:05:00.000Z'),
  });
  await repo.saveBriefVersions(kitId, [
    {
      version: 1,
      source: 'generated',
      createdAt: '2026-11-11T09:01:00.000Z',
      brief: {
        audience: 'existing_users',
        claim: `The claim of ${id}`,
        cta: { label: 'Try it' },
        hooks: {},
        userProvidedFacts: [],
        flags: [],
      },
      editDistance: 0,
    },
  ]);
  return { identity, scope, store, kitId };
}

const signIn = (who: Workspace): void => {
  session.scope = who.scope;
};

const get = (url = 'http://localhost/x') => new Request(url);
const post = (body: unknown) =>
  new Request('http://localhost/x', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
const of = (id: string) => ({ params: Promise.resolve({ id }) });

/** Starts a signed upload as whoever is signed in, with its first part stored. */
async function startUpload(bytes: number): Promise<SignedUpload> {
  const response = await sign.POST(
    post({ kind: 'screenshot', name: 'shot.png', contentType: 'image/png', bytes }),
  );
  expect(response.status).toBe(201);
  const signed = (await response.json()) as SignedUpload;
  objects.put(signed.parts[0]?.url ?? '', new Uint8Array(Math.min(bytes, 1024)));
  return signed;
}

beforeEach(async () => {
  base = await testStore();
  objects = memoryObjectStore();
  outRoot = await mkdtemp(join(tmpdir(), 'shipreel-isolation-'));
  a = await workspace('org_a', 'user_a');
  b = await workspace('org_b', 'user_b');
});

afterEach(async () => {
  await closeStores();
});

describe("another workspace's kit (PRD F-11)", () => {
  /** Every read and write of B's kit, as the pages call them. */
  const calls = (kitId: string): Record<string, () => Promise<Response>> => ({
    kit: () => kit.GET(get(), of(kitId)),
    frames: () => frames.GET(get(), of(kitId)),
    frame: () => frame.GET(get(), { params: Promise.resolve({ id: kitId, index: '0' }) }),
    zip: () => zip.GET(get('http://localhost/x?version=v1'), of(kitId)),
    file: () =>
      files.GET(get(), { params: Promise.resolve({ id: kitId, path: ['video-16x9-en-aaa.mp4'] }) }),
    logo: () => logo.GET(get(), of(kitId)),
    edits: () => edits.POST(post({ transitions: 'fewer' }), of(kitId)),
  });

  it('is not found by a user of workspace A: kit, frames, zip, files, logo and edits answer 404', async () => {
    signIn(a);
    for (const [name, call] of Object.entries(calls(b.kitId))) {
      expect((await call()).status, name).toBe(404);
    }
    // The 20 s preview and Render now find no open preview of it either.
    expect((await preview.POST(post({ edits: {} }), of(b.kitId))).status).toBe(409);
    expect((await render.POST(post({}), of(b.kitId))).status).toBe(409);
    // Nothing of B's kit was touched: no edit record, still one version.
    const { db } = base.handle;
    expect((await db.select().from(kits)).find((row) => row.id === b.kitId)?.edits).toEqual([]);
    expect(
      (await db.select().from(outputVersions)).filter((row) => row.kitId === b.kitId),
    ).toHaveLength(1);
  });

  it('is read by its own workspace, and stays unreadable to A afterwards (nothing leaks through memory)', async () => {
    signIn(b);
    const reads = calls(b.kitId);
    for (const name of ['kit', 'frames', 'frame', 'zip', 'file', 'logo']) {
      expect((await reads[name]?.())?.status, name).toBe(200);
    }
    const snapshot = (await (await kit.GET(get(), of(b.kitId))).json()) as {
      brief: { claim: string };
    };
    expect(snapshot.brief.claim).toBe('The claim of org_b');

    // B's kit is now live in B's memory; A still finds nothing, and A's own kit is A's.
    signIn(a);
    for (const [name, call] of Object.entries(calls(b.kitId))) {
      expect((await call()).status, name).toBe(404);
    }
    const own = (await (await kit.GET(get(), of(a.kitId))).json()) as { brief: { claim: string } };
    expect(own.brief.claim).toBe('The claim of org_a');
  });

  it("an upload of workspace B cannot be resumed, completed or attached by A; A's own goes into A's prefix", async () => {
    signIn(b);
    const theirs = await startUpload(1500);
    signIn(a);
    expect((await resume.GET(get(), of(theirs.id))).status).toBe(404);
    expect((await complete.POST(post({}), of(theirs.id))).status).toBe(404);
    expect(await a.scope.uploads(theirs.id)).toBeUndefined();

    const mine = await startUpload(10);
    expect((await complete.POST(post({}), of(mine.id))).status).toBe(200);
    expect([...objects.objects.keys()]).toEqual([`uploads/org_a/${mine.id}/shot.png`]);
    expect((await a.scope.uploads(mine.id))?.path).toBe(
      join(workspaceRoot(outRoot, 'org_a'), 'uploads', mine.id, 'shot.png'),
    );
    // B still resumes its own.
    signIn(b);
    expect((await resume.GET(get(), of(theirs.id))).status).toBe(200);
  });

  it('website captures and research runs are per workspace too', async () => {
    b.scope.brand.set('brand-1', {
      id: 'brand-1',
      url: 'https://b.example',
      state: 'captured',
      colors: [],
    });
    signIn(a);
    expect((await brandOne.GET(get(), of('brand-1'))).status).toBe(404);
    expect((await researchOne.GET(get(), of('research-1'))).status).toBe(404);
    signIn(b);
    expect((await brandOne.GET(get(), of('brand-1'))).status).toBe(200);
  });
});

describe('deleting a workspace (S7-W5 C4, PRD F-11, F-13)', () => {
  it('leaves no row, no object, no open upload and no local folder of it, and the other workspace whole', async () => {
    // A: a finished upload (an object and a local copy) and one still open; B: one finished upload.
    signIn(a);
    const done = await startUpload(10);
    expect((await complete.POST(post({}), of(done.id))).status).toBe(200);
    await startUpload(1500);
    signIn(b);
    const kept = await startUpload(10);
    expect((await complete.POST(post({}), of(kept.id))).status).toBe(200);
    expect(objects.openUploads()).toHaveLength(1);

    const forgotten: string[] = [];
    const log: string[] = [];
    const { db } = base.handle;
    const result = await deleteWorkspaceData('org_a', {
      db,
      deleteRows: deleteWorkspaceRows,
      objects,
      outRoot,
      forget: (id) => forgotten.push(id),
      log: (line) => log.push(line),
    });
    expect(result).toEqual({ workspaceId: 'org_a', objects: 1, rows: true });
    expect(forgotten).toEqual(['org_a']);
    expect(log).toEqual(['Deleted workspace org_a: 1 objects, its local folder and its rows.']);

    // No rows.
    expect((await db.select().from(workspaces)).map((row) => row.id).sort()).toEqual([
      'org_b',
      'ws_dev',
    ]);
    for (const table of [members, kits, assets, briefs, outputVersions]) {
      expect((await db.select().from(table)).filter((row) => row.workspaceId === 'org_a')).toEqual(
        [],
      );
    }
    // No objects, no open uploads.
    expect([...objects.objects.keys()]).toEqual([`uploads/org_b/${kept.id}/shot.png`]);
    expect(objects.openUploads()).toEqual([]);
    // No local folder (kit folders and upload copies were inside it).
    expect(await exists(workspaceRoot(outRoot, 'org_a'))).toBe(false);

    // B is whole: rows, object, files, and its kit still opens.
    expect(
      (await db.select().from(kits)).filter((row) => row.workspaceId === 'org_b'),
    ).toHaveLength(1);
    expect(
      (await db.select().from(assets)).filter((row) => row.workspaceId === 'org_b'),
    ).toHaveLength(1);
    expect(await exists(join(workspaceRoot(outRoot, 'org_b'), b.kitId, 'frame-0.png'))).toBe(true);
    signIn(b);
    expect((await kit.GET(get(), of(b.kitId))).status).toBe(200);

    // Deleting again finds nothing left and says so.
    expect(
      await deleteWorkspaceData('org_a', {
        db,
        deleteRows: deleteWorkspaceRows,
        objects,
        outRoot,
        forget: () => undefined,
      }),
    ).toEqual({ workspaceId: 'org_a', objects: 0, rows: false });
  });

  it('never deletes the local dev workspace, and never an empty prefix', async () => {
    const { db } = base.handle;
    await expect(
      deleteWorkspaceData('ws_dev', {
        db,
        deleteRows: deleteWorkspaceRows,
        objects,
        outRoot,
        forget: () => undefined,
      }),
    ).rejects.toThrow('never deleted');
    await expect(objects.removePrefix('')).rejects.toThrow('prefix is empty');
    expect(await exists(outRoot)).toBe(true);
  });
});
