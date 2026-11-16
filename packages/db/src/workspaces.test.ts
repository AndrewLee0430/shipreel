import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';

import { createAsset } from './assets.js';
import type { DbHandle } from './client.js';
import { openPglite } from './client.js';
import { loadKit, saveBriefVersions, saveKit, saveOutputVersion } from './kits.js';
import { assets, briefs, kits, members, outputVersions, workspaces } from './schema.js';
import {
  deleteWorkspaceRows,
  loadMember,
  removeMember,
  syncMember,
  syncWorkspace,
  workspaceIdsOfUser,
} from './workspaces.js';

// Workspaces and members in step with Clerk (S7-W5) on PGlite: a workspace and a membership are written once and
// updated in place, a member who leaves keeps their kits in the workspace, and deleting a workspace leaves no row of
// it while another workspace keeps all of its own.

const open: DbHandle[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((handle) => handle.close()));
});

async function fresh(): Promise<DbHandle> {
  const handle = openPglite();
  open.push(handle);
  await handle.migrate();
  return handle;
}

const kit = (id: string) => ({
  id,
  state: 'done' as const,
  outDir: `/out/${id}`,
  input: {},
  startedAt: new Date('2026-11-11T09:00:00.000Z'),
});

async function workspaceWithKit(handle: DbHandle, workspaceId: string, userId: string) {
  await syncWorkspace(handle.db, { id: workspaceId, name: `${workspaceId} name` });
  const identity = await syncMember(handle.db, {
    workspaceId,
    userId,
    email: `${userId}@example.com`,
    role: 'owner',
  });
  await saveKit(handle.db, identity, kit(`kit-${workspaceId}`));
  await saveOutputVersion(handle.db, identity, `kit-${workspaceId}`, {
    number: 1,
    label: { kind: 'created' },
    state: 'done',
    files: ['video.mp4'],
    createdAt: new Date('2026-11-11T09:05:00.000Z'),
  });
  await saveBriefVersions(handle.db, identity, `kit-${workspaceId}`, [
    {
      version: 1,
      source: 'generated',
      createdAt: '2026-11-11T09:01:00.000Z',
      brief: {
        audience: 'existing_users',
        claim: 'Export any report to CSV',
        cta: { label: 'Try it' },
        hooks: {},
        userProvidedFacts: [],
        flags: [],
      },
      editDistance: 0,
    },
  ]);
  await createAsset(handle.db, identity, {
    id: `asset-${workspaceId}`,
    kind: 'recording',
    name: 'demo.webm',
    contentType: 'video/webm',
    bytes: 10,
    objectKey: `uploads/${workspaceId}/asset-${workspaceId}/demo.webm`,
    uploadId: 'upload-1',
    state: 'uploading',
    localPath: `/out/uploads/asset-${workspaceId}/demo.webm`,
    expiresAt: new Date('2026-12-11T09:00:00.000Z'),
  });
  return identity;
}

describe('workspaces and members (PGlite)', () => {
  it('writes a workspace and a membership once, then updates the name, the role and the email', async () => {
    const handle = await fresh();
    await syncWorkspace(handle.db, { id: 'org_a', name: "Ada's workspace" });
    const first = await syncMember(handle.db, {
      workspaceId: 'org_a',
      userId: 'user_1',
      email: 'ada@example.com',
      role: 'owner',
    });
    await syncWorkspace(handle.db, { id: 'org_a', name: 'Analytical Engines' });
    const again = await syncMember(handle.db, {
      workspaceId: 'org_a',
      userId: 'user_1',
      email: 'ada@engines.example',
      role: 'member',
    });
    expect(again).toEqual(first);
    expect(await handle.db.select().from(workspaces)).toMatchObject([
      { id: 'org_a', name: 'Analytical Engines' },
    ]);
    expect(await loadMember(handle.db, 'org_a', 'user_1')).toMatchObject({
      id: first.memberId,
      email: 'ada@engines.example',
      role: 'member',
    });
    expect(await workspaceIdsOfUser(handle.db, 'user_1')).toEqual(['org_a']);
  });

  it('keeps the kits of a member who leaves', async () => {
    const handle = await fresh();
    const identity = await workspaceWithKit(handle, 'org_a', 'user_1');
    const other = await syncMember(handle.db, {
      workspaceId: 'org_a',
      userId: 'user_2',
      email: 'b@example.com',
      role: 'member',
    });
    await removeMember(handle.db, 'org_a', 'user_1');
    expect(await loadMember(handle.db, 'org_a', 'user_1')).toBeUndefined();
    expect(await loadKit(handle.db, other, 'kit-org_a')).toMatchObject({ createdBy: null });
    expect(identity.memberId).not.toBe(other.memberId);
  });

  it('deletes every row of a workspace and no row of another', async () => {
    const handle = await fresh();
    await workspaceWithKit(handle, 'org_a', 'user_1');
    const b = await workspaceWithKit(handle, 'org_b', 'user_2');
    expect(await deleteWorkspaceRows(handle.db, 'org_a')).toBe(true);
    expect(await deleteWorkspaceRows(handle.db, 'org_a')).toBe(false);
    for (const table of [members, kits, assets, briefs, outputVersions]) {
      const left = await handle.db.select().from(table).where(eq(table.workspaceId, 'org_a'));
      expect(left).toEqual([]);
      expect(
        await handle.db.select().from(table).where(eq(table.workspaceId, 'org_b')),
      ).toHaveLength(1);
    }
    expect((await handle.db.select().from(workspaces)).map((row) => row.id)).toEqual(['org_b']);
    expect(await loadKit(handle.db, b, 'kit-org_b')).toBeDefined();
  });
});
