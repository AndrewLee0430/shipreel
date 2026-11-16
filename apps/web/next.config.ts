import type { NextConfig } from 'next';

// The pipeline packages are loaded at runtime through `src/lib/pipeline.ts` (workspace packages are otherwise
// bundled even when listed here); their native dependencies stay external too.
const config: NextConfig = {
  serverExternalPackages: ['@remotion/bundler', '@remotion/renderer', 'playwright', 'sharp'],
  // Next 16 blocks dev resources (the HMR socket) for any host but localhost, and without them the page never
  // hydrates: opened as http://127.0.0.1:3000 every button is dead. Allow the loopback address too.
  allowedDevOrigins: ['127.0.0.1'],
};

export default config;
