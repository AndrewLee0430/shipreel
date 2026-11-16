import { defineConfig } from 'vitest/config';

// Bundling with webpack and rendering in Chrome Headless Shell take minutes, not seconds.
export default defineConfig({
  test: {
    testTimeout: 300_000,
    hookTimeout: 300_000,
  },
});
