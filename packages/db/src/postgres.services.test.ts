import { loadConfig } from '@shipreel/config';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';

import { openPostgres } from './client.js';
import { kits, members, workspaces } from './schema.js';
import { DEV_IDENTITY, seedDev } from './seed.js';

// `pnpm test:services` (docker compose up -d first): the same migrations and seed on the real Postgres at DATABASE_URL,
// twice, and a kit row written and read back. Leaves the dev workspace in place and removes its test kit.

const handle = openPostgres(loadConfig(['database']).database.url);

afterAll(async () => {
  await handle.db.delete(kits).where(eq(kits.id, 'services-test-kit'));
  await handle.close();
});

describe('packages/db on the docker compose Postgres', () => {
  it('migrates and seeds twice without changes, then stores a kit', async () => {
    await handle.migrate();
    await handle.migrate();
    await seedDev(handle.db);
    await seedDev(handle.db);
    const [workspace] = await handle.db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, DEV_IDENTITY.workspaceId));
    expect(workspace?.name).toBe('Dev workspace');
    expect(
      await handle.db.select().from(members).where(eq(members.id, DEV_IDENTITY.memberId)),
    ).toHaveLength(1);
    await handle.db.delete(kits).where(eq(kits.id, 'services-test-kit'));
    await handle.db.insert(kits).values({
      id: 'services-test-kit',
      workspaceId: DEV_IDENTITY.workspaceId,
      createdBy: DEV_IDENTITY.memberId,
      state: 'done',
      outDir: '/tmp/services-test-kit',
      input: { kitId: 'services-test-kit' },
      files: ['video-16x9-en-a.mp4'],
      startedAt: new Date(),
    });
    const [kit] = await handle.db.select().from(kits).where(eq(kits.id, 'services-test-kit'));
    expect(kit?.files).toEqual(['video-16x9-en-a.mp4']);
  });
});
