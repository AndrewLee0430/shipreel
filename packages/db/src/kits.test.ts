import type { BriefVersion } from '@shipreel/schema';
import { afterEach, describe, expect, it } from 'vitest';

import type { DbHandle } from './client.js';
import { openPglite } from './client.js';
import {
  loadBriefVersions,
  loadKit,
  loadOutputVersions,
  saveBriefVersions,
  saveKit,
  saveOutputVersion,
} from './kits.js';
import { members, workspaces } from './schema.js';
import { DEV_IDENTITY, seedDev } from './seed.js';

// The kit repository on PGlite: a kit written through and read back, brief versions added once each, output versions
// upserted by number, and nothing of one workspace visible from another.

const open: DbHandle[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((handle) => handle.close()));
});

async function seeded(): Promise<DbHandle> {
  const handle = openPglite();
  open.push(handle);
  await handle.migrate();
  await seedDev(handle.db);
  return handle;
}

const version = (n: number): BriefVersion => ({
  version: n,
  source: n === 1 ? 'generated' : 'results',
  createdAt: '2026-11-09T10:00:00.000Z',
  brief: {
    audience: 'existing_users',
    claim: n === 1 ? 'Export any report to CSV' : 'Every report exports to CSV',
    cta: { label: 'Try it' },
    hooks: {},
    userProvidedFacts: [],
    flags: [],
  },
  editDistance: n === 1 ? 0 : 0.2,
  ...(n === 1
    ? {
        angle: {
          source: 'research-1#1',
          claim: 'c',
          hook: 'h',
          tone: 't',
          claimUse: 'verbatim' as const,
        },
      }
    : {}),
});

describe('kit repository (PGlite)', () => {
  it('stores a kit, its brief versions and its output versions in its workspace only', async () => {
    const { db } = await seeded();
    const kit = {
      id: 'kit-1',
      state: 'running' as const,
      outDir: '/tmp/kit-1',
      input: { kitId: 'kit-1' },
      startedAt: new Date('2026-11-09T10:00:00Z'),
    };
    await saveKit(db, DEV_IDENTITY, kit);
    await saveKit(db, DEV_IDENTITY, {
      ...kit,
      state: 'done',
      files: ['video-16x9-en-a.mp4'],
      spentUsd: 0.05,
    });
    expect(await loadKit(db, DEV_IDENTITY, 'kit-1')).toMatchObject({
      workspaceId: 'ws_dev',
      createdBy: 'mem_dev',
      state: 'done',
      files: ['video-16x9-en-a.mp4'],
      spentUsd: 0.05,
      startedAt: kit.startedAt,
    });

    await saveBriefVersions(db, DEV_IDENTITY, 'kit-1', [version(1)]);
    await saveBriefVersions(db, DEV_IDENTITY, 'kit-1', [version(1), version(2)]);
    expect(await loadBriefVersions(db, DEV_IDENTITY, 'kit-1')).toEqual([version(1), version(2)]);

    await saveOutputVersion(db, DEV_IDENTITY, 'kit-1', {
      number: 1,
      label: { kind: 'created' },
      state: 'done',
      files: ['video-16x9-en-a.mp4'],
      createdAt: new Date(),
    });
    await saveOutputVersion(db, DEV_IDENTITY, 'kit-1', {
      number: 2,
      label: { kind: 'masks', boxes: 1 },
      state: 'running',
      files: ['video-16x9-en-a.mp4'],
      editId: 'edit-1',
      createdAt: new Date(),
    });
    await saveOutputVersion(db, DEV_IDENTITY, 'kit-1', {
      number: 2,
      label: { kind: 'masks', boxes: 1 },
      state: 'done',
      files: ['video-16x9-en-b.mp4'],
      editId: 'edit-1',
      createdAt: new Date(),
    });
    expect(
      (await loadOutputVersions(db, DEV_IDENTITY, 'kit-1')).map((row) => [
        row.number,
        row.state,
        row.files,
      ]),
    ).toEqual([
      [1, 'done', ['video-16x9-en-a.mp4']],
      [2, 'done', ['video-16x9-en-b.mp4']],
    ]);

    // Another workspace sees none of it, and cannot overwrite it.
    await db.insert(workspaces).values({ id: 'ws_other', name: 'Other' });
    await db.insert(members).values({
      id: 'mem_other',
      workspaceId: 'ws_other',
      userId: 'u2',
      email: 'o@x',
      role: 'owner',
    });
    const other = { workspaceId: 'ws_other', memberId: 'mem_other' };
    expect(await loadKit(db, other, 'kit-1')).toBeUndefined();
    expect(await loadBriefVersions(db, other, 'kit-1')).toEqual([]);
    expect(await loadOutputVersions(db, other, 'kit-1')).toEqual([]);
    await expect(saveKit(db, other, { ...kit, state: 'failed' })).rejects.toThrow(
      'The kit id kit-1 is taken',
    );
    expect((await loadKit(db, DEV_IDENTITY, 'kit-1'))?.state).toBe('done');
  });
});
