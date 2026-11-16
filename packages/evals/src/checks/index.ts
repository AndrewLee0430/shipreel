import { A01 } from './a01-claims.js';
import { A02 } from './a02-pii.js';
import { A03 } from './a03-length.js';
import { A04 } from './a04-safe-area.js';
import { A05 } from './a05-overlap.js';
import { A06 } from './a06-contrast.js';
import { A07 } from './a07-footage-start.js';
import { A08 } from './a08-duration.js';
import { A09 } from './a09-reading-speed.js';
import { A10 } from './a10-wording.js';
import { A11 } from './a11-hooks.js';
import { A12 } from './a12-render.js';
import { A13 } from './a13-gif.js';
import { A14 } from './a14-instagram.js';
import { A15 } from './a15-reference-leak.js';
import { A16 } from './a16-blocked.js';
import { A17 } from './a17-kinetic.js';
import { A18 } from './a18-router.js';
import { A19 } from './a19-angles.js';
import type { Check, CheckContext, CheckResult } from './types.js';

export * from './types.js';
export { changelogTitle } from './a03-length.js';
export { kitLayoutIssues } from './layout.js';
export { videoStoryboard } from './timing.js';

/** EVALS §5.1 in order. A02 (no OCR) and A11 (no embeddings) report n/a in v0. */
export const CHECKS: readonly Check[] = [
  A01,
  A02,
  A03,
  A04,
  A05,
  A06,
  A07,
  A08,
  A09,
  A10,
  A11,
  A12,
  A13,
  A14,
  A15,
  A16,
  A17,
  A18,
  A19,
];

/** Runs every check; a check that throws is a failure with its error, never a crash of the run. */
export async function runChecks(context: CheckContext): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const check of CHECKS) {
    try {
      const outcome = await check.run(context);
      results.push({ id: check.id, title: check.title, safety: check.safety, ...outcome });
    } catch (error) {
      results.push({
        id: check.id,
        title: check.title,
        safety: check.safety,
        status: 'fail',
        details: [`check error: ${error instanceof Error ? error.message : String(error)}`],
      });
    }
  }
  return results;
}
