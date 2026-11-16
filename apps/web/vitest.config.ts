import { resolve } from 'node:path';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Job tests replay recorded LLM calls (MOCK_LLM) and run real ffmpeg ingest with fake renderers (node). Component
// tests (`*.dom.test.tsx`) opt into jsdom with a `@vitest-environment jsdom` pragma. `src/e2e.test.ts` drives the real
// dev server with Playwright and is excluded from `test:unit`. `@/` is the tsconfig path alias the shadcn/ui
// components (UX4) import through.
export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@': resolve(import.meta.dirname, 'src') } },
  test: {
    testTimeout: 300_000,
    hookTimeout: 300_000,
  },
});
