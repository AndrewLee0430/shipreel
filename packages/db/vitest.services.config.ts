import { resolve } from 'node:path';

import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

// `pnpm test:services`: the tests that need the docker compose services (Postgres; MinIO in apps/web). They read the
// repo's .env (DATABASE_URL and the R2_* names, local-only defaults in .env.example) through @shipreel/config.
export default defineConfig({
  test: {
    include: ['src/**/*.services.test.ts'],
    env: loadEnv('test', resolve(import.meta.dirname, '../..'), ''),
    testTimeout: 60_000,
    fileParallelism: false,
  },
});
