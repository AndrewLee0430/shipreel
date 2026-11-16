'use client';

import { useId, useMemo, useState } from 'react';

import type { RejectedEdit } from '@shipreel/ai';
import { previewBlockers } from '@shipreel/schema';

import type { SceneTime } from '@shipreel/compositions';

import type { JobSnapshot } from '../../lib/jobs';
import { sceneClock } from '../../lib/results';
import type { LineKey, PreviewLine } from '../../lib/working';
import { clock, editCount, editsOf, flagsByLine, previewModel } from '../../lib/working';
import type { Strings } from '../../strings/index';
import { fill, useStrings } from '../ui';
import { LineEditor } from './LineEditor';
import type { ChangeAnswer } from './PolishBar';
import { SceneRow } from './SceneRow';
import { Button } from './ui/button';
import { Card } from './ui/card';

// "Edit wording" on the results page (PRD §6 結果頁, F-5, S7-W4 U4): full width under the versions, collapsed by
// default. The claim and the CTA on top, then one row per scene as on the working page (number, kind, time range) with
// that scene's lines side by side, each labelled; the limits are the 20 s preview's, explained in one sentence, and
// the counts stay quiet until a line is near or over its limit. Apply says how many lines it changes (disabled with
// none). S7-W5 C5: the time ranges are those of the video shown (the version and ratio in the player, from the run
// that rendered it), and clicking a scene's block pauses the video on the frame where that scene's lines are fully on
// screen; a scene the open video does not have (a changelog's portrait video drops some) says so and does nothing.

type ResultsStrings = Strings['ux4']['results'];

export function EditWording({
  job,
  busy,
  s,
  onApply,
  onSeek,
  times,
}: {
  job: JobSnapshot;
  busy: boolean;
  s: ResultsStrings;
  onApply: (edits: ReturnType<typeof editsOf>) => Promise<ChangeAnswer>;
  /** Pauses the video at this time (seconds). */
  onSeek: (seconds: number) => void;
  /** The scene times of the video shown; absent for a version made before they were recorded. */
  times?: readonly SceneTime[] | undefined;
}) {
  const { t } = useStrings();
  const w = t.ux4.working;
  const bodyId = useId();
  const brief = job.brief;
  const model = useMemo(
    () => (brief === undefined ? undefined : previewModel(brief, job.sceneText)),
    [brief, job.sceneText],
  );
  const [open, setOpen] = useState(false);
  const [drafts, setDrafts] = useState<ReadonlyMap<LineKey, string>>(new Map());
  const [rejected, setRejected] = useState<readonly RejectedEdit[]>([]);
  const [applied, setApplied] = useState(false);
  if (model === undefined || brief === undefined) {
    return null;
  }
  const flags = flagsByLine(previewBlockers(brief, job.sceneText), job.sceneText);
  const valueOf = (line: PreviewLine): string => drafts.get(line.key) ?? line.text;
  const rejectedOf = (key: LineKey): string | undefined => {
    const found = rejected.find((entry) => entry.field === key);
    return found === undefined ? undefined : fill(w.kept, { reason: w.keptReasons[found.reason] });
  };
  const edits = editsOf(model, drafts);
  const changed = editCount(edits);
  const editor = (
    line: PreviewLine,
    label: string,
    visibleLabel: string | undefined,
    emphasis = false,
  ) => (
    <LineEditor
      key={line.key}
      line={line}
      label={label}
      visibleLabel={visibleLabel}
      value={valueOf(line)}
      flags={flags.get(line.key) ?? []}
      rejected={rejectedOf(line.key)}
      s={w}
      emphasis={emphasis}
      quiet
      onChange={(value) => {
        setApplied(false);
        setDrafts((current) => new Map(current).set(line.key, value));
      }}
    />
  );
  return (
    <Card className="gap-3 p-4" data-testid="edit-wording">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => {
          setOpen(!open);
        }}
        className="flex cursor-pointer items-center justify-between gap-3 border-0 bg-transparent p-0 text-left"
      >
        <span className="text-[16px] font-extrabold">{s.editWording}</span>
        <span className="text-[13px] font-semibold text-accent">
          {open ? s.hideWording : s.showWording}
        </span>
      </button>
      {open ? (
        <div id={bodyId} className="flex flex-col gap-3">
          <p className="m-0 text-[13px] text-muted">{s.editWordingHint}</p>
          <div className="grid gap-3 rounded-[12px] bg-drop p-3 md:grid-cols-2">
            {editor(model.claim, w.claim, w.claim, true)}
            {editor(model.cta, w.cta, w.cta)}
          </div>
          {model.scenes.length === 0 ? null : (
            <ol className="m-0 flex list-none flex-col gap-3 p-0">
              {model.scenes.map((row) => {
                // Without recorded times (an older version): the text's own lengths, from the scene's start.
                const at = sceneClock(times, row.id) ?? {
                  startSeconds: row.startSeconds,
                  endSeconds: row.endSeconds,
                  seekSeconds: row.startSeconds,
                };
                const missing = times !== undefined && sceneClock(times, row.id) === undefined;
                const scene = { ...row, startSeconds: at.startSeconds, endSeconds: at.endSeconds };
                return (
                  <SceneRow
                    key={scene.id}
                    scene={scene}
                    s={w}
                    layout="row"
                    {...(missing
                      ? { note: s.sceneNotInVideo }
                      : {
                          selectLabel: fill(s.playScene, {
                            n: scene.number,
                            time: clock(at.seekSeconds),
                          }),
                          onSelect: () => {
                            onSeek(at.seekSeconds);
                          },
                        })}
                  >
                    {scene.lines.map((line) =>
                      editor(
                        line,
                        `${fill(w.sceneNumber, { n: scene.number })} · ${w.fields[line.field ?? 'captions']}`,
                        w.fields[line.field ?? 'captions'],
                      ),
                    )}
                  </SceneRow>
                );
              })}
            </ol>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] text-muted">{applied ? s.applied : ''}</span>
            <Button
              size="sm"
              disabled={busy || changed === 0}
              onClick={() => {
                void onApply(edits).then((answer) => {
                  setRejected(answer.rejected ?? []);
                  if (answer.ok) {
                    setApplied(true);
                    setDrafts(new Map());
                  }
                });
              }}
            >
              {changed === 0
                ? s.apply
                : fill(changed === 1 ? s.applyOne : s.applyCount, { count: changed })}
            </Button>
          </div>
        </div>
      ) : null}
    </Card>
  );
}
