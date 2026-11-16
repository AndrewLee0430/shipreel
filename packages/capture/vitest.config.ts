import { defineConfig } from 'vitest/config';

// ffmpeg-backed tests encode real video; give them room on slower machines.
export default defineConfig({
  test: {
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
