import { join } from 'node:path';

import type { Storyboard } from '@shipreel/schema';
import { VIDEO_FPS } from '@shipreel/schema';

import type { KitArtifacts } from '../artifacts.js';
import { loadArtifacts } from '../artifacts.js';
import { readRun } from '../runner/budget.js';
import type { PairwiseReview } from './report.js';

// The unblinded pairwise review in report.md (EVALS §5.4): which version the founder chose per case, with the reasons,
// and, where the baseline won, what differs between the two kits so the founder can see why.

const none = 'none';

/** EVALS §5.4: (candidate wins + 0.5 × ties) ÷ cases. */
export function winRate(review: PairwiseReview): number | undefined {
  const total = review.choices.length;
  if (total === 0) {
    return undefined;
  }
  const wins = review.choices.filter((choice) => choice.winner === 'candidate').length;
  const ties = review.choices.filter((choice) => choice.winner === 'tie').length;
  return (wins + 0.5 * ties) / total;
}

const shotOf = (scene: Storyboard['scenes'][number]): string =>
  scene.shot === undefined
    ? 'template default'
    : [scene.shot.entrance, scene.shot.camera, scene.shot.text, scene.shot.framing]
        .filter((part) => part !== undefined)
        .join('/');

/** What a reviewer sees change between two kits, one value per aspect (`none` when the kit has no storyboard). */
function aspects(kit: KitArtifacts): Readonly<Record<string, string>> {
  const board = kit.storyboard;
  const locale = kit.selection?.locales[0] ?? kit.eval?.expected.locales[0];
  const videos = kit.rendered.filter((file) => file.kind === 'video').length;
  const stills = kit.eval?.stills.length ?? 0;
  return {
    Template: board === undefined ? none : `${board.templateId}@${board.templateVersion}`,
    Variant: board?.variant ?? none,
    'Transition level': board === undefined ? none : (board.transitions ?? 'default'),
    Music: board?.audio?.musicTrackId ?? none,
    Length:
      board === undefined
        ? none
        : `${(board.scenes.reduce((total, scene) => total + scene.durationFrames, 0) / VIDEO_FPS).toFixed(1)} s, ${String(board.scenes.length)} scenes (${board.scenes.map((scene) => scene.kind).join(', ')})`,
    Shots: board === undefined ? none : board.scenes.map(shotOf).join(' · '),
    Transitions:
      board === undefined
        ? none
        : board.scenes
            .slice(1)
            .map((scene) => scene.shot?.transition ?? 'template default')
            .join(' · '),
    Stills:
      board === undefined
        ? none
        : board.scenes
            .map((scene) => (scene.still === undefined ? '—' : `${String(scene.still.atMs)} ms`))
            .join(' · '),
    Captions:
      board === undefined
        ? none
        : board.scenes
            .map((scene) => (locale === undefined ? undefined : scene.captions[locale]) ?? '—')
            .join(' / '),
    Rendered: `${String(videos)} video(s), ${String(stills)} key still(s)`,
  };
}

/** Lines `Aspect: baseline → candidate` for every aspect that differs. */
export function kitDifferences(baseline: KitArtifacts, candidate: KitArtifacts): string[] {
  const before = aspects(baseline);
  const after = aspects(candidate);
  return Object.keys(before)
    .filter((key) => before[key] !== after[key])
    .map((key) => `${key}: ${before[key] ?? none} → ${after[key] ?? none}`);
}

const cell = (value: string): string => value.replace(/\|/g, '\\|').replace(/\n/g, ' ');

/**
 * The "Pairwise review" section of the candidate run's report, one block per saved review (T21: a run reviewed
 * against two baselines lists both); `caseIds` are its cases.
 */
export async function pairwiseSection(
  reviews: readonly PairwiseReview[],
  options: { readonly runsDir: string; readonly caseIds: readonly string[] },
): Promise<string[]> {
  const lines = ['## Pairwise review (EVALS §5.4)', ''];
  if (reviews.length === 0) {
    lines.push('Not reviewed yet (`pnpm eval review <baseline> <candidate>`).', '');
    return lines;
  }
  for (const review of reviews) {
    lines.push(...(await reviewBlock(review, options)));
  }
  return lines;
}

async function reviewBlock(
  review: PairwiseReview,
  options: { readonly runsDir: string; readonly caseIds: readonly string[] },
): Promise<string[]> {
  const { runsDir, caseIds } = options;
  const outputsOf = (run: string, caseId: string): string => join(runsDir, run, 'outputs', caseId);
  const rate = winRate(review);
  const lines: string[] = [];
  const reviewed = review.choices.filter((choice) => caseIds.includes(choice.caseId));
  lines.push(
    `${review.candidate} vs ${review.baseline}: win rate ${rate === undefined ? 'n/a' : `${String(Math.round(rate * 100))}%`} = (wins + 0.5 × ties) ÷ ${String(reviewed.length)} reviewed case(s). Unblinded below.`,
    '',
    '| Case | Chosen | Reasons | Note |',
    '|---|---|---|---|',
  );
  for (const choice of reviewed) {
    const chosen =
      choice.winner === 'tie'
        ? 'tie'
        : choice.winner === 'candidate'
          ? review.candidate
          : review.baseline;
    lines.push(
      `| ${choice.caseId} | ${chosen} | ${cell((choice.reasons ?? []).join(', ')) || '—'} | ${cell(choice.note ?? '') || '—'} |`,
    );
  }
  const baselineCases = (await readRun(runsDir, review.baseline))?.manifest.cases ?? [];
  const unreviewed = caseIds.filter(
    (id) => baselineCases.includes(id) && !reviewed.some((choice) => choice.caseId === id),
  );
  lines.push(
    '',
    ...(unreviewed.length === 0
      ? []
      : [`Not reviewed yet (both runs have a kit): ${unreviewed.join(', ')}.`, '']),
  );
  for (const choice of reviewed.filter((item) => item.winner === 'baseline')) {
    const [baseKit, candidateKit] = await Promise.all([
      loadArtifacts(outputsOf(review.baseline, choice.caseId)),
      loadArtifacts(outputsOf(review.candidate, choice.caseId)),
    ]);
    const differences = kitDifferences(baseKit, candidateKit);
    lines.push(
      `### ${choice.caseId}: ${review.baseline} won; what differs (${review.baseline} → ${review.candidate})`,
      '',
      ...(differences.length === 0
        ? ['- No difference in template, shots, transitions, music, stills or captions.']
        : differences.map((line) => `- ${cell(line)}`)),
      '',
    );
  }
  return lines;
}
