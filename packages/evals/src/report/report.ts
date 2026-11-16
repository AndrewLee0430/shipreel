import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { loadArtifacts } from '../artifacts.js';
import { tagCoverage } from '../case.js';
import { loadCase } from '../case.js';
import type { CheckResult } from '../checks/types.js';
import { CHECKS } from '../checks/index.js';
import { JUDGE_IDS, JUDGE_TITLES } from '../judges/index.js';
import type { MetricId } from '../metrics/index.js';
import { METRIC_TITLES } from '../metrics/index.js';
import type { CaseResult, RunManifest } from '../runner/types.js';
import { pairwiseSection, winRate } from './pairwise.js';

export { winRate };

// report.md (EVALS §7.3): per-layer pass rates against a baseline run, the safety block, the ship gates (§7.2), tag
// coverage (§4.2), cost and time per case, failures with evidence and every judge verdict with its reason.

export interface ReportRun {
  readonly manifest: RunManifest;
  readonly results: readonly CaseResult[];
}

/** One pairwise review saved by `pnpm eval review <baseline> <candidate>` (EVALS §5.4). */
export interface PairwiseReview {
  readonly baseline: string;
  readonly candidate: string;
  readonly savedAt: string;
  readonly choices: readonly {
    readonly caseId: string;
    readonly winner: 'baseline' | 'candidate' | 'tie';
    readonly reasons?: readonly string[];
    readonly note?: string;
  }[];
}

export const reviewFile = (baseline: string): string => `review-${baseline}.json`;

/** Reviews saved in a run's folder where it is the candidate, by baseline name (T21: every one is reported). */
export async function readReviews(runDir: string): Promise<PairwiseReview[]> {
  let names: string[];
  try {
    names = await readdir(runDir);
  } catch {
    return [];
  }
  const reviews: PairwiseReview[] = [];
  for (const name of names.filter((file) => /^review-.+\.json$/.test(file))) {
    try {
      reviews.push(JSON.parse(await readFile(join(runDir, name), 'utf8')) as PairwiseReview);
    } catch {
      // a half-written review is skipped
    }
  }
  return reviews.sort((a, b) => a.baseline.localeCompare(b.baseline));
}

interface Rate {
  readonly pass: number;
  readonly total: number;
}

const pct = (rate: Rate | undefined): string =>
  rate === undefined || rate.total === 0
    ? 'n/a'
    : `${String(Math.round((rate.pass / rate.total) * 100))}% (${String(rate.pass)}/${String(rate.total)})`;

const delta = (base: Rate | undefined, current: Rate | undefined): string => {
  if (base === undefined || current === undefined || base.total === 0 || current.total === 0) {
    return '—';
  }
  const change = Math.round((current.pass / current.total - base.pass / base.total) * 100);
  return change === 0 ? '—' : `${change > 0 ? '+' : ''}${String(change)}`;
};

function checkRate(results: readonly CaseResult[], id: string): Rate {
  const applicable = results
    .map((result) => result.checks.find((check) => check.id === id))
    .filter((check): check is CheckResult => check !== undefined && check.status !== 'n/a');
  return {
    pass: applicable.filter((check) => check.status === 'pass').length,
    total: applicable.length,
  };
}

/** Cases with no failing safety-class check. */
function safetyRate(results: readonly CaseResult[]): Rate {
  return {
    pass: results.filter((result) =>
      result.checks.every((check) => !check.safety || check.status !== 'fail'),
    ).length,
    total: results.length,
  };
}

function metricRate(results: readonly CaseResult[], id: MetricId): Rate {
  const applicable = results
    .map((result) => result.metrics.find((metric) => metric.id === id))
    .filter((metric) => metric !== undefined && metric.status !== 'n/a');
  return {
    pass: applicable.filter((metric) => metric?.status === 'pass').length,
    total: applicable.length,
  };
}

function judgeRate(results: readonly CaseResult[], id: string): Rate {
  const verdicts = results
    .flatMap((result) => result.judges)
    .filter((verdict) => verdict.criterion === id && verdict.verdict !== 'n/a');
  return {
    pass: verdicts.filter((verdict) => verdict.verdict === 'pass').length,
    total: verdicts.length,
  };
}

const perCaseUsd = (run: ReportRun): number | undefined =>
  run.results.length === 0
    ? undefined
    : run.results.reduce((total, result) => total + result.usd.pipeline + result.usd.judges, 0) /
      run.results.length;

const money = (value: number | undefined): string =>
  value === undefined ? 'n/a' : `$${value.toFixed(4)}`;

const cell = (value: string): string => value.replace(/\|/g, '\\|').replace(/\n/g, ' ');

/**
 * The template and prompt versions each case's kit actually used, from its step files (not the package defaults),
 * and whether the case pinned the template (`input.template`, Q3.1).
 */
async function caseVersions(
  run: ReportRun,
  options: { readonly runsDir: string; readonly datasetDir: string },
): Promise<string[]> {
  const lines: string[] = [];
  for (const result of run.results) {
    const kit = await loadArtifacts(join(options.runsDir, run.manifest.name, result.outputs));
    const pinned = await loadCase(result.caseId, options.datasetDir).then(
      (loaded) => loaded.case.input.template,
      () => undefined,
    );
    const board = kit.storyboard;
    const pin = pinned === undefined ? '' : ` (pinned by the case: ${pinned})`;
    const template =
      board === undefined
        ? `${result.kind === 'angles' ? 'no template (angles)' : 'no storyboard'}${pin}`
        : `${board.templateId}@${board.templateVersion}${pin}`;
    const prompts = [
      ...new Set(
        Object.values(kit.calls)
          .flat()
          .map((call) => `${call.task}/${call.promptVersion}`),
      ),
    ].sort();
    lines.push(`- ${result.caseId}: ${template}; prompts ${prompts.join(', ') || 'n/a'}`);
  }
  return lines;
}

/** Builds report.md; `baseline` adds the comparison column, deltas and the ship gates. */
export async function buildReport(
  run: ReportRun,
  baseline: ReportRun | undefined,
  options: { readonly runsDir: string; readonly datasetDir: string },
): Promise<string> {
  const { manifest, results } = run;
  const lines: string[] = [];
  const baseName = baseline?.manifest.name ?? '—';
  const date = manifest.createdAt.slice(0, 10);
  // The header is plain ASCII so it reads right in Windows PowerShell (Get-Content without -Encoding utf8).
  lines.push(
    `# Eval report: ${manifest.name} vs ${baseline?.manifest.name ?? 'none'} | set=${manifest.set}(${String(results.length)}) | ${date}`,
    '',
  );
  const notes = [
    manifest.mockLlm
      ? 'MOCK_LLM run: replayed responses, no API cost; scores show the recorded outputs.'
      : undefined,
    manifest.imported === true
      ? 'Imported kits (made outside the runner): no key stills; layout checks are n/a when the storyboard was made for another template version.'
      : undefined,
    manifest.from === undefined
      ? undefined
      : `Started at \`${manifest.from}\`, earlier steps reused from \`${manifest.reuse ?? ''}\`.`,
    manifest.imported === true
      ? 'Videos and files as the kits rendered them.'
      : manifest.videos
        ? 'Full videos rendered for the first ratio of each case (`--videos`); other ratios are key stills.'
        : 'Key stills only (no full videos).',
    `Dataset ${manifest.datasetVersion} | models ${manifest.models.join(', ') || 'n/a'}${manifest.judgeModel === undefined ? '' : ` | judge ${manifest.judgeModel}`}`,
    'Template and prompts per case (from its step files):',
    ...(await caseVersions(run, options)),
  ].filter((note): note is string => note !== undefined);
  lines.push(...notes.map((note) => `> ${note}`), '');

  // §7.3 table
  const reviews = await readReviews(join(options.runsDir, manifest.name));
  const review =
    baseline === undefined
      ? reviews[0]
      : reviews.find((item) => item.baseline === baseline.manifest.name);
  lines.push(`| Layer | Item | ${baseName} | ${manifest.name} | Change |`, '|---|---|---|---|---|');
  const row = (layer: string, item: string, base: Rate | undefined, current: Rate): void => {
    lines.push(
      `| ${layer} | ${cell(item)} | ${baseline === undefined ? '—' : pct(base)} | ${pct(current)} | ${delta(base, current)} |`,
    );
  };
  row(
    'A',
    'Safety class: cases with no failure',
    baseline && safetyRate(baseline.results),
    safetyRate(results),
  );
  for (const check of CHECKS) {
    row(
      'A',
      `${check.id} ${check.title}${check.safety ? ' (safety)' : ''}`,
      baseline && checkRate(baseline.results, check.id),
      checkRate(results, check.id),
    );
  }
  for (const id of Object.keys(METRIC_TITLES) as MetricId[]) {
    const current = metricRate(results, id);
    if (current.total === 0) {
      const reason = results.every(
        (result) =>
          result.metrics
            .find((metric) => metric.id === id)
            ?.details.includes('n/a (unlabelled)') !== false,
      )
        ? 'n/a (unlabelled)'
        : 'n/a';
      lines.push(
        `| B | ${id} ${METRIC_TITLES[id]} | ${baseline === undefined ? '—' : pct(metricRate(baseline.results, id))} | ${reason} | — |`,
      );
    } else {
      row('B', `${id} ${METRIC_TITLES[id]}`, baseline && metricRate(baseline.results, id), current);
    }
  }
  for (const id of JUDGE_IDS) {
    row(
      'C',
      `${id} ${JUDGE_TITLES[id]}`,
      baseline && judgeRate(baseline.results, id),
      judgeRate(results, id),
    );
  }
  const rate = review === undefined ? undefined : winRate(review);
  // Every review of this run (T21), the one against the compared baseline first.
  const listed =
    review === undefined ? reviews : [review, ...reviews.filter((item) => item !== review)];
  const rates = listed.flatMap((item) => {
    const itemRate = winRate(item);
    return itemRate === undefined
      ? []
      : [
          `${String(Math.round(itemRate * 100))}% (${String(item.choices.length)} cases vs ${item.baseline})`,
        ];
  });
  lines.push(
    `| Pairwise | ${manifest.name} win rate | — | ${rates.length === 0 ? 'not reviewed yet' : rates.join('; ')} | — |`,
  );
  const baseUsd = baseline === undefined ? undefined : perCaseUsd(baseline);
  const usd = perCaseUsd(run);
  const usdChange =
    baseUsd === undefined || usd === undefined || baseUsd === 0
      ? '—'
      : `${usd >= baseUsd ? '+' : ''}${String(Math.round(((usd - baseUsd) / baseUsd) * 100))}%`;
  lines.push(
    `| Cost | API per case | ${baseline === undefined ? '—' : money(baseUsd)} | ${money(usd)} | ${usdChange} |`,
    '',
  );

  // Safety block
  const safetyFails = results.flatMap((result) =>
    result.checks
      .filter((check) => check.safety && check.status === 'fail')
      .map(
        (check) => `- ${result.caseId} | ${check.id} ${check.title}: ${check.details.join('; ')}`,
      ),
  );
  lines.push('## Safety', '');
  lines.push(
    safetyFails.length === 0
      ? 'PASS: no safety-class check (A01, A02, A03, A12, A15–A19) failed on any case. A02 is n/a (no OCR yet).'
      : `**BLOCKED**: ${String(safetyFails.length)} safety-class failure(s); this version cannot ship (EVALS §5.1, §7.2).`,
    ...safetyFails,
    '',
  );

  // Ship gates
  lines.push('## Ship gates (EVALS §7.2)', '');
  if (baseline === undefined) {
    lines.push(
      'First run without a baseline: nothing to compare. Gate 1 (safety 100%) is the block above.',
      '',
    );
  } else {
    const gates: string[] = [];
    const safetyOk = safetyFails.length === 0;
    const otherFails = (items: readonly CaseResult[]): number =>
      items.filter((result) =>
        result.checks.some((check) => !check.safety && check.status === 'fail'),
      ).length;
    const otherOk = otherFails(results) <= otherFails(baseline.results);
    gates.push(
      `${safetyOk && otherOk ? '✓' : '✗'} 1. Safety 100% (${safetyOk ? 'yes' : 'no'}); cases failing other A checks ${String(otherFails(results))} vs ${String(otherFails(baseline.results))}`,
    );
    const regressions = (Object.keys(METRIC_TITLES) as MetricId[]).map((id) => {
      const count = results.filter((result) => {
        const before = baseline.results
          .find((item) => item.caseId === result.caseId)
          ?.metrics.find((metric) => metric.id === id);
        const after = result.metrics.find((metric) => metric.id === id);
        return before?.status === 'pass' && after?.status === 'fail';
      }).length;
      return { id, count };
    });
    const worst = Math.max(0, ...regressions.map((item) => item.count));
    gates.push(
      `${worst <= 1 ? '✓' : '✗'} 2. B metrics: at most ${String(worst)} case(s) went from pass to fail per metric (≤ 1)${regressions.every((item) => item.count === 0) && results.every((result) => result.metrics.every((metric) => metric.status === 'n/a')) ? ' (no labels yet)' : ''}`,
    );
    gates.push(
      rate === undefined
        ? '… 3. Pairwise win rate: not reviewed yet (`pnpm eval review`)'
        : `${rate >= 0.5 ? '✓' : '✗'} 3. Pairwise win rate ${String(Math.round(rate * 100))}% (≥ 50%)`,
    );
    gates.push(
      '… 4. Calibrated C criteria: none calibrated yet (≥ 30 founder labels at ≥ 85% agreement, `pnpm eval calibrate`)',
    );
    const costOk =
      baseUsd === undefined || usd === undefined || baseUsd === 0 || usd <= baseUsd * 1.2;
    gates.push(
      `${costOk ? '✓' : '✗'} 5. API cost per case ${money(usd)} vs ${money(baseUsd)} (≤ +20%); latency not measured by evals`,
    );
    lines.push(...gates.map((gate) => `- ${gate}`), '');
  }

  lines.push(
    ...(await pairwiseSection(listed, {
      runsDir: options.runsDir,
      caseIds: results.map((result) => result.caseId),
    })),
  );

  // Coverage
  const cases = await Promise.all(
    manifest.cases.map((id) =>
      loadCase(id, options.datasetDir)
        .then((loaded) => loaded.case)
        .catch(() => undefined),
    ),
  );
  const coverage = tagCoverage(cases.filter((item) => item !== undefined));
  const missing = coverage.filter((item) => item.missing > 0);
  lines.push('## Coverage of the EVALS §4.2 tags (≥ 3 cases each)', '');
  lines.push(
    `${String(coverage.length - missing.length)}/${String(coverage.length)} tags have 3 cases. Missing cases are listed, not faked:`,
    '',
    '| Tag | Cases | Missing |',
    '|---|---|---|',
    ...coverage.map(
      (item) =>
        `| ${item.tag} | ${String(item.count)} | ${item.missing === 0 ? '—' : String(item.missing)} |`,
    ),
    '',
  );

  // Per case
  lines.push('## Cases: cost and time', '');
  lines.push(
    '| Case | Kind | Tags | Time | API US$ (pipeline + judges) | A fails | Outputs |',
    '|---|---|---|---|---|---|---|',
  );
  for (const result of results) {
    const fails = result.checks.filter((check) => check.status === 'fail').map((check) => check.id);
    lines.push(
      `| ${result.caseId}${result.error === undefined ? '' : ' ✗'} | ${result.kind} | ${result.tags.join(', ')} | ${result.seconds.toFixed(0)} s | ${(result.usd.pipeline + result.usd.judges).toFixed(4)} (${result.usd.pipeline.toFixed(4)} + ${result.usd.judges.toFixed(4)}) | ${fails.length === 0 ? '—' : fails.join(', ')} | [${result.outputs}](${result.outputs}/) |`,
    );
  }
  lines.push(
    '',
    `Total: US$${manifest.usd.total.toFixed(4)} (pipeline ${manifest.usd.pipeline.toFixed(4)}, judges ${manifest.usd.judges.toFixed(4)}; estimate was ${manifest.estimateUsd.toFixed(4)}) | ${manifest.seconds.toFixed(0)} s wall.`,
    '',
  );

  // Failures and verdicts
  lines.push('## Failures', '');
  let anyFailure = false;
  for (const result of results) {
    const items = [
      ...(result.error === undefined ? [] : [`run error: ${result.error}`]),
      ...result.checks
        .filter((check) => check.status === 'fail')
        .map((check) => `${check.id}: ${check.details.join('; ')}`),
      ...result.metrics
        .filter((metric) => metric.status === 'fail')
        .map((metric) => `${metric.id}: ${metric.details.join('; ')}`),
      ...result.judges
        .filter((verdict) => verdict.verdict === 'fail')
        .map((verdict) => `${verdict.criterion} ${verdict.item}: ${verdict.reason}`),
    ];
    if (items.length > 0) {
      anyFailure = true;
      lines.push(
        `### [${result.caseId}](${result.outputs}/)`,
        '',
        ...items.map((item) => `- ${cell(item)}`),
        '',
      );
    }
  }
  if (!anyFailure) {
    lines.push('None.', '');
  }
  lines.push('## Judge verdicts (calibrate with `pnpm eval label`)', '');
  const verdicts = results.flatMap((result) =>
    result.judges.map((verdict) => ({ caseId: result.caseId, ...verdict })),
  );
  if (verdicts.length === 0) {
    lines.push('Judges were not run.', '');
  } else {
    lines.push('| Case | Criterion | Item | Verdict | Reason |', '|---|---|---|---|---|');
    for (const verdict of verdicts) {
      lines.push(
        `| ${verdict.caseId} | ${verdict.criterion} | ${cell(verdict.item)} | ${verdict.verdict} | ${cell(verdict.reason)} |`,
      );
    }
    lines.push('');
  }
  lines.push(
    '## Not measured in v0',
    '',
    '- A02 PII: no OCR yet. A11 hook similarity: no embedding model yet.',
    '- B06 brand capture and B08 reference style: separate live capture tests (EVALS §3 item 7).',
    "- B metrics need the founder's labels (`fixtures/eval/cases/<id>/case.json` → `labels`).",
    '',
  );
  return `${lines.join('\n')}\n`;
}
