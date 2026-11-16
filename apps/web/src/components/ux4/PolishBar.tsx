'use client';

import { useState } from 'react';

import type { RejectedEdit } from '@shipreel/ai';
import type { MusicMood, TransitionLevel } from '@shipreel/schema';

import type { JobSnapshot } from '../../lib/jobs';
import { formatOptions, hasRecording } from '../../lib/results';
import type { Strings } from '../../strings/index';
import { fill, Spinner } from '../ui';
import { Button } from './ui/button';
import { Card } from './ui/card';

// The results page's Quick polish (PRD §6 結果頁, design/ux4-stage.html, S7-W2): music Calmer / Upbeat / None (one step
// to a different track; at either end it says so and offers None), transitions, Add formats (every PRD §6 format; a
// text-only kit says a recording makes it much better) and privacy masks (Review masks). The text editor is the page's
// own "Edit wording" section since S7-W4 U4. Each change is one POST; the page shows the new version rendering while
// the old files stay downloadable.

type ResultsStrings = Strings['ux4']['results'];

/** What a change answered: the music outcome, a text edit's refused fields, or the error. */
export interface ChangeAnswer {
  readonly ok: boolean;
  readonly error?: string;
  readonly music?: {
    readonly unchanged?: 'calmest' | 'liveliest' | 'silent';
    readonly trackTitle?: string;
  };
  readonly rejected?: readonly RejectedEdit[];
}

const MUSIC: readonly MusicMood[] = ['calm', 'upbeat', 'none'];
const LEVELS: readonly TransitionLevel[] = ['fewer', 'default', 'varied'];

function Segmented<T extends string>({
  label,
  options,
  current,
  names,
  disabled,
  onPick,
}: {
  label: string;
  options: readonly T[];
  current: T | undefined;
  names: Readonly<Record<T, string>>;
  disabled: boolean;
  onPick: (value: T) => void;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex overflow-hidden rounded-[10px] border-[1.5px] border-field"
    >
      {options.map((option) => (
        <button
          key={option}
          type="button"
          aria-pressed={option === current}
          disabled={disabled}
          onClick={() => {
            onPick(option);
          }}
          className={`flex-1 cursor-pointer border-r border-field px-[6px] py-2 text-center text-[13px] font-semibold last:border-r-0 disabled:cursor-default disabled:opacity-60 ${option === current ? 'bg-accent-soft font-extrabold text-accent-strong' : 'bg-white'}`}
        >
          {names[option]}
        </button>
      ))}
    </div>
  );
}

export function PolishBar({
  job,
  busy,
  s,
  onChange,
  onReviewMasks,
}: {
  job: JobSnapshot;
  busy: boolean;
  s: ResultsStrings;
  onChange: (change: Record<string, unknown>) => Promise<ChangeAnswer>;
  onReviewMasks?: () => void;
}) {
  const [ended, setEnded] = useState<ChangeAnswer['music'] | undefined>();
  const footage = job.storyboard !== undefined;
  const videos = (job.selection?.videoRatios.length ?? 0) > 0;
  const music = job.music;
  const level = job.transitions ?? 'default';
  const boxes = Object.values(job.masks).reduce((sum, list) => sum + list.length, 0);
  const options =
    job.selection === undefined
      ? []
      : formatOptions(job.selection, {
          visual: footage,
          recording: hasRecording(job.inputs.uploads),
        });
  const changeMusic = async (mood: MusicMood): Promise<void> => {
    setEnded(undefined);
    const answer = await onChange({ music: mood });
    if (answer.ok && answer.music?.unchanged !== undefined) {
      setEnded(answer.music);
    }
  };
  const endedText =
    ended?.unchanged === undefined
      ? undefined
      : ended.unchanged === 'silent'
        ? s.silent
        : fill(ended.unchanged === 'calmest' ? s.calmest : s.liveliest, {
            title: ended.trackTitle ?? music?.trackTitle ?? '',
          });

  return (
    <Card className="gap-4 p-4" data-testid="polish">
      <div className="flex items-center gap-2 text-[16px] font-extrabold">
        {s.polish}
        {busy ? <Spinner className="text-accent" /> : null}
      </div>
      {footage && videos ? (
        <div className="flex flex-col gap-[6px]">
          <span className="text-[13px] font-bold text-muted">{s.music}</span>
          <Segmented
            label={s.music}
            options={MUSIC}
            current={music?.mood}
            names={s.musicOptions}
            disabled={busy}
            onPick={(mood) => void changeMusic(mood)}
          />
          <span className="text-[12px] text-muted" data-testid="music-now">
            {music?.trackTitle === undefined
              ? s.musicNone
              : fill(s.musicNow, { title: music.trackTitle })}
          </span>
          {endedText === undefined ? null : (
            <div
              role="status"
              className="flex flex-col gap-2 rounded-[10px] bg-note px-3 py-2 text-[12px] text-note-ink"
            >
              {endedText}
              {ended?.unchanged === 'silent' ? null : (
                <Button
                  variant="outline"
                  size="sm"
                  className="self-start"
                  disabled={busy}
                  onClick={() => void changeMusic('none')}
                >
                  {s.useNone}
                </Button>
              )}
            </div>
          )}
        </div>
      ) : null}
      {footage && videos ? (
        <div className="flex flex-col gap-[6px]">
          <span className="text-[13px] font-bold text-muted">{s.transitions}</span>
          <Segmented
            label={s.transitions}
            options={LEVELS}
            current={level}
            names={s.transitionOptions}
            disabled={busy}
            onPick={(next) => {
              if (next !== level) {
                void onChange({ transitions: next });
              }
            }}
          />
          <span className="text-[12px] text-muted">{s.transitionHints[level]}</span>
        </div>
      ) : null}
      <div className="flex flex-col gap-[6px]">
        <span className="text-[13px] font-bold text-muted">{s.addFormats}</span>
        {footage ? null : (
          <span className="rounded-[10px] bg-note px-3 py-2 text-[12px] text-note-ink">
            {s.textOnlyHint}
          </span>
        )}
        <div className="flex flex-wrap gap-[6px]" data-testid="formats">
          {options
            .filter((option) => !option.locked || footage)
            .map((option) => (
              <button
                key={option.format}
                type="button"
                data-format={option.format}
                disabled={busy || option.has || option.locked}
                title={option.format === 'gif' && option.locked ? s.gifNeedsRecording : undefined}
                onClick={() => void onChange(option.edit)}
                className={`cursor-pointer rounded-full border-[1.5px] px-3 py-[6px] text-[13px] font-semibold disabled:cursor-default ${option.has ? 'border-accent bg-accent-soft text-accent-strong' : 'border-field bg-white disabled:opacity-60'}`}
              >
                {fill(option.has ? s.hasChip : s.addChip, { format: s.formats[option.format] })}
              </button>
            ))}
        </div>
      </div>
      {footage ? (
        <div className="flex flex-col gap-[6px]">
          <span className="text-[13px] font-bold text-muted">{s.masks}</span>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] text-muted" data-testid="mask-count">
              {boxes === 0
                ? s.masksNone
                : boxes === 1
                  ? s.masksOne
                  : fill(s.masksCount, { count: boxes })}
            </span>
            {onReviewMasks === undefined ? null : (
              <Button
                variant="outline"
                size="sm"
                className="flex-none"
                disabled={busy}
                onClick={onReviewMasks}
              >
                {s.reviewMasks}
              </Button>
            )}
          </div>
        </div>
      ) : null}
      <div className="rounded-[10px] border border-note-line bg-note px-[10px] py-2 text-[12px] leading-[1.45] text-note-ink">
        {s.note}
      </div>
    </Card>
  );
}
