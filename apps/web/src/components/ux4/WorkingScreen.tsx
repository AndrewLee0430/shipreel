'use client';

import type { LucideIcon } from 'lucide-react';
import { Check, Clapperboard, Film, PenLine, ScanSearch, Target } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { JobPreview, JobSnapshot } from '../../lib/jobs';
import { hostOf } from '../../lib/home';
import type { LineKey, PreviewLine, PreviewModel, WorkStep } from '../../lib/working';
import {
  clock,
  editsOf,
  flagsByLine,
  hasEdits,
  previewModel,
  WORK_STEPS,
  workProgress,
} from '../../lib/working';
import { fill, Spinner, useStrings } from '../ui';
import { getKit, postJson, useUx4 } from './state';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { LineEditor } from './LineEditor';
import { SceneRow } from './SceneRow';
import { Progress } from './ui/progress';

// The UX4 working page (PRD §6 製作中, F-5, design/ux4-working.html): the 4 steps; after the brief the 20 s editable
// preview (claim, CTA, each scene's lines with live counts against their limits; an edit pauses the countdown and is
// saved as a new brief version; Render now goes on; an open rule 1/2 flag shows red and keeps Render now off until the
// line is edited, D36); once rendering starts the claim, the posts and the carousel pages show before the videos; on
// done, it opens the results page (S7-W2), with the list of files and a link in case it does not.

const POLL_MS = 1000;

/** The line icon of each step (S7-W4 U3: monochrome line icons where they help recognition, no emoji). */
const STEP_ICONS: Readonly<Record<WorkStep, LucideIcon>> = {
  reading: ScanSearch,
  brief: Target,
  planning: Clapperboard,
  rendering: Film,
};

/** The results page of a kit (S7-W2). */
export const resultsHref = (id: string): string => `/kits/${encodeURIComponent(id)}/results`;
const SAVE_DEBOUNCE_MS = 500;
const TICK_MS = 250;

/** The newer of two previews (an edit's answer can beat the poll, or the poll can be newer). */
function newer(a: JobPreview | undefined, b: JobPreview | undefined): JobPreview | undefined {
  if (a === undefined || b === undefined) {
    return a ?? b;
  }
  if (b.state === 'closed' || b.version > a.version) {
    return b;
  }
  return a.version > b.version ? a : b;
}

function PreviewEditor({
  id,
  preview,
  onPreview,
}: {
  id: string;
  preview: JobPreview;
  onPreview: (preview: JobPreview) => void;
}) {
  const { t } = useStrings();
  const s = t.ux4.working;
  const model: PreviewModel = useMemo(
    () => previewModel(preview.brief, preview.sceneText),
    [preview.brief, preview.sceneText],
  );
  const [drafts, setDrafts] = useState<ReadonlyMap<LineKey, string>>(new Map());
  const [paused, setPaused] = useState(false);
  const [saving, setSaving] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [now, setNow] = useState(() => Date.now());
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  const modelRef = useRef(model);
  modelRef.current = model;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** When the countdown was read (`at`) and when it ends (`until`). */
  const deadline = useRef<{ readonly at: number; readonly until: number } | undefined>(undefined);
  const pauseSent = useRef(false);

  // The countdown, ticking locally between polls. It never shows more than the server's time left: `now` (the last
  // tick, or the mount) can be a millisecond older than the read, which made 18 s show as 19 until the first tick.
  if (preview.state === 'counting' && preview.remainingMs !== undefined) {
    if (deadline.current === undefined) {
      const at = Date.now();
      deadline.current = { at, until: at + preview.remainingMs };
    }
  } else {
    deadline.current = undefined;
  }
  useEffect(() => {
    if (preview.state !== 'counting') {
      return;
    }
    const tick = setInterval(() => {
      setNow(Date.now());
    }, TICK_MS);
    return () => {
      clearInterval(tick);
    };
  }, [preview.state]);
  const secondsLeft =
    deadline.current === undefined
      ? Math.ceil(preview.countdownMs / 1000)
      : Math.max(
          0,
          Math.ceil((deadline.current.until - Math.max(now, deadline.current.at)) / 1000),
        );

  const save = useCallback(async (): Promise<void> => {
    clearTimeout(timer.current);
    const edits = editsOf(modelRef.current, draftsRef.current);
    if (!hasEdits(edits)) {
      return;
    }
    setSaving(true);
    const result = await postJson(`/api/kits/${encodeURIComponent(id)}/preview`, { edits });
    setSaving(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    const next = result.data as JobPreview;
    const after = previewModel(next.brief, next.sceneText);
    const textOf = new Map(
      [after.claim, after.cta, ...after.scenes.flatMap((scene) => scene.lines)].map((line) => [
        line.key,
        line.text,
      ]),
    );
    // Drafts the server now holds are done; the rest (refused, or typed meanwhile) stay on screen.
    setDrafts((current) => {
      const kept = new Map(current);
      for (const [key, value] of current) {
        if (textOf.get(key)?.trim() === value.trim()) {
          kept.delete(key);
        }
      }
      return kept;
    });
    onPreview(next);
  }, [id, onPreview]);

  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );

  const edit = (key: LineKey, value: string): void => {
    setDrafts((current) => new Map(current).set(key, value));
    setPaused(true);
    if (!pauseSent.current && preview.state === 'counting') {
      // Pause at once (PRD F-5), before the edit itself is saved.
      pauseSent.current = true;
      void postJson(`/api/kits/${encodeURIComponent(id)}/preview`, { edits: {} }).then((result) => {
        if (result.ok) {
          onPreview(result.data as JobPreview);
        }
      });
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), SAVE_DEBOUNCE_MS);
  };

  const renderNow = async (): Promise<void> => {
    setStarting(true);
    setError(undefined);
    await save();
    const result = await postJson(`/api/kits/${encodeURIComponent(id)}/render`, {});
    if (!result.ok) {
      setError(result.error);
      setStarting(false);
    }
  };

  const flags = flagsByLine(preview.blockers, preview.sceneText);
  const rejectedOf = (key: LineKey): string | undefined => {
    const found = preview.rejected.find((rejected) => rejected.field === key);
    return found === undefined ? undefined : fill(s.kept, { reason: s.keptReasons[found.reason] });
  };
  const blocked = preview.blockers.length > 0;
  const counting = preview.state === 'counting' && !paused;
  const valueOf = (line: PreviewLine): string => drafts.get(line.key) ?? line.text;
  const ctaHost = preview.brief.cta.url === undefined ? '' : hostOf(preview.brief.cta.url);

  return (
    <Card
      className="gap-[14px] border-accent p-[18px] shadow-[0_0_0_3px_#eef0ff]"
      data-testid="preview"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-[18px] font-extrabold">{s.previewTitle}</div>
          <div className="mt-[2px] text-[12px] text-muted">{s.previewHint}</div>
        </div>
        <div className="flex items-center gap-[10px]">
          {counting ? (
            <span
              role="timer"
              aria-label={fill(s.countdown, { seconds: secondsLeft })}
              className="box-border flex h-10 w-10 items-center justify-center rounded-full border-4 border-accent text-[14px] font-extrabold"
            >
              {secondsLeft}
            </span>
          ) : (
            <Badge variant={blocked ? 'flag' : 'muted'}>{s.pausedBadge}</Badge>
          )}
          <Button
            disabled={blocked || starting}
            aria-busy={starting || undefined}
            onClick={() => {
              void renderNow();
            }}
          >
            {starting ? <Spinner /> : null}
            {s.renderNow}
          </Button>
        </div>
      </div>
      {blocked ? (
        <p role="alert" className="m-0 text-[13px] font-semibold text-flag">
          {s.blocked}
        </p>
      ) : null}
      {saving ? <span className="text-[12px] text-muted">{s.saving}</span> : null}
      {error === undefined ? null : (
        <p role="alert" className="m-0 rounded-[10px] bg-red-50 px-3 py-2 text-[13px] text-warn">
          {error}
        </p>
      )}

      <div className="grid grid-cols-[120px_1fr] items-center gap-x-3 gap-y-[10px] rounded-[12px] bg-drop p-3">
        <span className="text-[13px] font-bold text-muted">{s.claim}</span>
        <LineEditor
          line={model.claim}
          label={s.claim}
          value={valueOf(model.claim)}
          flags={flags.get('claim') ?? []}
          rejected={rejectedOf('claim')}
          s={s}
          emphasis
          onChange={(value) => {
            edit('claim', value);
          }}
        />
        <span className="text-[13px] font-bold text-muted">{s.cta}</span>
        <div className="flex min-w-0 items-start gap-2">
          <div className="min-w-0 flex-1">
            <LineEditor
              line={model.cta}
              label={s.cta}
              value={valueOf(model.cta)}
              flags={flags.get('cta') ?? []}
              rejected={rejectedOf('cta')}
              s={s}
              onChange={(value) => {
                edit('cta', value);
              }}
            />
          </div>
          {ctaHost === '' ? null : (
            <span className="pt-3 text-[12px] whitespace-nowrap text-muted">
              {fill(s.ctaTo, { host: ctaHost })}
            </span>
          )}
        </div>
      </div>

      {model.scenes.length === 0 ? null : (
        <>
          <div className="mt-[2px] text-[13px] font-bold text-muted">{s.scenes}</div>
          <ol className="m-0 flex list-none flex-col gap-2 p-0">
            {model.scenes.map((scene) => (
              <SceneRow key={scene.id} scene={scene} s={s}>
                {scene.lines.map((line) => (
                  <LineEditor
                    key={line.key}
                    line={line}
                    label={`${fill(s.sceneNumber, { n: scene.number })} · ${s.fields[line.field ?? 'captions']}`}
                    value={valueOf(line)}
                    flags={flags.get(line.key) ?? []}
                    rejected={rejectedOf(line.key)}
                    s={s}
                    onChange={(value) => {
                      edit(line.key, value);
                    }}
                  />
                ))}
              </SceneRow>
            ))}
          </ol>
        </>
      )}
      <div className="rounded-[10px] border border-note-line bg-note px-[10px] py-2 text-[12px] leading-[1.45] text-note-ink">
        {s.note}
      </div>
    </Card>
  );
}

function Steps({ job, now }: { job: JobSnapshot; now: number }) {
  const { t } = useStrings();
  const s = t.ux4.working;
  const progress = workProgress(job);
  const elapsed = (now - new Date(job.startedAt).getTime()) / 1000;
  const preview = job.preview;
  const turnLine =
    preview?.state === 'blocked'
      ? s.blockedStep
      : preview?.state === 'counting'
        ? fill(s.startsIn, {
            seconds: Math.ceil((preview.remainingMs ?? preview.countdownMs) / 1000),
          })
        : s.paused;
  const icon = (step: WorkStep) => {
    const Icon = STEP_ICONS[step];
    return <Icon aria-hidden="true" className="size-4 flex-none" strokeWidth={1.75} />;
  };
  const row = (step: WorkStep, index: number) => {
    const done = index < progress.current || (index === progress.current && progress.yourTurn);
    const running = index === progress.current && !progress.yourTurn;
    return (
      <li
        key={step}
        className="flex items-start gap-3 border-b border-[#f0f1f4] py-3 last:border-b-0"
        data-step={step}
        data-status={done ? 'done' : running ? 'running' : 'todo'}
      >
        <span
          className={`flex h-[26px] w-[26px] flex-none items-center justify-center rounded-full text-[13px] font-extrabold ${done ? 'bg-ok-soft text-ok-ink' : running ? 'bg-accent text-white' : 'bg-step-todo text-placeholder'}`}
        >
          {done ? (
            <Check aria-hidden="true" className="size-4" />
          ) : running ? (
            <Spinner />
          ) : (
            index + 1
          )}
        </span>
        <div>
          <div
            className={`flex items-center gap-2 font-bold ${done || running ? '' : 'text-muted'}`}
          >
            {icon(step)}
            {s.steps[step]}
          </div>
          {done ? null : <div className="text-[12px] text-muted">{s.estimates[step]}</div>}
        </div>
      </li>
    );
  };
  return (
    <Card className="p-[18px] pb-2 md:sticky md:top-4">
      <div className="flex items-baseline justify-between">
        <div className="text-[18px] font-extrabold">{s.title}</div>
        <div className="text-[12px] text-muted">{fill(s.elapsed, { time: clock(elapsed) })}</div>
      </div>
      <Progress value={progress.percent} className="mt-3 mb-1" />
      <ol className="m-0 list-none p-0">
        {WORK_STEPS.slice(0, 2).map((step, index) => row(step, index))}
        {progress.yourTurn ? (
          <li
            className="-mx-[18px] flex items-start gap-3 bg-note px-[18px] py-3"
            data-step="your-turn"
          >
            <span className="flex h-[26px] w-[26px] flex-none items-center justify-center rounded-full bg-note-line text-[13px] font-extrabold text-note-ink">
              <PenLine aria-hidden="true" className="size-4" />
            </span>
            <div>
              <div className="font-bold">{s.yourTurn}</div>
              <div className="text-[12px] text-note-ink">{turnLine}</div>
            </div>
          </li>
        ) : null}
        {WORK_STEPS.slice(2).map((step, index) => row(step, index + 2))}
      </ol>
    </Card>
  );
}

export function WorkingScreen({ id, pollMs = POLL_MS }: { id: string; pollMs?: number }) {
  const { t } = useStrings();
  const s = t.ux4.working;
  const { navigate } = useUx4();
  const [job, setJob] = useState<JobSnapshot | undefined>();
  const [posted, setPosted] = useState<JobPreview | undefined>();
  const [missing, setMissing] = useState(false);
  const [loadError, setLoadError] = useState<string | undefined>();
  const [now, setNow] = useState(() => Date.now());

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
      setNow(Date.now());
      if (next.state === 'running') {
        timer = setTimeout(() => void poll(), pollMs);
      } else if (next.state === 'done') {
        navigate(resultsHref(id));
      }
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [id, pollMs, navigate]);

  const onPreview = useCallback((next: JobPreview) => {
    setPosted(next);
  }, []);

  if (missing) {
    return (
      <main className="mx-auto box-border w-full max-w-[1180px] px-6 pt-7 pb-14">
        <p role="alert" className="m-0 rounded-[10px] bg-red-50 px-3 py-2 text-[14px] text-warn">
          {s.missing}
        </p>
      </main>
    );
  }
  if (job === undefined) {
    return (
      <main className="mx-auto box-border w-full max-w-[1180px] px-6 pt-7 pb-14">
        {loadError === undefined ? (
          <Spinner className="text-accent" />
        ) : (
          <p role="alert" className="m-0 rounded-[10px] bg-red-50 px-3 py-2 text-[14px] text-warn">
            {loadError}
          </p>
        )}
      </main>
    );
  }

  const preview = newer(job.preview, posted);
  const open = preview !== undefined && preview.state !== 'closed' && job.state === 'running';
  const progress = workProgress({ ...job, ...(preview === undefined ? {} : { preview }) });
  const rendering = job.state === 'running' && !open && progress.current >= 2;
  const claim = job.brief?.claim ?? preview?.brief.claim;
  const fileUrl = (name: string): string =>
    `/api/kits/${encodeURIComponent(id)}/files/${name.split('/').map(encodeURIComponent).join('/')}`;

  return (
    <main className="mx-auto box-border grid w-full max-w-[1180px] items-start gap-5 px-6 pt-7 pb-14 md:grid-cols-[360px_1fr]">
      <Steps job={{ ...job, ...(preview === undefined ? {} : { preview }) }} now={now} />
      <div className="flex min-w-0 flex-col gap-4">
        {loadError === undefined ? null : (
          <p role="alert" className="m-0 rounded-[10px] bg-red-50 px-3 py-2 text-[14px] text-warn">
            {loadError}
          </p>
        )}
        {job.state === 'failed' ? (
          <p role="alert" className="m-0 rounded-[10px] bg-red-50 px-3 py-2 text-[14px] text-warn">
            {fill(s.failed, { error: job.error ?? '' })}
          </p>
        ) : null}

        {open ? <PreviewEditor id={id} preview={preview} onPreview={onPreview} /> : null}

        {(rendering || job.state === 'done') && claim !== undefined ? (
          <Card className="gap-2 p-4" data-testid="early">
            <span className="text-[13px] font-bold text-muted">{s.whatItSays}</span>
            <div className="text-[19px] font-extrabold">{claim}</div>
            {(job.early?.posts ?? []).length === 0 ? null : (
              <>
                <span className="mt-2 text-[13px] font-bold text-muted">{s.posts}</span>
                <div className="grid gap-3 md:grid-cols-2">
                  {(job.early?.posts ?? []).map((post) => (
                    <div
                      key={`${post.platform}-${post.locale}`}
                      className="rounded-[12px] border border-line p-3 text-[14px] leading-[1.5] whitespace-pre-wrap"
                    >
                      <Badge variant="muted" className="mb-2">
                        {post.platform === 'x'
                          ? 'X'
                          : post.platform === 'linkedin'
                            ? 'LinkedIn'
                            : post.platform}
                      </Badge>
                      <div>{post.text}</div>
                    </div>
                  ))}
                </div>
              </>
            )}
            {(job.early?.carousel ?? []).length === 0 ? null : (
              <>
                <span className="mt-2 text-[13px] font-bold text-muted">{s.carousel}</span>
                <div className="flex gap-2 overflow-x-auto">
                  {(job.early?.carousel ?? []).map((name, index) => (
                    <img
                      key={name}
                      src={fileUrl(name)}
                      alt={fill(s.carouselPage, { n: index + 1 })}
                      className="h-[140px] rounded-[8px] border border-line"
                    />
                  ))}
                </div>
              </>
            )}
            {rendering ? (
              <div className="mt-2 flex items-center gap-2 text-[13px] text-muted">
                <Spinner /> {s.videosRendering}
              </div>
            ) : null}
          </Card>
        ) : null}

        {job.state === 'running' && !open && !rendering ? (
          <Card className="flex-row items-center gap-3 p-4">
            <Badge variant="muted">{s.next}</Badge>
            <span className="text-[14px] text-muted">{s.nextHint}</span>
          </Card>
        ) : null}

        {job.state === 'done' ? (
          <Card className="gap-3 p-[18px]" data-testid="files">
            <div className="text-[18px] font-extrabold">{s.done}</div>
            <div className="text-[13px] text-muted">{s.doneHint}</div>
            <span className="text-[13px] font-bold text-muted">{s.files}</span>
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {job.files.map((file) => (
                <li key={file.name} className="flex items-center justify-between gap-3 text-[14px]">
                  <span className="truncate">{file.name}</span>
                  <a
                    href={fileUrl(file.name)}
                    download
                    className="shrink-0 font-semibold text-accent hover:text-accent-strong"
                  >
                    {s.download}
                  </a>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                onClick={() => {
                  navigate(resultsHref(id));
                }}
              >
                {s.seeResults}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  navigate('/create');
                }}
              >
                {s.newKit}
              </Button>
            </div>
          </Card>
        ) : null}
      </div>
    </main>
  );
}
