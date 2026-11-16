import { defineConfig } from 'vitest/config';

// Unit tests run on PGlite (no Docker, W3). `*.services.test.ts` need the docker compose Postgres and run only through
// `pnpm test:services` (vitest.services.config.ts).
export default defineConfig({
  test: {
    // PGlite starts Postgres in WebAssembly and migrates it per test: seconds on a loaded laptop.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    exclude: ['**/node_modules/**', '**/dist/**', 'src/**/*.services.test.ts'],
  },
});
