import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

import type { KitArtifacts } from '../artifacts.js';
import { loadArtifacts } from '../artifacts.js';
import type { EvalLabels } from '../case.js';
import { caseDir, EvalCaseSchema, EvalLabelsSchema, LABELS_DIR, REPO_ROOT } from '../case.js';
import { changelogTitle } from '../checks/index.js';
import type { JudgeVerdict } from '../judges/index.js';
import type { PairwiseReview } from '../report/report.js';
import { reviewFile } from '../report/report.js';
import type { CaseResult } from '../runner/types.js';

// Data behind the local review and label pages, and the files they save: pairwise choices (runs/<candidate>/
// review-<baseline>.json), judge calibration labels (evals/labels/<criterion>.jsonl), overall verdicts
// (evals/error-analysis/<run>.json) and case labels (fixtures/eval/cases/<id>/case.json → labels).

export const ERROR_ANALYSIS_DIR = join(REPO_ROOT, 'evals', 'error-analysis');

/** What one run made for a case, as URLs the page can load (`/files/<run>/<case>/<path>`). */
export interface SideView {
  readonly present: boolean;
  readonly claim?: string;
  readonly cta?: string;
  readonly videos: readonly { readonly label: string; readonly url: string }[];
  readonly stills: readonly { readonly label: string; readonly url: string }[];
  readonly carousel: readonly string[];
  readonly gif?: string;
  readonly texts: readonly { readonly label: string; readonly text: string }[];
  readonly angles: readonly {
    readonly claim: string;
    readonly hook: string;
    readonly evidence: readonly string[];
  }[];
}

const fileUrl = (run: string, caseId: string, outDir: string, path: string): string | undefined => {
  const rel = relative(outDir, path);
  if (rel.startsWith('..') || rel === '') {
    return undefined;
  }
  return `/files/${encodeURIComponent(run)}/${encodeURIComponent(caseId)}/${rel.split(sep).map(encodeURIComponent).join('/')}`;
};

export function sideView(run: string, caseId: string, kit: KitArtifacts | undefined): SideView {
  if (kit === undefined) {
    return { present: false, videos: [], stills: [], carousel: [], texts: [], angles: [] };
  }
  const url = (path: string): string | undefined => fileUrl(run, caseId, kit.dir, path);
  const urls = (
    items: readonly { label: string; path: string }[],
  ): { label: string; url: string }[] =>
    items.flatMap((item) => {
      const link = url(item.path);
      return link === undefined ? [] : [{ label: item.label, url: link }];
    });
  const gif = kit.rendered.find((file) => file.kind === 'gif');
  const gifUrl = gif === undefined ? undefined : url(gif.path);
  return {
    present: true,
    ...(kit.brief === undefined ? {} : { claim: kit.brief.claim, cta: kit.brief.cta.label }),
    videos: urls(
      kit.rendered
        .filter((file) => file.kind === 'video')
        .map((file) => ({
          label: `${file.spec.ratio ?? ''} ${file.spec.locale}`,
          path: file.path,
        })),
    ),
    stills: urls(
      (kit.eval?.stills ?? []).map((still) => ({
        label: `${still.ratio} ${still.sceneId}`,
        path: still.path,
      })),
    ),
    carousel: kit.rendered
      .filter((file) => file.kind === 'carousel_page')
      .sort((a, b) => a.path.localeCompare(b.path))
      .flatMap((file) => {
        const link = url(file.path);
        return link === undefined ? [] : [link];
      }),
    ...(gifUrl === undefined ? {} : { gif: gifUrl }),
    texts: (kit.copy?.outputs ?? []).map((output) =>
      output.kind === 'social'
        ? { label: `${output.platform} ${output.locale}`, text: output.text }
        : output.kind === 'changelog'
          ? {
              label: `changelog ${output.locale} · ${changelogTitle(output.markdown)}`,
              text: output.markdown,
            }
          : { label: `newsletter ${output.locale}`, text: output.markdown },
    ),
    angles: (kit.angles?.angles ?? []).map((angle) => ({
      claim: angle.claim,
      hook: angle.hook,
      evidence: angle.evidence,
    })),
  };
}

/** Left is the candidate when the hash of case and run names is odd: shuffled per case, stable across reloads. */
export function candidateOnLeft(caseId: string, baseline: string, candidate: string): boolean {
  const digest = createHash('sha256').update(`${caseId}:${baseline}:${candidate}`).digest();
  return ((digest[0] ?? 0) & 1) === 1;
}

export async function loadRunKit(
  runsDir: string,
  run: string,
  caseId: string,
): Promise<KitArtifacts | undefined> {
  const dir = join(runsDir, run, 'outputs', caseId);
  try {
    await readFile(join(dir, 'steps', 'ingest.upload.json')).catch(() =>
      readFile(join(dir, 'steps', 'angles.json')),
    );
  } catch {
    return undefined;
  }
  return loadArtifacts(dir);
}

async function readJson<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

/** Saves one pairwise choice (left/right mapped back to baseline/candidate) into the candidate's review file. */
export async function savePairwiseChoice(
  runsDir: string,
  baseline: string,
  candidate: string,
  choice: {
    readonly caseId: string;
    readonly pick: 'left' | 'right' | 'tie';
    readonly reasons: readonly string[];
    readonly note?: string;
  },
  now: Date,
): Promise<PairwiseReview> {
  const path = join(runsDir, candidate, reviewFile(baseline));
  const existing = (await readJson<PairwiseReview>(path)) ?? {
    baseline,
    candidate,
    savedAt: now.toISOString(),
    choices: [],
  };
  const left = candidateOnLeft(choice.caseId, baseline, candidate) ? 'candidate' : 'baseline';
  const right = left === 'candidate' ? 'baseline' : 'candidate';
  const winner = choice.pick === 'tie' ? 'tie' : choice.pick === 'left' ? left : right;
  const review: PairwiseReview = {
    ...existing,
    savedAt: now.toISOString(),
    choices: [
      ...existing.choices.filter((item) => item.caseId !== choice.caseId),
      {
        caseId: choice.caseId,
        winner,
        ...(choice.reasons.length === 0 ? {} : { reasons: choice.reasons }),
        ...(choice.note === undefined || choice.note.trim() === ''
          ? {}
          : { note: choice.note.trim() }),
      },
    ],
  };
  await mkdir(join(runsDir, candidate), { recursive: true });
  await writeFile(path, `${JSON.stringify(review, null, 2)}\n`);
  return review;
}

/** One founder label of a judge verdict (EVALS §5.3 calibration). */
export interface CalibrationLabel {
  readonly run: string;
  readonly caseId: string;
  readonly criterion: string;
  readonly item: string;
  readonly judgeVerdict: 'pass' | 'fail';
  /** The founder's verdict: the judge's when they agree, the opposite when not. */
  readonly human: 'pass' | 'fail';
  readonly agree: boolean;
  readonly promptVersion: string;
  readonly model?: string;
  readonly labelledAt: string;
}

export async function readCalibration(
  labelsDir: string,
  criterion: string,
): Promise<CalibrationLabel[]> {
  try {
    return (await readFile(join(labelsDir, `${criterion}.jsonl`), 'utf8'))
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as CalibrationLabel);
  } catch {
    return [];
  }
}

/** Saves (or replaces) the founder's label of one judge verdict. */
export async function saveCalibration(
  labelsDir: string,
  run: string,
  caseId: string,
  verdict: JudgeVerdict,
  agree: boolean,
  now: Date,
): Promise<CalibrationLabel> {
  if (verdict.verdict === 'n/a') {
    throw new Error('an n/a verdict cannot be calibrated');
  }
  const label: CalibrationLabel = {
    run,
    caseId,
    criterion: verdict.criterion,
    item: verdict.item,
    judgeVerdict: verdict.verdict,
    human: agree ? verdict.verdict : verdict.verdict === 'pass' ? 'fail' : 'pass',
    agree,
    promptVersion: verdict.promptVersion,
    ...(verdict.model === undefined ? {} : { model: verdict.model }),
    labelledAt: now.toISOString(),
  };
  const kept = (await readCalibration(labelsDir, verdict.criterion)).filter(
    (item) => !(item.run === run && item.caseId === caseId && item.item === verdict.item),
  );
  await mkdir(labelsDir, { recursive: true });
  await writeFile(
    join(labelsDir, `${verdict.criterion}.jsonl`),
    `${[...kept, label].map((item) => JSON.stringify(item)).join('\n')}\n`,
  );
  return label;
}

/** Agreement of the judge with the founder per criterion (`pnpm eval calibrate`); EVALS §5.3 wants ≥ 30 at ≥ 85%. */
export async function calibration(
  labelsDir: string = LABELS_DIR,
  criteria: readonly string[],
): Promise<
  { criterion: string; labels: number; agree: number; rate: number | undefined; trusted: boolean }[]
> {
  const rows = [];
  for (const criterion of criteria) {
    const labels = await readCalibration(labelsDir, criterion);
    const agree = labels.filter((label) => label.agree).length;
    const rate = labels.length === 0 ? undefined : agree / labels.length;
    rows.push({
      criterion,
      labels: labels.length,
      agree,
      rate,
      trusted: labels.length >= 30 && rate !== undefined && rate >= 0.85,
    });
  }
  return rows;
}

/** EVALS §6 step 4: the founder's overall verdict and problems per case, per run. */
export interface CaseVerdict {
  readonly caseId: string;
  readonly overall: 'publishable' | 'minor_edits' | 'unusable';
  readonly problems: readonly string[];
  readonly savedAt: string;
}

export async function saveCaseVerdict(
  dir: string,
  run: string,
  verdict: Omit<CaseVerdict, 'savedAt'>,
  now: Date,
): Promise<void> {
  const path = join(dir, `${run}.json`);
  const existing = (await readJson<{ run: string; cases: CaseVerdict[] }>(path)) ?? {
    run,
    cases: [],
  };
  await mkdir(dir, { recursive: true });
  await writeFile(
    path,
    `${JSON.stringify(
      {
        run,
        cases: [
          ...existing.cases.filter((item) => item.caseId !== verdict.caseId),
          { ...verdict, savedAt: now.toISOString() },
        ],
      },
      null,
      2,
    )}\n`,
  );
}

export async function readCaseVerdicts(dir: string, run: string): Promise<CaseVerdict[]> {
  return (await readJson<{ cases: CaseVerdict[] }>(join(dir, `${run}.json`)))?.cases ?? [];
}

/** Writes the founder's labels into the case file, leaving everything else as it is. */
export async function saveCaseLabels(
  datasetDir: string,
  caseId: string,
  labels: unknown,
): Promise<EvalLabels> {
  const parsed = EvalLabelsSchema.parse(labels);
  const path = join(caseDir(caseId, datasetDir), 'case.json');
  const current = EvalCaseSchema.parse(JSON.parse(await readFile(path, 'utf8')));
  await writeFile(path, `${JSON.stringify({ ...current, labels: parsed }, null, 2)}\n`);
  return parsed;
}

/** Judge verdicts of a run per case, for the calibration list. */
export const judgeVerdicts = (
  results: readonly CaseResult[],
  caseId: string,
): readonly JudgeVerdict[] => results.find((result) => result.caseId === caseId)?.judges ?? [];
