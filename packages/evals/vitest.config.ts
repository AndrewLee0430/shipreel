import { defineConfig } from 'vitest/config';

// The runner tests drive the kit pipeline with fake LLM and render deps; ingest runs real ffmpeg.
export default defineConfig({
  test: {
    testTimeout: 300_000,
    hookTimeout: 300_000,
  },
});
