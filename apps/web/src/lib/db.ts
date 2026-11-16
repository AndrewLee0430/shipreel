import type * as DbApi from '@shipreel/db';
import type { Db, Identity, Repo } from '@shipreel/db';

import { LOCAL_IDENTITY } from './local';

// The dev server's database (S7-W3): the docker compose Postgres at DATABASE_URL, opened once per process, with the
// W1 dev workspace ensured on first use (`pnpm db:migrate` applies the tables first). Every row is scoped to the acting
// identity (S7-W5): the signed-in user's workspace on the UX4 pages, the dev workspace for the UX3 founder tool. Like
// the pipeline packages, @shipreel/db (node-postgres, PGlite) is loaded by Node at runtime rather than bundled by Next.

export interface AppDb {
  readonly db: Db;
  /** The package itself, loaded at runtime. */
  readonly api: typeof DbApi;
}

const KEY = '__shipreelDb';
const holder = globalThis as typeof globalThis & { [KEY]?: Promise<AppDb> };

async function open(): Promise<AppDb> {
  const [api, config] = await Promise.all([
    import(/* turbopackIgnore: true */ /* webpackIgnore: true */ '@shipreel/db'),
    import(/* turbopackIgnore: true */ /* webpackIgnore: true */ '@shipreel/config'),
  ]);
  const handle = api.openPostgres(config.loadConfig(['database']).database.url);
  await api.seedDev(handle.db);
  return { db: handle.db, api };
}

/** The database; a failed open (Postgres down) is tried again on the next call. */
export function appDb(): Promise<AppDb> {
  holder[KEY] ??= open().catch((error: unknown) => {
    Reflect.deleteProperty(holder, KEY);
    throw error;
  });
  return holder[KEY];
}

/** The repository of one acting identity; the local dev workspace unless a signed-in one is given. */
export async function appRepo(identity: Identity = LOCAL_IDENTITY): Promise<Repo> {
  const { db, api } = await appDb();
  return api.repoFor(db, identity);
}
