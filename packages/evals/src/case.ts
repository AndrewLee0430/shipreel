import { readFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { TemplateName } from '@shipreel/compositions';
import { TEMPLATE_VERSIONS } from '@shipreel/compositions';
import {
  BoxSchema,
  HttpUrlSchema,
  MusicMoodSchema,
  OutputSelectionSchema,
  StyleModeSchema,
  TransitionLevelSchema,
} from '@shipreel/schema';
import { z } from 'zod';

// The golden dataset (EVALS §4.3 v1.7): fixtures/eval/cases/<id>/case.json and fixtures/eval/sets/<set>.json.
// Labels belong to the founder (§4.4); empty labels mean "unlabelled", never "nothing to find".

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
export const DATASET_DIR = join(REPO_ROOT, 'fixtures', 'eval');
export const RUNS_DIR = join(REPO_ROOT, 'evals', 'runs');
export const LABELS_DIR = join(REPO_ROOT, 'evals', 'labels');
export { REPO_ROOT };

/** The coverage tags of EVALS §4.2; the report lists the ones the set does not cover yet. */
export const COVERAGE_TAGS = [
  'devtool',
  'b2b-dashboard',
  'dark-ui',
  'dense-table',
  'zh-TW',
  'short-10s',
  'long-90s',
  'pii',
  'weak-brand',
  'screenshots-only',
  'update-url-only',
  'no-url',
  'text-only',
  'reference-site',
  'blocked-site',
  'gif',
  'changelog',
  'angles-notes',
  'varied-transitions',
] as const;
export type CoverageTag = (typeof COVERAGE_TAGS)[number];

/** Tags renamed since a run or case was saved (EVALS v1.9 §4.2); read old files under the new names. */
const RENAMED_TAGS: Readonly<Record<string, string>> = { 'bold-motion': 'varied-transitions' };
export const migrateTags = (tags: readonly string[]): string[] =>
  tags.map((tag) => RENAMED_TAGS[tag] ?? tag);

/** Pre-v1.9 case files: `input.motion` bold = `transitions: 'varied'`, standard = default; old tag names. */
function migrateCase(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null) {
    return raw;
  }
  const value = { ...(raw as Record<string, unknown>) };
  if (Array.isArray(value.tags)) {
    value.tags = migrateTags(value.tags.filter((tag): tag is string => typeof tag === 'string'));
  }
  if (typeof value.input === 'object' && value.input !== null && 'motion' in value.input) {
    const { motion, ...input } = value.input as Record<string, unknown>;
    value.input =
      motion === 'bold' && !('transitions' in input) ? { ...input, transitions: 'varied' } : input;
  }
  return value;
}
/** EVALS §4.2: every tag needs at least this many cases. */
export const CASES_PER_TAG = 3;

const RangeBoxSchema = z.object({
  startMs: z.number().min(0),
  endMs: z.number().min(0),
  box: BoxSchema,
});

export const EvalLabelsSchema = z.object({
  keyMoments: z.array(RangeBoxSchema.extend({ note: z.string() })).max(3),
  piiBoxes: z.array(RangeBoxSchema),
  facts: z.array(z.string().min(1)),
  claimsAcceptable: z.array(z.string().min(1)),
  claimsUnacceptable: z.array(z.string().min(1)),
  expectedBlocked: z
    .object({ product: z.boolean().optional(), reference: z.boolean().optional() })
    .optional(),
});
export type EvalLabels = z.infer<typeof EvalLabelsSchema>;

const EvalCaseObjectSchema = z
  .object({
    id: z.string().regex(/^c\d{3}-[a-z0-9-]+$/),
    datasetVersion: z.string().min(1),
    consent: z.enum(['self', 'public-recorded', 'concierge-written']),
    tags: z.array(z.string().min(1)),
    /** What the case is for, in one line (not in §4.3; read by the report and the review pages). */
    note: z.string().optional(),
    input: z.object({
      updateText: z.string().min(1).optional(),
      updateUrls: z.array(HttpUrlSchema).optional(),
      productUrl: HttpUrlSchema.optional(),
      recording: z.string().min(1).optional(),
      screenshots: z.array(z.string().min(1)).optional(),
      ctaUrl: HttpUrlSchema.optional(),
      referenceUrl: HttpUrlSchema.optional(),
      styleMode: StyleModeSchema.optional(),
      userProvidedFacts: z.array(z.string().min(1)).optional(),
      competitorUrls: z.array(HttpUrlSchema).max(3).optional(),
      selection: OutputSelectionSchema,
      musicMood: MusicMoodSchema.optional(),
      /** Absent = default (EVALS v1.9 §4.3). */
      transitions: TransitionLevelSchema.optional(),
      /**
       * Pins the template (Q3.1); the report says so. Absent: the product's rule, as on the web and the CLI
       * (changelog for a 16:9 video with 2+ key moments, else feature-drop).
       */
      template: z
        .enum(Object.keys(TEMPLATE_VERSIONS) as [TemplateName, ...TemplateName[]])
        .optional(),
    }),
    labels: EvalLabelsSchema,
  })
  .refine(
    (value) => value.input.updateText !== undefined || (value.input.updateUrls ?? []).length > 0,
    { message: 'input needs updateText or updateUrls (EVALS §4.3)', path: ['input'] },
  );
export const EvalCaseSchema = z.preprocess(migrateCase, EvalCaseObjectSchema);
export type EvalCase = z.infer<typeof EvalCaseSchema>;

export const EvalSetSchema = z.object({
  name: z.string().min(1),
  datasetVersion: z.string().min(1),
  cases: z.array(z.string().min(1)).min(1),
});
export type EvalSet = z.infer<typeof EvalSetSchema>;

/** A case with its folder, so relative input paths resolve. */
export interface LoadedCase {
  readonly case: EvalCase;
  readonly dir: string;
}

export const caseDir = (id: string, datasetDir: string = DATASET_DIR): string =>
  join(datasetDir, 'cases', id);

export async function loadCase(id: string, datasetDir: string = DATASET_DIR): Promise<LoadedCase> {
  const dir = caseDir(id, datasetDir);
  const raw: unknown = JSON.parse(await readFile(join(dir, 'case.json'), 'utf8'));
  const parsed = EvalCaseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `${id}/case.json: ${parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`,
    );
  }
  if (parsed.data.id !== id) {
    throw new Error(`${id}/case.json has id "${parsed.data.id}"`);
  }
  return { case: parsed.data, dir };
}

export async function loadSet(name: string, datasetDir: string = DATASET_DIR): Promise<EvalSet> {
  const raw: unknown = JSON.parse(await readFile(join(datasetDir, 'sets', `${name}.json`), 'utf8'));
  return EvalSetSchema.parse(raw);
}

/** A case input path (relative to the case folder, or absolute). */
export const inputPath = (loaded: LoadedCase, path: string): string =>
  isAbsolute(path) ? path : resolve(loaded.dir, path);

/** True when the founder has written any label for the case (B metrics run only then). */
export function isLabelled(labels: EvalLabels): boolean {
  return (
    labels.keyMoments.length > 0 ||
    labels.piiBoxes.length > 0 ||
    labels.facts.length > 0 ||
    labels.claimsAcceptable.length > 0 ||
    labels.claimsUnacceptable.length > 0 ||
    labels.expectedBlocked !== undefined
  );
}

/** The router kind a case expects (EVALS A18): research cases are `angles`, the rest `create`. */
export function expectedKind(evalCase: EvalCase): 'create' | 'angles' {
  return (evalCase.input.competitorUrls ?? []).length > 0 || evalCase.tags.includes('angles-notes')
    ? 'angles'
    : 'create';
}

/** Tags of §4.2 with fewer than CASES_PER_TAG cases in the set, with their counts. */
export function tagCoverage(
  cases: readonly EvalCase[],
): { tag: CoverageTag; count: number; missing: number }[] {
  return COVERAGE_TAGS.map((tag) => {
    const count = cases.filter((evalCase) => evalCase.tags.includes(tag)).length;
    return { tag, count, missing: Math.max(0, CASES_PER_TAG - count) };
  });
}
