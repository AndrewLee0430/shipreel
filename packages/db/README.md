# packages/db — `@shipreel/db`

Drizzle schema, SQL migrations and the dev seed for the S7 tables of ARCHITECTURE §7: `workspaces`, `members`,
`kits`, `assets`, `briefs` (one row per brief version) and `output_versions` (S7-W2 R2; not in §7 yet, BACKLOG D42).
Every row carries `workspace_id`; until Clerk (H9) the seed's dev workspace `ws_dev` and member `mem_dev` own every row
(W1). Credits (S9), jobs (S8), renders / copies (S8) and eval tables (S11) come later.

- `pnpm db:migrate` — apply the migrations in `drizzle/` to `DATABASE_URL` (docker compose Postgres on :5433).
- `pnpm db:seed` — insert the dev workspace and member (idempotent; the web app also ensures it on first use).
- `pnpm --filter @shipreel/db generate` — write a new migration after a schema change. Never edit a committed one.
- Unit tests run on PGlite in the test process (no Docker). `pnpm test:services` (repo root) runs the
  `*.services.test.ts` files against the docker compose Postgres and MinIO.
