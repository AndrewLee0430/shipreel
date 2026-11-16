'use client';

import type { LucideIcon } from 'lucide-react';
import { FileText, Image, MessageSquareText, Video } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { CopyPlatform } from '@shipreel/schema';

import type { JobSnapshot, KitVersion, VersionChange } from '../../lib/jobs';
import type { ResultsTab } from '../../lib/results';
import {
  baseName,
  fileUrl,
  msClock,
  renderingVersion,
  shownVersion,
  tabFiles,
  tabsOf,
  versionList,
  zipUrl,
} from '../../lib/results';
import type { Strings } from '../../strings/index';
import { fill, Spinner, useStrings } from '../ui';
import type { ChangeAnswer } from './PolishBar';
import { PolishBar } from './PolishBar';
import { EditWording } from './EditWording';
import { MaskDialog } from './MaskDialog';
import { PostsPanel } from './PostsPanel';
import { getKit, useUx4 } from './state';
import { Button } from './ui/button';
import { Card } from './ui/card';

// The UX4 results page (PRD §6 結果頁, design/ux4-stage.html, S7-W2 R2/R4): the claim, the selected version and the
// language; Download all (.zip) of that version; tabs per rendered video ratio, the carousel PDF, Posts & changelog and
// (when such files exist) GIF & cards; the player with the track name; a read-only For / Proof moment / CTA card from
// the brief; the versions, newest first and collapsed after 5; and the Quick polish bar. A change renders in the
// background as a new version: the page keeps showing the version picked (its files stay downloadable) and opens the
// new one when it is done. No Kits nav until packages/db (R4).

const POLL_MS = 1000;

type ResultsStrings = Strings['ux4']['results'];

/** The label of a version (R2). */
export function changeLabel(change: VersionChange, s: ResultsStrings): string {
  switch (change.kind) {
    case 'created':
      return s.changes.created;
    case 'music': {
      const label = s.changes.music[change.change];
      return change.trackTitle === undefined
        ? label
        : fill(s.changes.musicTrack, { label, title: change.trackTitle });
    }
    case 'transitions':
      return s.changes.transitions[change.level];
    case 'formats':
      return fill(s.changes.added, {
        formats: change.added.map((format) => s.formats[format]).join(', '),
      });
    case 'masks':
      return change.boxes === 0
        ? s.changes.masksNone
        : change.boxes === 1
          ? s.changes.masksOne
          : fill(s.changes.masks, { count: change.boxes });
    case 'text':
      return s.changes.text;
    case 'hooks':
      return Object.entries(change.hooks)
        .map(([platform, index]) =>
          fill(s.changes.hooks, {
            platform: s.platforms[platform as CopyPlatform],
            n: index + 1,
          }),
        )
        .join(', ');
    case 'edit':
      return s.changes.edit;
  }
}

/** The line icon of each tab (S7-W4 U3). */
const TAB_ICONS: Readonly<Record<ResultsTab['kind'], LucideIcon>> = {
  video: Video,
  carousel: FileText,
  posts: MessageSquareText,
  stills: Image,
};

function tabLabel(tab: ResultsTab, s: ResultsStrings): string {
  return tab.kind === 'video' ? fill(s.tabs.video, { ratio: tab.ratio }) : s.tabs[tab.kind];
}

function TabIcon({ kind }: { kind: ResultsTab['kind'] }) {
  const Icon = TAB_ICONS[kind];
  return <Icon aria-hidden="true" className="size-4 flex-none" strokeWidth={1.75} />;
}

function Versions({
  job,
  shown,
  s,
  onPick,
}: {
  job: JobSnapshot;
  shown: KitVersion;
  s: ResultsStrings;
  onPick: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const list = versionList(job.versions, expanded);
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="versions">
      <span className="text-[13px] font-bold text-muted">{s.versions}</span>
      {list.shown.map((version) => (
        <button
          key={version.id}
          type="button"
          aria-pressed={version.id === shown.id}
          data-version={version.id}
          onClick={() => {
            onPick(version.id);
          }}
          className={`flex cursor-pointer items-center gap-1 rounded-full border-[1.5px] px-3 py-[6px] text-[13px] font-semibold ${version.id === shown.id ? 'border-accent bg-accent-soft text-accent-strong' : 'border-field bg-white'}`}
        >
          {fill(s.versionChip, { n: version.number, label: changeLabel(version.change, s) })}
          {version.state === 'running' ? (
            <>
              <Spinner /> <span className="text-muted">{s.renderingChip}</span>
            </>
          ) : version.state === 'failed' ? (
            <span className="text-flag">{s.failedChip}</span>
          ) : null}
        </button>
      ))}
      {list.hidden > 0 || expanded ? (
        <Button
          variant="link"
          size="inline"
          onClick={() => {
            setExpanded(!expanded);
          }}
        >
          {expanded ? s.showLess : fill(s.showMore, { count: list.hidden })}
        </Button>
      ) : null}
      <span className="text-[12px] text-muted">{s.versionsHint}</span>
    </div>
  );
}

function TabPanel({
  id,
  job,
  tab,
  files,
  canSwitch,
  busy,
  s,
  onSwitch,
  videoRef,
}: {
  id: string;
  job: JobSnapshot;
  tab: ResultsTab;
  files: readonly string[];
  canSwitch: boolean;
  busy: boolean;
  s: ResultsStrings;
  onSwitch: (platform: CopyPlatform, index: number) => void;
  /** The player, for "Edit wording" to play a scene from its start. */
  videoRef: RefObject<HTMLVideoElement | null>;
}) {
  if (tab.kind === 'posts') {
    return (
      <PostsPanel
        id={id}
        files={files}
        brief={job.brief}
        skipped={job.skipped}
        canSwitch={canSwitch}
        busy={busy}
        s={s}
        onSwitch={onSwitch}
      />
    );
  }
  const of = tabFiles(files, tab);
  const download = (name: string) => (
    <a
      key={name}
      href={fileUrl(id, name)}
      download={baseName(name)}
      className="text-[13px] font-semibold text-accent hover:text-accent-strong"
    >
      {fill(`${s.download} {name}`, { name: baseName(name) })}
    </a>
  );
  if (tab.kind === 'video') {
    return (
      <div className="flex flex-col gap-2" data-testid="player">
        {of.main === undefined ? null : (
          <video
            ref={videoRef}
            key={of.main}
            controls
            preload="metadata"
            aria-label={fill(s.videoLabel, { ratio: tab.ratio })}
            src={fileUrl(id, of.main)}
            {...(of.images[0] === undefined ? {} : { poster: fileUrl(id, of.images[0]) })}
            className="max-h-[560px] w-full rounded-[10px] bg-ink"
          />
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-muted">
          <span data-testid="track">
            {job.music?.trackTitle === undefined
              ? s.noMusic
              : fill(s.track, { title: job.music.trackTitle })}
          </span>
          <div className="flex flex-wrap gap-3">{of.all.map(download)}</div>
        </div>
      </div>
    );
  }
  return (
    <div
      className="flex flex-col gap-3"
      data-testid={tab.kind === 'carousel' ? 'carousel' : 'stills'}
    >
      <div className="flex gap-2 overflow-x-auto">
        {of.images.map((name, index) => (
          <img
            key={name}
            src={fileUrl(id, name)}
            alt={tab.kind === 'carousel' ? fill(s.pageLabel, { n: index + 1 }) : baseName(name)}
            className="h-[220px] rounded-[8px] border border-line"
          />
        ))}
      </div>
      <div className="flex flex-wrap gap-3">
        {of.all.filter((name) => !of.images.includes(name) || tab.kind === 'stills').map(download)}
      </div>
    </div>
  );
}

export function ResultsScreen({ id, pollMs = POLL_MS }: { id: string; pollMs?: number }) {
  const { t } = useStrings();
  const s = t.ux4.results;
  const { navigate } = useUx4();
  const [job, setJob] = useState<JobSnapshot | undefined>();
  const [missing, setMissing] = useState(false);
  const [loadError, setLoadError] = useState<string | undefined>();
  const [picked, setPicked] = useState<string | undefined>();
  const [tabKey, setTabKey] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [posting, setPosting] = useState(false);
  const [round, setRound] = useState(0);
  const [masksOpen, setMasksOpen] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  /**
   * Where "Edit wording" asked the player to go (a new object per click, so the same scene seeks again): the player
   * pauses there, on the frame where the scene's lines are fully on screen (S7-W5 C5).
   */
  const [seek, setSeek] = useState<{ readonly at: number } | undefined>();

  useEffect(() => {
    const video = videoRef.current;
    if (seek === undefined || video === null) {
      return;
    }
    video.pause();
    video.currentTime = seek.at;
    try {
      video.scrollIntoView({ block: 'center', behavior: 'smooth' });
    } catch {
      // No layout to scroll (jsdom).
    }
  }, [seek, tabKey]);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async (): Promise<void> => {
      const found = await getKit(id);
      if (stopped) {
        return;
      }
      if (found.kind === 'missing') {
        setMissing(true);
        return;
      }
      if (found.kind === 'error') {
        // The database or storage is down (S7-W3): say so and try again.
        setLoadError(found.error);
        timer = setTimeout(() => void poll(), pollMs * 5);
        return;
      }
      setLoadError(undefined);
      const next = found.job;
      setJob(next);
      if (next.state === 'running' || renderingVersion(next) !== undefined) {
        timer = setTimeout(() => void poll(), pollMs);
      }
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [id, pollMs, round]);

  /** One change (S7-W2): 202 starts a new version, which opens when it is done. */
  const change = useCallback(
    async (body: Record<string, unknown>): Promise<ChangeAnswer> => {
      setPosting(true);
      setError(undefined);
      let answer: ChangeAnswer;
      try {
        const response = await fetch(`/api/kits/${encodeURIComponent(id)}/edits`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        const data = (await response.json()) as Omit<ChangeAnswer, 'ok'> & { versionId?: string };
        answer = { ...data, ok: response.ok };
        if (response.ok && data.versionId !== undefined) {
          setPicked(undefined);
        }
      } catch (caught: unknown) {
        answer = { ok: false, error: caught instanceof Error ? caught.message : String(caught) };
      }
      setPosting(false);
      if (!answer.ok && answer.error !== undefined) {
        setError(fill(s.failed, { error: answer.error }));
      }
      setRound((n) => n + 1);
      return answer;
    },
    [id, s.failed],
  );

  const shell = (children: ReactNode) => (
    <main className="mx-auto box-border flex w-full max-w-[1220px] flex-col gap-[14px] px-6 pt-6 pb-14">
      {children}
    </main>
  );
  if (missing) {
    return shell(
      <p role="alert" className="m-0 rounded-[10px] bg-red-50 px-3 py-2 text-[14px] text-warn">
        {s.missing}
      </p>,
    );
  }
  if (job === undefined) {
    return shell(
      loadError === undefined ? (
        <Spinner className="text-accent" />
      ) : (
        <p role="alert" className="m-0 rounded-[10px] bg-red-50 px-3 py-2 text-[14px] text-warn">
          {loadError}
        </p>
      ),
    );
  }
  if (job.state !== 'done' || job.versions.length === 0) {
    return shell(
      <Card className="flex-row items-center justify-between gap-3 p-4">
        <span className="text-[14px]">
          {job.state === 'failed' ? (job.error ?? '') : s.stillWorking}
        </span>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            navigate(`/kits/${encodeURIComponent(id)}`);
          }}
        >
          {s.backToWorking}
        </Button>
      </Card>,
    );
  }

  const version = shownVersion(job.versions, picked) ?? job.versions[0];
  if (version === undefined) {
    return null;
  }
  const rendering = renderingVersion(job);
  const busy = posting || rendering !== undefined;
  const newest = [...job.versions].reverse().find((candidate) => candidate.state === 'done');
  const tabs = tabsOf(version.files, job.skipped.length);
  const tab = tabs.find((candidate) => candidate.key === tabKey) ?? tabs[0];
  const of = tab?.kind === 'video' ? tabFiles(version.files, tab) : undefined;
  const locale = job.selection?.locales[0] ?? 'en';
  const brief = job.brief;
  const failed = [...job.versions].reverse().find((candidate) => candidate.state === 'failed');

  return shell(
    <>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="m-0 text-[24px] font-extrabold tracking-[-0.3px]">{brief?.claim ?? ''}</h1>
          <div className="mt-1 text-[13px] text-muted">
            {fill(s.subtitle, { version: version.number, language: s.languages[locale] })}
          </div>
        </div>
        <div className="flex gap-[10px]">
          <Button variant="outline" size="sm" asChild>
            <a href={zipUrl(id, version.id)} data-testid="zip">
              {s.downloadAll}
            </a>
          </Button>
          {of?.main === undefined ? null : (
            <Button size="sm" asChild>
              <a href={fileUrl(id, of.main)} download={baseName(of.main)}>
                {s.downloadMp4}
              </a>
            </Button>
          )}
        </div>
      </div>

      {rendering === undefined ? null : (
        <p
          role="status"
          className="m-0 flex items-center gap-2 rounded-[10px] bg-note px-3 py-2 text-[13px] text-note-ink"
        >
          <Spinner /> {fill(s.renderingHint, { n: rendering.number })}
        </p>
      )}
      {failed?.error === undefined || failed !== job.versions.at(-1) ? null : (
        <p role="alert" className="m-0 rounded-[10px] bg-red-50 px-3 py-2 text-[13px] text-warn">
          {fill(s.failedVersion, { n: failed.number, error: failed.error })}
        </p>
      )}
      {loadError === undefined ? null : (
        <p role="alert" className="m-0 rounded-[10px] bg-red-50 px-3 py-2 text-[14px] text-warn">
          {loadError}
        </p>
      )}
      {error === undefined ? null : (
        <p role="alert" className="m-0 rounded-[10px] bg-red-50 px-3 py-2 text-[13px] text-warn">
          {error}
        </p>
      )}

      <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-line">
        {tabs.map((candidate) => (
          <button
            key={candidate.key}
            type="button"
            role="tab"
            aria-selected={candidate.key === tab?.key}
            onClick={() => {
              setTabKey(candidate.key);
            }}
            className={`flex cursor-pointer items-center gap-2 border-b-[3px] px-3 py-2 text-[14px] font-semibold whitespace-nowrap ${candidate.key === tab?.key ? 'border-accent text-ink' : 'border-transparent text-muted'}`}
          >
            <TabIcon kind={candidate.kind} />
            {tabLabel(candidate, s)}
          </button>
        ))}
      </div>

      <div className="grid items-start gap-[18px] md:grid-cols-[1fr_330px]">
        <div className="flex min-w-0 flex-col gap-3">
          {tab === undefined ? null : (
            <Card className="p-3" role="tabpanel">
              <TabPanel
                id={id}
                job={job}
                tab={tab}
                files={version.files}
                canSwitch={version.id === newest?.id}
                busy={busy}
                s={s}
                onSwitch={(platform, index) => void change({ hooks: { [platform]: index } })}
                videoRef={videoRef}
              />
            </Card>
          )}
          {brief === undefined ? null : (
            <Card className="flex-row flex-wrap gap-6 p-[14px] text-[14px]" data-testid="brief">
              <div>
                <span className="text-[12px] font-bold text-muted">{s.brief.for}</span>
                <div>
                  {s.audiences[brief.audience]}
                  {brief.audienceNote === undefined ? '' : ` · ${brief.audienceNote}`}
                </div>
              </div>
              {brief.proofMoment === undefined ? null : (
                <div>
                  <span className="text-[12px] font-bold text-muted">{s.brief.proof}</span>
                  <div>
                    {fill(s.proofAt, {
                      time: msClock(brief.proofMoment.atMs),
                      reason: brief.proofMoment.reason,
                    })}
                  </div>
                </div>
              )}
              <div>
                <span className="text-[12px] font-bold text-muted">{s.brief.cta}</span>
                <div>{brief.cta.label}</div>
              </div>
            </Card>
          )}
          <Versions job={job} shown={version} s={s} onPick={setPicked} />
        </div>
        <PolishBar
          job={job}
          busy={busy}
          s={s}
          onChange={change}
          onReviewMasks={() => {
            setMasksOpen(true);
          }}
        />
      </div>
      {job.storyboard === undefined ? null : (
        <EditWording
          job={job}
          busy={busy}
          s={s}
          onApply={(edits) => change({ text: edits })}
          times={
            version.sceneTimes?.[
              (tab?.kind === 'video' ? tab : tabs.find((candidate) => candidate.kind === 'video'))
                ?.ratio ?? '16:9'
            ]
          }
          onSeek={(seconds) => {
            // A scene plays in the open video tab, else the first one.
            const video = tabs.find((candidate) => candidate.kind === 'video');
            if (tab?.kind !== 'video' && video !== undefined) {
              setTabKey(video.key);
            }
            setSeek({ at: seconds });
          }}
        />
      )}
      {masksOpen ? (
        <MaskDialog
          id={id}
          onClose={() => {
            setMasksOpen(false);
          }}
          onApply={(masks) => change({ masks })}
        />
      ) : null}
    </>,
  );
}
