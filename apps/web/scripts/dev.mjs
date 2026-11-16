// `pnpm dev` for apps/web: loads the repo-root .env (the same file the CLI reads) into this process, then runs
// `next dev`. Next re-spawns itself and forwards node flags through NODE_OPTIONS, where --env-file is not allowed,
// so the file is loaded here instead of on the command line.
// S7-W5: the Clerk keys are checked here through packages/config (a missing one stops the start, named), and the
// publishable key is handed to Clerk's SDK under the name it reads in the browser bundle. The SDK reads
// CLERK_SECRET_KEY itself. Clerk's keyless mode (temporary keys from Clerk's servers when none are set) is off: this
// app never creates external resources by itself.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import { loadConfig } from '@shipreel/config';

const env = resolve(import.meta.dirname, '../../../.env');
if (existsSync(env)) {
  process.loadEnvFile(env);
}
let auth;
try {
  ({ auth } = loadConfig(['auth']));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
const next = resolve(import.meta.dirname, '../node_modules/next/dist/bin/next');
const args = process.argv.slice(2).filter((arg, index) => !(index === 0 && arg === '--'));
const child = spawn(process.execPath, [next, 'dev', ...args], {
  stdio: 'inherit',
  env: {
    // eslint-disable-next-line no-restricted-properties -- the dev server inherits this process's environment
    ...process.env,
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: auth.clerkPublishableKey,
    NEXT_PUBLIC_CLERK_KEYLESS_DISABLED: 'true',
  },
});
child.on('exit', (code) => {
  process.exit(code ?? 1);
});
