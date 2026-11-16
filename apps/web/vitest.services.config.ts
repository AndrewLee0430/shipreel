import { resolve } from 'node:path';

import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

// `pnpm test:services` (repo root): the web tests that need the docker compose MinIO and Postgres. They read the repo's
// .env (DATABASE_URL and R2_*, local-only defaults in .env.example) through @shipreel/config.
export default defineConfig({
  test: {
    include: ['src/**/*.services.test.ts'],
    env: loadEnv('test', resolve(import.meta.dirname, '../..'), ''),
    testTimeout: 120_000,
    fileParallelism: false,
  },
});
