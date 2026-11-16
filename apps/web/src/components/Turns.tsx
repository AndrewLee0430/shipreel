'use client';

import type { LaunchAngles, MusicMood, Ratio, TransitionLevel } from '@shipreel/schema';
import { useEffect, useState } from 'react';

import type { JobEditRecord, JobFile, JobMusic, JobSnapshot } from '../lib/jobs';
import type { ResearchSnapshot } from '../lib/research';
import type { AssistantTurn, ComposerChips, FollowUpKey, UserTurn } from '../lib/thread';
import { chipSummary, followUpsFor, musicEdgeFollowUp, transitionFollowUps } from '../lib/thread';
import { fill, focusRing, Log, Spinner, useStrings } from './ui';

// The turns (design/ux3-chat.html): the user's bubble with attachment chips and the chip summary; the assistant's
// status line with result cards (video, carousel), angle cards, a question card with an inline action, or an error
// with Retry. Each turn shows the files it made (UX3.1), so an edit can be compared with what came before.

export const fileUrl = (id: string, name: string): string =>
  `/api/local/kits/${encodeURIComponent(id)}/files/${name.split('/').map(encodeURIComponent).join('/')}`;

const RATIO_OF: Record<string, string> = { '16x9': '16:9', '9x16': '9:16', '4x5': '4:5' };
const SIZE_OF: Record<string, string> = {
  '16x9': '1920×1080',
  '9x16': '1080×1920',
  '4x5': '1080×1350',
};
const cardClass =
  'flex w-full max-w-[760px] flex-col gap-3 rounded-[16px] border border-line bg-white p-4 shadow-[0_1px_2px_rgba(21,24,30,0.04)]';
const primaryLink =
  'inline-flex min-h-11 items-center rounded-[10px] bg-accent px-[14px] py-[10px] text-[14px] font-bold text-white no-underline hover:bg-accent-strong';
const secondaryLink =
  'inline-flex min-h-11 items-center rounded-[10px] border-[1.5px] border-field bg-white px-[14px] py-[10px] text-[14px] font-semibold text-ink no-underline hover:bg-ground';
const followUpClass = `inline-flex min-h-9 cursor-pointer items-center rounded-full border border-field bg-white px-3 py-[7px] text-[13px] font-semibold text-ink hover:bg-ground disabled:opacity-50 ${focusRing}`;

function elapsed(startedAt: string, now: number): string {
  const seconds = Math.max(0, Math.round((now - new Date(startedAt).getTime()) / 1000));
  return seconds < 60
    ? `${String(seconds)} s`
    : `${String(Math.floor(seconds / 60))} min ${String(seconds % 60)} s`;
}

const names = (files: readonly JobFile[]): string[] => files.map((file) => file.name);

export function UserBubble({ turn, moods }: { turn: UserTurn; moods: Record<MusicMood, string> }) {
  const { t } = useStrings();
  return (
    <div className="flex flex-col items-end gap-2">
      {turn.attachments.length === 0 ? null : (
        <div className="flex flex-wrap justify-end gap-2">
          {turn.attachments.map((chip) => (
            <span
              key={chip.id}
              className="inline-flex items-center gap-2 rounded-[10px] border border-line bg-white px-3 py-2 text-[13px] text-ink"
            >
              {chip.kind === 'logo' ? (
                <span
                  className="inline-block h-[14px] w-[14px] rounded-[3px] bg-ink"
                  aria-hidden="true"
                />
              ) : (
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  fill="none"
                  stroke="#3F3AD6"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="3" y="5" width="14" height="14" rx="2.5" />
                  <path d="m17 10 4-2v8l-4-2" />
                </svg>
              )}
              {chip.name}
              {chip.durationMs === undefined ? '' : ` · ${(chip.durationMs / 1000).toFixed(1)} s`}
            </span>
          ))}
        </div>
      )}
      <div className="max-w-[640px] rounded-[16px_16px_4px_16px] bg-accent px-[18px] py-[14px] text-[16px] leading-[1.55] text-white">
        {turn.label ?? turn.text}
      </div>
      {turn.label === undefined || turn.action === 'angles' ? (
        <span className="text-[12px] text-muted">
          {chipSummary(
            turn.chips,
            { carousel: t.turn.carousel, music: moods, angles: t.turn.anglesSummary },
            turn.action,
          )}
        </span>
      ) : null}
    </div>
  );
}

function Mark() {
  return (
    <span
      className="inline-flex h-[22px] w-[22px] flex-none items-center justify-center rounded-[6px] bg-accent"
      aria-hidden="true"
    >
      <svg width="12" height="12" viewBox="0 0 26 26">
        <path
          d="M7 16.5 12 8l3.5 6 2.5-3 3 5.5"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

export function StatusLine({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-[10px] text-[14px] text-ink-2">
      <Mark />
      <span>{children}</span>
    </div>
  );
}

/** Shown right after a turn is sent, until the server answers (UX3.1). */
export function PendingLine() {
  const { t } = useStrings();
  return (
    <div
      className="flex items-center gap-[10px] text-[14px] text-muted"
      role="status"
      aria-live="polite"
    >
      <Mark />
      <Spinner className="h-4 w-4" />
      <span>{t.turn.pending}</span>
    </div>
  );
}

function outputsOf(chips: ComposerChips, carouselLabel: string): string {
  return [
    ...chips.videoRatios.map((r) => `${r} video`),
    ...(chips.carousel ? [carouselLabel] : []),
  ].join(' + ');
}

/** "Music: Advertisements · calm" (or "Music: none"). */
function musicStatus(music: JobMusic | undefined, t: ReturnType<typeof useStrings>['t']): string {
  return music?.trackTitle === undefined
    ? t.turn.musicNone
    : fill(t.turn.music, { title: music.trackTitle, mood: music.energy ?? music.mood });
}

function FollowUps({
  keys,
  disabled,
  onFollowUp,
}: {
  keys: readonly FollowUpKey[];
  disabled: boolean;
  onFollowUp: (key: FollowUpKey) => void;
}) {
  const { t } = useStrings();
  return (
    <div className="flex flex-wrap items-center gap-2 pt-1">
      <span className="self-center text-[12px] text-muted">{t.card.try}</span>
      {keys.map((key) => (
        <button
          key={key}
          type="button"
          className={followUpClass}
          disabled={disabled}
          onClick={() => {
            onFollowUp(key);
          }}
        >
          {t.card.followUps[key]}
        </button>
      ))}
    </div>
  );
}

/** The assistant's turn for a kit: status, then the cards of what the create run made. */
export function KitTurn({
  turn,
  job,
  chips,
  now,
  onFollowUp,
  onRetry,
}: {
  turn: AssistantTurn;
  job: JobSnapshot | undefined;
  chips: ComposerChips;
  now: number;
  onFollowUp: (key: FollowUpKey) => void;
  onRetry: () => void;
}) {
  const { t } = useStrings();
  const outputs = outputsOf(chips, t.turn.carousel);
  const musicLine = (mood: MusicMood): string =>
    mood === 'none'
      ? t.turn.gotItNoMusic
      : fill(t.turn.gotItMusic, { mood: t.composer.moods[mood].toLowerCase() });
  if (job === undefined) {
    return <StatusLine>{turn.status}</StatusLine>;
  }
  if (job.state === 'failed') {
    return (
      <div className="flex flex-col gap-2">
        <StatusLine>{fill(t.turn.error, { error: job.error ?? '' })}</StatusLine>
        <button type="button" className={`${followUpClass} self-start`} onClick={onRetry}>
          {t.turn.retry}
        </button>
        <Log title={t.turn.details} lines={job.log} />
      </div>
    );
  }
  if (job.state === 'running') {
    const step = job.step === undefined ? t.turn.steps.intent : t.turn.steps[job.step];
    return (
      <div className="flex flex-col gap-2">
        <StatusLine>
          {fill(t.turn.gotIt, {
            outputs,
            locale: job.inputs.language ?? '',
            music: withTransitionsNote(musicLine(chips.music), turn.transitions, t),
          })}
        </StatusLine>
        <span className="pl-8 text-[13px] text-muted" aria-live="polite">
          {fill(t.turn.progress, { step, elapsed: elapsed(job.startedAt, now) })}
        </span>
      </div>
    );
  }
  const editRunning = job.edit?.state === 'running';
  const files = names(job.created?.files ?? job.files);
  const music = job.created?.music ?? job.music;
  const transitions = job.created?.transitions ?? turn.transitions;
  return (
    <div className="flex flex-col gap-[10px]">
      <StatusLine>
        {fill(t.turn.done, {
          time: elapsedSeconds(job.created?.pipelineSeconds ?? job.cost?.pipelineSeconds ?? 0),
          outputs,
          locale: job.inputs.language ?? '',
          music: withTransitionsNote(musicLine(music?.mood ?? chips.music), transitions, t),
        })}
      </StatusLine>
      <VideoCards
        job={job}
        files={files}
        music={music}
        ratios={chips.videoRatios}
        onFollowUp={onFollowUp}
        disabled={editRunning}
      />
      <CarouselCard job={job} files={files} />
      <FollowUps keys={followUpsFor(job)} disabled={editRunning} onFollowUp={onFollowUp} />
    </div>
  );
}

/** Adds "· Transitions: fewer" to a status line when the transitions are not the default (Q2). */
function withTransitionsNote(
  line: string,
  transitions: TransitionLevel | undefined,
  t: ReturnType<typeof useStrings>['t'],
): string {
  return transitions === undefined || transitions === 'default'
    ? line
    : `${line} · ${fill(t.turn.transitions, { level: t.turn.transitionLevels[transitions] })}`;
}

function elapsedSeconds(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return m === 0 ? `${String(s)} s` : `${String(m)} min ${String(s)} s`;
}

/** Video cards for the given files; `ratios` limits them to the ratios a turn produced. */
export function VideoCards({
  job,
  files,
  music,
  ratios,
  onFollowUp,
  disabled = false,
}: {
  job: JobSnapshot;
  files: readonly string[];
  music: JobMusic | undefined;
  ratios?: readonly Ratio[];
  /** The transition chips under each card (the two other levels, Q2). */
  onFollowUp?: (key: FollowUpKey) => void;
  disabled?: boolean;
}) {
  const { t } = useStrings();
  const tags = ratios?.map((ratio) => ratio.replace(':', 'x'));
  const videos = files.filter(
    (name) =>
      /^video-.*\.mp4$/.test(name) &&
      (tags === undefined || tags.some((tag) => name.startsWith(`video-${tag}-`))),
  );
  const seconds =
    job.videoSeconds ??
    (job.storyboard === undefined
      ? undefined
      : job.storyboard.scenes.reduce((sum, scene) => sum + scene.durationFrames, 0) / 30);
  const transitionKeys = transitionFollowUps(job.transitions);
  return (
    <>
      {videos.map((video) => {
        const tag = /^video-(\w+)-/.exec(video)?.[1] ?? '';
        const cover =
          files.find((name) => name.startsWith(`cover-${tag}-`)) ??
          names(job.files).find((name) => name.startsWith(`cover-${tag}-`));
        return (
          <section key={video} className={cardClass} aria-label={`video ${RATIO_OF[tag] ?? tag}`}>
            {/* Plain <video>: local files served by the API route (byte ranges, so it can seek). */}
            <video
              key={video}
              controls
              preload="metadata"
              src={fileUrl(job.id, video)}
              poster={cover === undefined ? undefined : fileUrl(job.id, cover)}
              className="w-full rounded-[12px] bg-player"
            />
            <div className="flex flex-wrap items-center justify-between gap-[10px]">
              <div className="flex min-w-0 flex-col gap-[2px]">
                <span className="text-[15px] font-bold text-ink">{job.brief?.claim}</span>
                <span className="text-[13px] text-muted">
                  {fill(t.card.videoMeta, {
                    ratio: RATIO_OF[tag] ?? tag,
                    seconds: seconds === undefined ? '' : seconds.toFixed(1),
                    size: SIZE_OF[tag] ?? '',
                    music:
                      music?.trackTitle === undefined
                        ? t.card.noMusic
                        : fill(t.card.musicTitle, {
                            title: music.trackTitle,
                            mood: music.energy ?? music.mood,
                          }),
                    logo:
                      job.brand?.logo === 'uploaded'
                        ? fill(t.card.logoFrom, { name: job.brand.logoName ?? 'logo' })
                        : job.brand?.logo === 'captured'
                          ? t.card.logoCaptured
                          : t.card.logoNone,
                  })}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <a href={fileUrl(job.id, video)} download className={primaryLink}>
                  {t.card.downloadMp4}
                </a>
                <WhatItSays job={job} files={names(job.files)} />
              </div>
            </div>
            {onFollowUp === undefined ? null : (
              <div className="flex flex-wrap items-center gap-2">
                {transitionKeys.map((key) => (
                  <button
                    key={key}
                    type="button"
                    className={followUpClass}
                    disabled={disabled}
                    onClick={() => {
                      onFollowUp(key);
                    }}
                  >
                    {t.card.followUps[key]}
                  </button>
                ))}
              </div>
            )}
          </section>
        );
      })}
    </>
  );
}

function WhatItSays({ job, files }: { job: JobSnapshot; files: readonly string[] }) {
  const { t } = useStrings();
  const [open, setOpen] = useState(false);
  const [texts, setTexts] = useState<Record<string, string>>({});
  const posts = files.filter((name) => /\.(txt|md)$/.test(name));
  const key = posts.join('|');
  useEffect(() => {
    if (!open) {
      return;
    }
    void Promise.all(
      posts.map(async (name) => [name, await (await fetch(fileUrl(job.id, name))).text()] as const),
    ).then((entries) => {
      setTexts(Object.fromEntries(entries));
    });
    // The joined names stand for the list.
  }, [open, job.id, key]);
  const hook = job.brief?.hooks.x ?? Object.values(job.brief?.hooks ?? {})[0];
  // Q4: the outro's tagline quoted verbatim from the user's own site, shown so they can check it.
  const outro = job.storyboard?.scenes.find(
    (scene) => scene.kind === 'cta' && scene.subtitleSource === 'own-site',
  );
  const tagline = outro?.subtitle === undefined ? undefined : Object.values(outro.subtitle)[0];
  return (
    <>
      <button
        type="button"
        className={secondaryLink}
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      >
        {open ? t.card.hide : t.card.whatItSays}
      </button>
      {open ? (
        <div className="basis-full rounded-[12px] border border-line bg-ground p-3 text-[14px] text-ink">
          <p className="m-0">
            <span className="font-bold">{t.card.claim}:</span> {job.brief?.claim}
          </p>
          {hook === undefined ? null : (
            <p className="m-0 mt-1">
              <span className="font-bold">{t.card.opening}:</span> {hook.options[hook.chosen ?? 0]}
            </p>
          )}
          {tagline === undefined ? null : (
            <p className="m-0 mt-1">
              <span className="font-bold">{t.card.tagline}:</span> {tagline}
            </p>
          )}
          {posts.map((name) => (
            <PostText key={name} name={name} text={texts[name] ?? '…'} />
          ))}
        </div>
      ) : null}
    </>
  );
}

function PostText({ name, text }: { name: string; text: string }) {
  const { t } = useStrings();
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-2 border-t border-line pt-2">
      <p className="m-0 text-[12px] text-muted">{name}</p>
      <pre className="m-0 mt-1 text-[14px] leading-[1.6] whitespace-pre-wrap text-ink">{text}</pre>
      <button
        type="button"
        className={`${followUpClass} mt-2`}
        onClick={() => {
          void navigator.clipboard.writeText(text).then(() => {
            setCopied(true);
            setTimeout(() => {
              setCopied(false);
            }, 1500);
          });
        }}
      >
        {copied ? t.card.copied : t.card.copy}
      </button>
    </div>
  );
}

export function CarouselCard({ job, files }: { job: JobSnapshot; files: readonly string[] }) {
  const { t } = useStrings();
  const pages = files.filter((name) => /^carousel-.*-\d\d\.png$/.test(name));
  const pdf = files.find((name) => /^carousel-.*\.pdf$/.test(name));
  if (pages.length === 0) {
    return null;
  }
  return (
    <section className={cardClass} aria-label="carousel">
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
        {pages.map((page) => (
          // Plain <img>: local files served by the API route.
          <img
            key={page}
            src={fileUrl(job.id, page)}
            alt={page}
            className="aspect-[4/5] w-full rounded-[8px] object-cover"
          />
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-[10px]">
        <span className="text-[13px] text-muted">
          {fill(t.card.carouselMeta, {
            pages: pages.length,
            ratio: '4:5',
            claim: job.brief?.claim ?? '',
          })}
        </span>
        <div className="flex gap-2">
          {pdf === undefined ? null : (
            <a href={fileUrl(job.id, pdf)} download className={primaryLink}>
              {t.card.downloadPdf}
            </a>
          )}
          <a href={fileUrl(job.id, pages[0] ?? '')} download className={secondaryLink}>
            {t.card.pngPages}
          </a>
        </div>
      </div>
    </section>
  );
}

/** The record of this turn's edit; turns from before UX3.1 follow the job's last edit. */
const recordOf = (turn: AssistantTurn, job: JobSnapshot): JobEditRecord | undefined =>
  turn.editId === undefined ? job.edit : job.edits.find((edit) => edit.id === turn.editId);

/** The assistant's turn for a follow-up edit on a kit: the cards of what this edit made. */
export function EditTurn({
  turn,
  job,
  now,
  onFollowUp,
}: {
  turn: AssistantTurn;
  job: JobSnapshot | undefined;
  now: number;
  onFollowUp: (key: FollowUpKey) => void;
}) {
  const { t } = useStrings();
  const record = job === undefined ? undefined : recordOf(turn, job);
  const music = record?.music ?? turn.music;
  const musicEdit = (record?.edit ?? turn.edit)?.music !== undefined;
  const transitionsEdit = (record?.edit ?? turn.edit)?.transitions;
  if (musicEdit && music?.unchanged !== undefined) {
    // Nothing rendered: say why, and offer the one move left.
    const edge = musicEdgeFollowUp(music);
    const title = music.trackTitle ?? '';
    return (
      <div className="flex flex-col gap-[10px]">
        <StatusLine>
          {music.unchanged === 'calmest'
            ? fill(t.turn.musicCalmest, { title })
            : music.unchanged === 'liveliest'
              ? fill(t.turn.musicLiveliest, { title })
              : t.turn.musicSilent}
        </StatusLine>
        {edge === undefined ? null : (
          <FollowUps
            keys={[edge]}
            disabled={job?.edit?.state === 'running'}
            onFollowUp={onFollowUp}
          />
        )}
      </div>
    );
  }
  const header = musicEdit
    ? musicStatus(music, t)
    : transitionsEdit === undefined
      ? undefined
      : fill(t.turn.transitions, { level: t.turn.transitionLevels[transitionsEdit] });
  if (job === undefined || record === undefined || record.state === 'running') {
    return (
      <div className="flex flex-col gap-2">
        <StatusLine>
          {header === undefined
            ? turn.status
            : `${header}. ${musicEdit ? t.turn.musicRendering : t.turn.transitionsRendering}`}
        </StatusLine>
        {job === undefined ? null : (
          <span className="pl-8 text-[13px] text-muted" aria-live="polite">
            {fill(t.turn.progress, {
              step: job.step === undefined ? '' : t.turn.steps[job.step],
              elapsed: elapsed(turn.id.slice(turn.id.indexOf('@') + 1), now),
            })}
          </span>
        )}
      </div>
    );
  }
  if (record.state === 'failed') {
    return <StatusLine>{fill(t.turn.error, { error: record.error ?? '' })}</StatusLine>;
  }
  const done = fill(t.turn.editDone, {
    time: `${String(record.seconds ?? 0)} s`,
    reused: record.reusedSteps.length === 0 ? t.turn.editReusedNone : record.reusedSteps.join(', '),
  });
  return (
    <div className="flex flex-col gap-[10px]">
      <StatusLine>{header === undefined ? done : `${header}. ${done}`}</StatusLine>
      {record.phases.includes('videos') ? (
        <VideoCards
          job={job}
          files={record.files}
          music={music ?? job.music}
          onFollowUp={onFollowUp}
          disabled={job.edit?.state === 'running'}
          {...(record.edit.videoRatios === undefined ? {} : { ratios: record.edit.videoRatios })}
        />
      ) : null}
      {record.phases.includes('stills') || record.phases.includes('carousel') ? (
        <CarouselCard job={job} files={record.files} />
      ) : null}
      {record.phases.includes('copy') ? <WhatItSays job={job} files={record.files} /> : null}
    </div>
  );
}

/** A question back, as a card with the one action that answers it (UX3.1). */
export function AskTurn({
  turn,
  onUseWebsite,
  onFindAngles,
  onDescribe,
}: {
  turn: AssistantTurn;
  onUseWebsite: (website: string, turn: AssistantTurn) => void;
  onFindAngles: () => void;
  onDescribe: () => void;
}) {
  const { t } = useStrings();
  const [site, setSite] = useState('');
  const question = turn.question ?? 'what';
  return (
    <section className={`${cardClass} max-w-[640px]`} aria-label="question" role="group">
      <StatusLine>{t.turn.ask[question]}</StatusLine>
      {question === 'no_site' ? (
        <form
          className="flex flex-wrap items-center gap-2 pl-8"
          onSubmit={(event) => {
            event.preventDefault();
            if (site.trim() !== '') {
              onUseWebsite(site.trim(), turn);
            }
          }}
        >
          <input
            name="website"
            type="text"
            inputMode="url"
            aria-label={t.brand.website}
            placeholder={t.brand.websitePlaceholder}
            className={`min-h-9 min-w-[220px] rounded-[8px] border border-field bg-white px-[10px] py-[6px] text-[14px] text-ink ${focusRing}`}
            value={site}
            onChange={(event) => {
              setSite(event.target.value);
            }}
          />
          <button type="submit" className={followUpClass} disabled={site.trim() === ''}>
            {t.turn.ask.useWebsite}
          </button>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2 pl-8">
          <button
            type="button"
            className={followUpClass}
            onClick={question === 'what' ? onFindAngles : onDescribe}
          >
            {question === 'what' ? t.turn.ask.findAngles : t.turn.ask.describe}
          </button>
        </div>
      )}
    </section>
  );
}

/** The assistant's turn for research: status, then three angle cards. */
export function AnglesTurn({
  turn,
  research,
  onPick,
}: {
  turn: AssistantTurn;
  research: ResearchSnapshot | undefined;
  onPick: (angles: LaunchAngles, index: number) => void;
}) {
  const { t } = useStrings();
  if (research === undefined || research.state === 'running') {
    return (
      <div className="flex flex-col gap-2">
        <StatusLine>{turn.status}</StatusLine>
        {research === undefined ? null : <Log title={t.turn.details} lines={research.log} />}
      </div>
    );
  }
  if (research.state === 'failed' || research.angles === undefined) {
    return <StatusLine>{fill(t.turn.error, { error: research.error ?? '' })}</StatusLine>;
  }
  const report = research.angles;
  const notesOnly = report.basis === 'notes';
  const read = report.competitorPhrases.map((c) => c.url.replace(/^https?:\/\//, ''));
  const blocked = report.blocked.map((u) => u.replace(/^https?:\/\//, ''));
  return (
    <div className="flex flex-col gap-[10px]">
      <StatusLine>
        {notesOnly
          ? t.turn.anglesNotesDone
          : fill(t.turn.anglesDone, {
              read: read.length === 0 ? '' : fill(t.turn.anglesRead, { urls: read.join(', ') }),
              blocked:
                blocked.length === 0
                  ? ''
                  : fill(t.turn.anglesBlocked, { urls: blocked.join(', ') }),
            })}
      </StatusLine>
      <div className="grid w-full max-w-[760px] grid-cols-1 gap-3 md:grid-cols-3">
        {report.angles.map((angle, index) => (
          <article
            key={index}
            className="flex flex-col gap-2 rounded-[12px] border-[1.5px] border-line bg-white p-[14px]"
          >
            <span className="text-[12px] font-bold tracking-[0.4px] text-muted">
              {fill(t.card.angle, { n: index + 1 })}
            </span>
            <strong className="text-[16px] leading-[1.3] text-ink">{angle.claim}</strong>
            <p className="m-0 text-[13px] leading-[1.5] text-ink-2">{angle.hook}</p>
            <span className="text-[12px] leading-[1.4] text-muted">
              {fill(notesOnly ? t.card.fromNotes : t.card.fromSite, {
                line: angle.evidence[0] ?? '',
              })}
            </span>
            {notesOnly ? (
              <span className="rounded-[8px] bg-ground px-2 py-1 text-[12px] leading-[1.4] text-ink-2">
                {t.card.notesOnly}
              </span>
            ) : null}
            <button
              type="button"
              className={`mt-auto inline-flex min-h-11 cursor-pointer items-center justify-center rounded-[8px] px-3 py-[10px] text-[14px] font-bold ${index === 0 ? 'bg-accent text-white hover:bg-accent-strong' : 'border-[1.5px] border-field bg-white text-ink hover:bg-ground'} ${focusRing}`}
              onClick={() => {
                onPick(report, index);
              }}
            >
              {t.card.makeKit}
            </button>
          </article>
        ))}
      </div>
    </div>
  );
}
