import type { DbHandle, Identity } from '@shipreel/db';
import { DEV_IDENTITY, openPglite, repoFor, seedDev } from '@shipreel/db';

import type { JobDeps, JobStore } from './jobs';

// Job stores for tests (S7-W3, W3): the kit tables on PGlite, Postgres in the test process, migrated and seeded, so
// no test needs Docker. Test files close them after each test (`closeStores`). Never imported by the app.

export interface TestStore extends JobStore {
  readonly handle: DbHandle;
}

const open: DbHandle[] = [];

/** A fresh database and an empty memory; `deps` serves kits read back from the database. */
export async function testStore(deps?: JobDeps): Promise<TestStore> {
  const handle = openPglite();
  open.push(handle);
  await handle.migrate();
  await seedDev(handle.db);
  const repo = repoFor(handle.db, DEV_IDENTITY);
  return {
    jobs: new Map(),
    repo: () => Promise.resolve(repo),
    restoreDeps: () =>
      deps === undefined
        ? Promise.reject(new Error('This test store restores no deps.'))
        : Promise.resolve(deps),
    handle,
  };
}

/** The same database as another acting identity (S7-W5): its own repo and its own live runs. */
export function storeAs(store: TestStore, identity: Identity, deps?: JobDeps): TestStore {
  const repo = repoFor(store.handle.db, identity);
  return {
    ...store,
    jobs: new Map(),
    repo: () => Promise.resolve(repo),
    ...(deps === undefined ? {} : { restoreDeps: () => Promise.resolve(deps) }),
  };
}

/** The same database with nothing in memory: what a dev-server restart leaves. */
export function restarted(store: TestStore, deps?: JobDeps): TestStore {
  return {
    ...store,
    jobs: new Map(),
    ...(deps === undefined ? {} : { restoreDeps: () => Promise.resolve(deps) }),
  };
}

export async function closeStores(): Promise<void> {
  await Promise.all(open.splice(0).map((handle) => handle.close().catch(() => undefined)));
}
