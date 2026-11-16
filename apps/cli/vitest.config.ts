import { defineConfig } from 'vitest/config';

// The kit tests run real ffmpeg ingest and replayed LLM calls; one renders a GIF.
export default defineConfig({
  test: {
    testTimeout: 300_000,
    hookTimeout: 300_000,
  },
});
