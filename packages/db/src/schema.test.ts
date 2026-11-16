import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';

import type { DbHandle } from './client.js';
import { openPglite } from './client.js';
import { kits, members, workspaces } from './schema.js';
import { DEV_IDENTITY, DEV_MEMBER_ID, DEV_WORKSPACE_ID, seedDev } from './seed.js';

// The S7 tables on PGlite (no Docker, W3): the migrations apply to an empty database (and again, as a no-op), every
// table but `workspaces` scopes its rows by a required `workspace_id`, the dev seed is idempotent, and the foreign keys
// hold.

const open: DbHandle[] = [];

async function fresh(): Promise<DbHandle> {
  const handle = openPglite();
  open.push(handle);
  await handle.migrate();
  return handle;
}

afterEach(async () => {
  await Promise.all(open.splice(0).map((handle) => handle.close()));
});

/** Rows of a raw query (node-postgres and PGlite both answer {rows}). */
const rowsOf = <T>(result: unknown): T[] => (result as { rows: T[] }).rows;

const TABLES = ['assets', 'briefs', 'kits', 'members', 'output_versions', 'workspaces'];

describe('packages/db schema (PGlite)', () => {
  it('applies the migrations to an empty database, and again as a no-op', async () => {
    const handle = await fresh();
    await handle.migrate();
    const tables = await handle.db.execute(
      sql`select table_name from information_schema.tables where table_schema = 'public' order by table_name`,
    );
    expect(rowsOf<{ table_name: string }>(tables).map((row) => row.table_name)).toEqual(TABLES);
  });

  it('scopes every row by a required workspace_id', async () => {
    const handle = await fresh();
    const columns = await handle.db.execute(
      sql`select table_name, is_nullable from information_schema.columns
          where table_schema = 'public' and column_name = 'workspace_id' order by table_name`,
    );
    expect(rowsOf(columns)).toEqual(
      TABLES.filter((table) => table !== 'workspaces').map((table) => ({
        table_name: table,
        is_nullable: 'NO',
      })),
    );
  });

  it('seeds one dev workspace and owner, idempotently', async () => {
    const handle = await fresh();
    await seedDev(handle.db);
    await seedDev(handle.db);
    expect(await handle.db.select().from(workspaces)).toMatchObject([
      { id: DEV_WORKSPACE_ID, name: 'Dev workspace' },
    ]);
    expect(await handle.db.select().from(members)).toMatchObject([
      { id: DEV_MEMBER_ID, workspaceId: DEV_WORKSPACE_ID, userId: 'user_dev', role: 'owner' },
    ]);
    expect(DEV_IDENTITY).toEqual({ workspaceId: DEV_WORKSPACE_ID, memberId: DEV_MEMBER_ID });
  });

  it('refuses a kit outside a known workspace or member', async () => {
    const handle = await fresh();
    await seedDev(handle.db);
    const kit = {
      id: 'kit-1',
      workspaceId: DEV_WORKSPACE_ID,
      createdBy: DEV_MEMBER_ID,
      state: 'running' as const,
      outDir: '/tmp/kit-1',
      input: {},
      startedAt: new Date(),
    };
    await handle.db.insert(kits).values(kit);
    await expect(
      handle.db.insert(kits).values({ ...kit, id: 'kit-2', workspaceId: 'ws_other' }),
    ).rejects.toThrow();
    await expect(
      handle.db.insert(kits).values({ ...kit, id: 'kit-3', createdBy: 'mem_other' }),
    ).rejects.toThrow();
  });
});
