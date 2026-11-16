import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePostgres } from 'drizzle-orm/node-postgres';
import { migrate as migratePostgres } from 'drizzle-orm/node-postgres/migrator';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import pg from 'pg';

import * as schema from './schema.js';

// Two ways to open the same schema (W3): the docker compose Postgres through node-postgres (`DATABASE_URL`, the dev
// server, `pnpm db:migrate`, `pnpm test:services`), and PGlite, Postgres compiled to WebAssembly and run in the test
// process, so unit tests need no Docker. Both apply the same SQL migrations from `packages/db/drizzle`.

export type Schema = typeof schema;
export type Db = PgDatabase<PgQueryResultHKT, Schema>;

export interface DbHandle {
  readonly db: Db;
  readonly kind: 'postgres' | 'pglite';
  /** Applies every migration not applied yet. */
  readonly migrate: () => Promise<void>;
  readonly close: () => Promise<void>;
}

/** The SQL migrations (drizzle-kit output), next to `src/` and `dist/`. */
export const MIGRATIONS_DIR = fileURLToPath(new URL('../drizzle', import.meta.url));

/** The docker compose Postgres (or any Postgres) at `url`. */
export function openPostgres(url: string): DbHandle {
  const pool = new pg.Pool({ connectionString: url, max: 5 });
  const db = drizzlePostgres({ client: pool, schema });
  return {
    db,
    kind: 'postgres',
    migrate: () => migratePostgres(db, { migrationsFolder: MIGRATIONS_DIR }),
    close: () => pool.end(),
  };
}

/** An in-process Postgres: in memory without `dataDir` (unit tests), else kept in that folder. */
export function openPglite(dataDir?: string): DbHandle {
  const client = dataDir === undefined ? new PGlite() : new PGlite(dataDir);
  const db = drizzlePglite({ client, schema });
  return {
    db,
    kind: 'pglite',
    migrate: () => migratePglite(db, { migrationsFolder: MIGRATIONS_DIR }),
    close: () => client.close(),
  };
}
