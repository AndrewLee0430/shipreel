#!/usr/bin/env node
import process from 'node:process';

import { main } from './cli.js';

// Entry point of `pnpm cli` (root script: build, then node --env-file-if-exists=.env apps/cli/dist/main.js); the
// commands live in cli.ts. With --json (T42) stdout belongs to the one JSON document: anything a library prints there
// (console.log, progress lines) is sent to stderr, and only the result itself reaches stdout.

const argv = process.argv.slice(2);
if (argv.includes('--json')) {
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = process.stderr.write.bind(process.stderr);
  process.exitCode = await main(argv, {
    stdout: (text) => {
      write(text);
    },
    stderr: (text) => {
      process.stderr.write(text);
    },
  });
} else {
  process.exitCode = await main(argv);
}
