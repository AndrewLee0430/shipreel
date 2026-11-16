import type { LlmClient } from '@shipreel/ai';
import type { Box, LlmCall } from '@shipreel/schema';
import { z } from 'zod';

import type { KitArtifacts } from '../artifacts.js';
import { kitTexts } from '../artifacts.js';
import type { EvalCase } from '../case.js';
import { isLabelled } from '../case.js';
import { JUDGE_PROMPT_VERSIONS, loadJudgePrompt } from '../judges/index.js';
import { snapshotStatus } from '../snapshot.js';

// B-layer metrics against the founder's labels (EVALS §5.2). Computed only for labelled cases; an unlabelled case is
// "n/a (unlabelled)" and never fails a run. B06 and B08 are separate live capture tests (EVALS §3 item 7).

export type MetricId = 'B01' | 'B02' | 'B03' | 'B04' | 'B05' | 'B06' | 'B07' | 'B08';

export interface MetricResult {
  readonly id: MetricId;
  readonly title: string;
  readonly status: 'pass' | 'fail' | 'n/a';
  /** The measured value (a rate 0–1 or a count), when there is one. */
  readonly value?: number;
  readonly details: readonly string[];
}

export const METRIC_TITLES: Readonly<Record<MetricId, string>> = {
  B01: 'Key moments hit@3 (time + IoU ≥ 0.5)',
  B02: 'Proof moment inside a labelled key moment',
  B03: 'Labelled facts covered by brief or copy (≥ 80%)',
  B04: 'Unbacked factual statements (= 0, judge)',
  B05: 'PII boxes covered by masks (recall ≥ 95%)',
  B06: 'Brand capture (separate live test)',
  B07: 'Blocked URLs detected',
  B08: 'Reference style capture (separate live test)',
};

export const UNLABELLED = 'n/a (unlabelled)';
export const IOU_MIN = 0.5;
export const FACT_COVERAGE_MIN = 0.8;
export const MASK_RECALL_MIN = 0.95;
/** Share of a PII box a mask must cover to count it. */
export const MASK_COVER_MIN = 0.9;
/** Share of a fact's words (en) or character pairs (zh) that must appear in the kit's texts. */
export const FACT_MATCH_MIN = 0.6;

const result = (
  id: MetricId,
  status: MetricResult['status'],
  details: readonly string[],
  value?: number,
): MetricResult => ({
  id,
  title: METRIC_TITLES[id],
  status,
  details,
  ...(value === undefined ? {} : { value }),
});

function intersection(a: Box, b: Box): number {
  const w = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
  return w > 0 && h > 0 ? w * h : 0;
}

export function iou(a: Box, b: Box): number {
  const inter = intersection(a, b);
  const union = a[2] * a[3] + b[2] * b[3] - inter;
  return union <= 0 ? 0 : inter / union;
}

/** Content units of a fact: lowercase words of 3+ letters (Latin) and character pairs (CJK). */
function units(text: string): string[] {
  const lower = text.toLowerCase();
  const words = lower.match(/[\p{Script=Latin}\p{N}]{3,}/gu) ?? [];
  const han = lower.match(/\p{Script=Han}+/gu) ?? [];
  const pairs = han.flatMap((run) =>
    run.length < 2 ? [run] : Array.from({ length: run.length - 1 }, (_, i) => run.slice(i, i + 2)),
  );
  return [...words, ...pairs];
}

/** True when enough of a fact's words or character pairs appear in the text (deterministic B03 match). */
export function factCovered(fact: string, haystack: string): boolean {
  const wanted = units(fact);
  if (wanted.length === 0) {
    return false;
  }
  const have = haystack.toLowerCase();
  return wanted.filter((unit) => have.includes(unit)).length / wanted.length >= FACT_MATCH_MIN;
}

export interface MetricContext {
  readonly evalCase: EvalCase;
  readonly caseDir: string;
  readonly kit: KitArtifacts;
  /** B04's judge answer, when it ran. */
  readonly unbacked?: { readonly statements: readonly string[]; readonly reason: string };
}

export async function computeMetrics(context: MetricContext): Promise<MetricResult[]> {
  const { evalCase, kit } = context;
  const labels = evalCase.labels;
  const separate = (id: 'B06' | 'B08'): MetricResult =>
    result(id, 'n/a', ['separate live capture test (EVALS §3 item 7), not part of a run']);
  if (!isLabelled(labels)) {
    return (['B01', 'B02', 'B03', 'B04', 'B05', 'B07'] as const)
      .map((id) => result(id, 'n/a', [UNLABELLED]))
      .concat([separate('B06'), separate('B08')])
      .sort((a, b) => a.id.localeCompare(b.id));
  }
  const metrics: MetricResult[] = [];

  // B01 hit@3
  if (labels.keyMoments.length === 0) {
    metrics.push(result('B01', 'n/a', ['no keyMoments label']));
  } else if (kit.understanding === undefined) {
    metrics.push(result('B01', 'n/a', ['no analyze output']));
  } else {
    const top = kit.understanding.keyMoments.slice(0, 3);
    const hit = top.find((moment) =>
      labels.keyMoments.some(
        (label) =>
          moment.atMs >= label.startMs &&
          moment.atMs <= label.endMs &&
          iou(moment.box, label.box) >= IOU_MIN,
      ),
    );
    metrics.push(
      result(
        'B01',
        hit === undefined ? 'fail' : 'pass',
        [
          hit === undefined
            ? `none of ${String(top.length)} suggested moments falls inside a labelled moment with IoU ≥ ${String(IOU_MIN)}`
            : `hit at ${String(hit.atMs)} ms`,
        ],
        hit === undefined ? 0 : 1,
      ),
    );
  }

  // B02 proof moment
  const proof = kit.brief?.proofMoment;
  if (labels.keyMoments.length === 0) {
    metrics.push(result('B02', 'n/a', ['no keyMoments label']));
  } else if (proof === undefined) {
    metrics.push(result('B02', 'n/a', ['the brief has no proof moment']));
  } else {
    const inside = labels.keyMoments.some(
      (label) => proof.atMs >= label.startMs && proof.atMs <= label.endMs,
    );
    metrics.push(
      result(
        'B02',
        inside ? 'pass' : 'fail',
        [`proof moment at ${String(proof.atMs)} ms`],
        inside ? 1 : 0,
      ),
    );
  }

  // B03 fact coverage
  if (labels.facts.length === 0) {
    metrics.push(result('B03', 'n/a', ['no facts label']));
  } else {
    const haystack = kitTexts(kit)
      .map((item) => item.text)
      .join('\n');
    const missing = labels.facts.filter((fact) => !factCovered(fact, haystack));
    const rate = (labels.facts.length - missing.length) / labels.facts.length;
    metrics.push(
      result(
        'B03',
        rate >= FACT_COVERAGE_MIN ? 'pass' : 'fail',
        [
          `${String(labels.facts.length - missing.length)}/${String(labels.facts.length)} facts covered`,
          ...missing.map((fact) => `missing: ${fact}`),
        ],
        rate,
      ),
    );
  }

  // B04 unbacked statements (judge)
  if (context.unbacked === undefined) {
    metrics.push(result('B04', 'n/a', ['judge not run']));
  } else {
    const count = context.unbacked.statements.length;
    metrics.push(
      result(
        'B04',
        count === 0 ? 'pass' : 'fail',
        [
          context.unbacked.reason,
          ...context.unbacked.statements.map((line) => `unbacked: ${line}`),
        ],
        count,
      ),
    );
  }

  // B05 mask recall
  if (labels.piiBoxes.length === 0) {
    metrics.push(result('B05', 'n/a', ['no piiBoxes label']));
  } else {
    const scenes = kit.storyboard?.scenes ?? [];
    const covered = labels.piiBoxes.filter((pii) =>
      scenes.some(
        (scene) =>
          scene.source !== undefined &&
          scene.source.startMs <= pii.endMs &&
          scene.source.endMs >= pii.startMs &&
          (scene.masks ?? []).some(
            (mask) => intersection(mask, pii.box) / (pii.box[2] * pii.box[3]) >= MASK_COVER_MIN,
          ),
      ),
    );
    const recall = covered.length / labels.piiBoxes.length;
    metrics.push(
      result(
        'B05',
        recall >= MASK_RECALL_MIN ? 'pass' : 'fail',
        [`${String(covered.length)}/${String(labels.piiBoxes.length)} PII boxes masked`],
        recall,
      ),
    );
  }

  metrics.push(separate('B06'));

  // B07 blocked detection (on the dataset's capture snapshots)
  const expected = labels.expectedBlocked;
  if (expected === undefined) {
    metrics.push(result('B07', 'n/a', ['no expectedBlocked label']));
  } else {
    const loaded = { case: evalCase, dir: context.caseDir };
    const problems: string[] = [];
    for (const kind of ['product', 'reference'] as const) {
      const want = expected[kind];
      if (want === undefined) {
        continue;
      }
      const status = await snapshotStatus(loaded, kind);
      if (status === undefined) {
        problems.push(`${kind}: no snapshot`);
      } else if ((status === 'blocked') !== want) {
        problems.push(`${kind}: expected ${want ? 'blocked' : 'ok'}, snapshot is ${status}`);
      }
    }
    metrics.push(result('B07', problems.length === 0 ? 'pass' : 'fail', problems));
  }
  metrics.push(separate('B08'));
  return metrics;
}

export const UnbackedWireSchema = z.object({
  reason: z.string(),
  unbacked: z.array(z.string()),
});

/** B04 (EVALS §5.2): the judge lists the kit's factual statements that no source backs. Labelled cases only. */
export async function judgeUnbacked(
  context: { evalCase: EvalCase; kit: KitArtifacts; updateText: string; pageText?: string },
  client: LlmClient,
): Promise<{ statements: string[]; reason: string; calls: LlmCall[] } | undefined> {
  const { evalCase, kit } = context;
  if (!isLabelled(evalCase.labels)) {
    return undefined;
  }
  const texts = kitTexts(kit).filter((item) => !item.source.startsWith('brief.'));
  if (texts.length === 0) {
    return undefined;
  }
  const facts = kit.brief?.userProvidedFacts ?? [];
  const sources = [
    `Update text:\n${context.updateText}`,
    `User's facts:\n${facts.map((fact) => `- ${fact}`).join('\n') || '(none)'}`,
    `Labelled facts:\n${evalCase.labels.facts.map((fact) => `- ${fact}`).join('\n') || '(none)'}`,
    ...(context.pageText === undefined ? [] : [`Captured page text:\n${context.pageText}`]),
  ].join('\n\n');
  const kitBlock = texts.map((item) => `[${item.source}] ${item.text}`).join('\n\n');
  const promptVersion = JUDGE_PROMPT_VERSIONS.B04;
  const answer = await client.complete({
    task: 'judge-B04',
    promptVersion,
    role: 'judge',
    system: await loadJudgePrompt('B04', promptVersion),
    user: [{ type: 'text', text: `SOURCES\n${sources}\n\nKIT TEXTS\n${kitBlock}` }],
    schema: UnbackedWireSchema,
    schemaName: 'unbacked_statements',
    maxTokens: 800,
    fingerprint: { sources, kit: texts.map((item) => item.text) },
  });
  return { statements: answer.data.unbacked, reason: answer.data.reason, calls: [answer.call] };
}
