#!/usr/bin/env node
import process from 'node:process';

import { baselineDir, runGolden } from './golden.js';

// `pnpm baselines [--update-baselines]` (BACKLOG T6): renders the 9 golden stills and compares them with this
// platform's baselines; `--update-baselines` replaces the baselines instead (only when a task says so).

const args = process.argv.slice(2);
const unknown = args.filter((arg) => arg !== '--update-baselines');
if (unknown.length > 0) {
  process.stdout.write(
    `Unknown argument(s): ${unknown.join(' ')}\nUsage: pnpm baselines [--update-baselines]\n`,
  );
  process.exit(2);
}
const update = args.includes('--update-baselines');
const run = await runGolden({ update });
const out = (line: string): void => {
  process.stdout.write(`${line}\n`);
};
if (!update && !run.compared) {
  out(
    `No baselines for ${run.platform} in ${baselineDir(run.platform)}. Create them with --update-baselines.`,
  );
  process.exit(0);
}
let failed = 0;
for (const result of run.results) {
  const name = result.golden.file;
  if (result.updated) {
    out(`  updated ${name}`);
  } else if (result.compare?.pass === true) {
    out(`  ok      ${name}`);
  } else {
    failed += 1;
    const compare = result.compare;
    out(
      `  FAIL    ${name}: ${compare?.sameSize === false ? 'size differs' : `${String(compare?.diffPixels ?? -1)} px differ (max channel delta ${String(compare?.maxChannelDelta ?? 0)})`}${compare?.diffPath === undefined ? '' : ` → ${compare.diffPath}`}`,
    );
  }
}
out(
  `${update ? 'Baselines written' : 'Compared'} for ${run.platform}: ${String(run.results.length)} stills, baselines ${(run.baselineBytes / 1024).toFixed(0)} KB.`,
);
process.exitCode = failed > 0 ? 1 : 0;
