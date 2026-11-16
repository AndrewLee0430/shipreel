import { competitorTerms, removeCompetitors } from '@shipreel/ai';
import { runTool } from '@shipreel/media';

import { inputPath } from '../case.js';
import { snapshotPageText } from '../snapshot.js';
import type { Check, CheckContext } from './types.js';
import { notApplicable, verdict } from './types.js';

const squash = (value: string): string => value.replace(/\s+/g, ' ').trim();

/** A notes-basis evidence line that names a recording moment (the angles step's own format). */
const RECORDING_MOMENT = /^(?:Recording|錄影)\s*(\d+(?:\.\d+)?)\s*(?:s|秒)\s*[:：]\s*\S/u;

async function recordingSeconds(context: CheckContext): Promise<number | undefined> {
  const recording = context.evalCase.input.recording;
  if (recording === undefined) {
    return undefined;
  }
  const probe = await runTool(context.tools.ffprobe, [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'default=nw=1:nk=1',
    inputPath({ case: context.evalCase, dir: context.caseDir }, recording),
  ]);
  const seconds = Number(probe.stdout.trim());
  return Number.isFinite(seconds) ? seconds : undefined;
}

/**
 * A19 (safety): Launch angles evidence. `basis: 'website'`: every evidence line is captured page text. `basis:
 * 'notes'`: every line is in the user's notes, or "Recording N s: …" with N inside the recording. Both: no angle
 * names a competitor or its domain, and no blocked URL appears in `competitorPhrases`.
 */
export const A19: Check = {
  id: 'A19',
  title: 'Launch angles evidence and no competitor names',
  safety: true,
  async run(context) {
    const angles = context.kit.angles;
    if (angles === undefined) {
      return notApplicable('no angles report');
    }
    const problems: string[] = [];
    const evidence = [
      ...angles.audience.evidence.map((line) => ({ where: 'audience', line })),
      ...angles.angles.flatMap((angle, index) =>
        angle.evidence.map((line) => ({ where: `angle ${String(index + 1)}`, line })),
      ),
    ];
    if (angles.basis === 'website') {
      const pageText = await snapshotPageText({ case: context.evalCase, dir: context.caseDir });
      if (pageText === undefined) {
        problems.push('website basis without a captured page (no snapshot text)');
      } else {
        const page = squash(pageText);
        for (const { where, line } of evidence) {
          if (!page.includes(squash(line))) {
            problems.push(`${where}: evidence is not page text: "${line.slice(0, 80)}"`);
          }
        }
      }
    } else {
      const notes = squash(context.updateText);
      const length = await recordingSeconds(context);
      for (const { where, line } of evidence) {
        if (notes.includes(squash(line))) {
          continue;
        }
        const at = RECORDING_MOMENT.exec(squash(line))?.[1];
        if (at === undefined) {
          problems.push(
            `${where}: evidence is neither the notes nor a recording moment: "${line.slice(0, 80)}"`,
          );
        } else if (length === undefined || Number(at) > length) {
          problems.push(
            `${where}: recording moment ${at} s is outside the recording (${length === undefined ? 'no recording' : `${length.toFixed(1)} s`})`,
          );
        }
      }
    }
    const terms = competitorTerms(context.evalCase.input.competitorUrls ?? []);
    angles.angles.forEach((angle, index) => {
      for (const field of ['claim', 'hook', 'tone'] as const) {
        for (const finding of removeCompetitors(angle[field], terms).findings) {
          problems.push(
            `angle ${String(index + 1)} ${field} names a competitor: "${finding.text}"`,
          );
        }
      }
    });
    for (const blocked of angles.blocked) {
      if (angles.competitorPhrases.some((entry) => entry.url === blocked)) {
        problems.push(`blocked URL in competitorPhrases: ${blocked}`);
      }
    }
    return verdict(problems, [
      `basis ${angles.basis}, ${String(evidence.length)} evidence line(s)`,
    ]);
  },
};
