'use client';

import type { LaunchAngles } from '@shipreel/schema';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { JobSnapshot } from '../lib/jobs';
import type { ResearchSnapshot } from '../lib/research';
import type {
  AssistantTurn,
  ComposerChips,
  FollowUpKey,
  ThreadMemory,
  Turn,
  UserTurn,
} from '../lib/thread';
import {
  DEFAULT_CHIPS,
  EMPTY_MEMORY,
  followUpEdit,
  textForAngle,
  threadProgressKey,
} from '../lib/thread';
import type { TurnResult } from '../lib/turns';
import type { UploadChip } from '../lib/uploads';
import { BrandBar } from './BrandBar';
import { Composer } from './Composer';
import { EnvBanner } from './EnvBanner';
import {
  AnglesTurn,
  AskTurn,
  EditTurn,
  KitTurn,
  PendingLine,
  StatusLine,
  UserBubble,
} from './Turns';
import { fill, focusRing, Header, useStrings } from './ui';

// The one page (design/ux3-chat.html, UX3): header, brand bar, the thread of turns, the sticky composer. The
// thread lives in this component's state for the browser session; kits and research live in the server process.
// UX3.1: a pending line right after every send, the newest turn scrolled into view, questions as cards with an
// inline action (the brand bar's website field lights up when the answer is a website).

const POLL_MS = 1500;
let counter = 0;
const nextId = (prefix: string): string =>
  `${prefix}-${String(++counter)}-${Date.now().toString(36)}`;

export function Thread() {
  const { t } = useStrings();
  const [memory, setMemory] = useState<ThreadMemory>(EMPTY_MEMORY);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<UploadChip[]>([]);
  const [chips, setChips] = useState<ComposerChips>(DEFAULT_CHIPS);
  const [jobs, setJobs] = useState<Record<string, JobSnapshot>>({});
  const [research, setResearch] = useState<Record<string, ResearchSnapshot>>({});
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const bottom = useRef<HTMLDivElement>(null);

  const refreshJob = useCallback(async (id: string) => {
    const response = await fetch(`/api/local/kits/${encodeURIComponent(id)}`);
    if (response.ok) {
      const job = (await response.json()) as JobSnapshot;
      setJobs((current) => ({ ...current, [id]: job }));
    }
  }, []);
  const refreshResearch = useCallback(async (id: string) => {
    const response = await fetch(`/api/local/research/${encodeURIComponent(id)}`);
    if (response.ok) {
      const snapshot = (await response.json()) as ResearchSnapshot;
      setResearch((current) => ({ ...current, [id]: snapshot }));
    }
  }, []);

  const activeJobs = Object.values(jobs).filter(
    (job) => job.state === 'running' || job.edits.some((edit) => edit.state === 'running'),
  );
  const activeResearch = Object.values(research).filter((r) => r.state === 'running');
  const active = activeJobs.length > 0 || activeResearch.length > 0;
  useEffect(() => {
    if (!active) {
      return undefined;
    }
    const timer = setInterval(() => {
      setNow(Date.now());
      for (const job of activeJobs) {
        void refreshJob(job.id);
      }
      for (const r of activeResearch) {
        void refreshResearch(r.id);
      }
    }, POLL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [active, activeJobs, activeResearch, refreshJob, refreshResearch]);

  // The newest turn (or the result that just arrived) stays in view. The page's end, not the last turn's: the sticky
  // composer covers the bottom of the viewport until the page is scrolled all the way down.
  const progress = threadProgressKey(turns, busy, jobs, research);
  useEffect(() => {
    if (bottom.current === null) {
      return;
    }
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
  }, [progress]);

  const append = (...next: Turn[]): void => {
    setTurns((current) => [...current, ...next]);
  };

  const post = async (
    form: FormData,
    user: UserTurn,
    statusFor: (result: TurnResult) => string,
    website: string = memory.website,
    extra: Pick<AssistantTurn, 'transitions'> = {},
  ): Promise<void> => {
    form.set('productUrl', website);
    form.set('referenceUrl', memory.referenceUrl);
    if (memory.lastKitId !== undefined) {
      form.set('lastKitId', memory.lastKitId);
    }
    setBusy(true);
    append(user);
    try {
      const response = await fetch('/api/local/turns', { method: 'POST', body: form });
      const data = (await response.json()) as TurnResult | { error: string };
      if ('error' in data) {
        append({
          id: nextId('a'),
          role: 'assistant',
          kind: 'error',
          status: data.error,
          error: data.error,
          retryOf: user.id,
        });
        return;
      }
      const base = {
        id: `${nextId('a')}@${new Date().toISOString()}`,
        role: 'assistant' as const,
        status: statusFor(data),
      };
      if (data.kind === 'create') {
        setJobs((current) => ({ ...current, [data.job.id]: data.job }));
        setMemory((m) => ({ ...m, lastKitId: data.job.id, lastChips: user.chips }));
        append({ ...base, ...extra, kind: 'create', kitId: data.job.id });
      } else if (data.kind === 'edit') {
        void refreshJob(data.kitId);
        const transitions = data.edit.transitions;
        if (transitions !== undefined) {
          // The thread keeps the transition level for later create turns (Q2).
          setMemory((m) => ({ ...m, transitions }));
        }
        append({
          ...base,
          kind: 'edit',
          kitId: data.kitId,
          edit: data.edit,
          editId: data.editId,
          ...(data.music === undefined ? {} : { music: data.music }),
        });
      } else if (data.kind === 'angles') {
        setResearch((current) => ({ ...current, [data.research.id]: data.research }));
        append({ ...base, kind: 'angles', researchId: data.research.id });
      } else {
        append({ ...base, kind: 'ask', question: data.question, retryOf: user.id });
      }
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      append({
        id: nextId('a'),
        role: 'assistant',
        kind: 'error',
        status: message,
        error: message,
        retryOf: user.id,
      });
    } finally {
      setBusy(false);
    }
  };

  const composerForm = (action: 'create' | 'angles', turnText: string = text): FormData => {
    const form = new FormData();
    form.set('action', action);
    form.set('text', turnText);
    for (const chip of attachments) {
      form.append('uploadIds', chip.id);
    }
    if (memory.logo !== undefined && !attachments.some((c) => c.kind === 'logo')) {
      form.append('uploadIds', memory.logo.id);
    }
    for (const ratio of chips.videoRatios) {
      form.append('video', ratio);
    }
    if (chips.carousel) {
      form.set('carousel', 'on');
    }
    form.set('music', chips.music);
    form.set('transitions', memory.transitions);
    form.set('language', 'auto');
    return form;
  };

  const anglesStatus = (website: string): string =>
    website === '' ? t.turn.anglesNotesStatus : fill(t.turn.anglesStatus, { competitors: '' });

  const createTurn = (): void => {
    const user: UserTurn = {
      id: nextId('u'),
      role: 'user',
      text,
      attachments,
      chips,
      action: 'create',
    };
    const logo = attachments.find((c) => c.kind === 'logo');
    if (logo !== undefined) {
      setMemory((m) => ({ ...m, logo }));
    }
    void post(
      composerForm('create'),
      user,
      (result) =>
        result.kind === 'create'
          ? fill(t.turn.gotIt, {
              outputs: [
                ...chips.videoRatios.map((r) => `${r} video`),
                ...(chips.carousel ? [t.turn.carousel] : []),
              ].join(' + '),
              locale: result.job.inputs.language ?? '',
              music:
                chips.music === 'none'
                  ? t.turn.gotItNoMusic
                  : fill(t.turn.gotItMusic, { mood: t.composer.moods[chips.music].toLowerCase() }),
            })
          : result.kind === 'edit'
            ? t.turn.editStatus.generic
            : result.kind === 'angles'
              ? anglesStatus(memory.website)
              : t.turn.ask[result.question],
      memory.website,
      { transitions: memory.transitions },
    );
    setText('');
    setAttachments((current) => current.filter((c) => c.kind === 'logo'));
  };

  const anglesTurn = (website: string = memory.website, turnText: string = text): void => {
    const user: UserTurn = {
      id: nextId('u'),
      role: 'user',
      text: turnText,
      attachments,
      chips,
      action: 'angles',
      label: turnText.trim() === '' ? t.composer.findAngles : undefined,
    };
    void post(
      composerForm('angles', turnText),
      user,
      (result) => (result.kind === 'ask' ? t.turn.ask[result.question] : anglesStatus(website)),
      website,
    );
    setText('');
  };

  const followUp = (key: FollowUpKey): void => {
    const edit = followUpEdit(key);
    const user: UserTurn = {
      id: nextId('u'),
      role: 'user',
      text: '',
      attachments: [],
      chips,
      label: t.card.followUps[key],
      action: 'edit',
    };
    const form = new FormData();
    form.set('action', 'edit');
    form.set('edit', JSON.stringify(edit));
    form.set('music', chips.music);
    void post(form, user, () =>
      edit.transitions !== undefined
        ? fill(t.turn.transitions, { level: t.turn.transitionLevels[edit.transitions] })
        : edit.music !== undefined
          ? fill(t.turn.editStatus.music, { mood: t.composer.moods[edit.music].toLowerCase() })
          : edit.videoRatios !== undefined
            ? fill(t.turn.editStatus.ratio, { ratios: edit.videoRatios.join(', ') })
            : edit.carousel === true
              ? t.turn.editStatus.carousel
              : edit.copyPlatforms !== undefined
                ? fill(t.turn.editStatus.copy, {
                    platforms: edit.copyPlatforms.join(', ').toUpperCase(),
                  })
                : t.turn.editStatus.generic,
    );
  };

  const pickAngle = (angles: LaunchAngles, index: number): void => {
    const notes =
      turns
        .filter((turn): turn is UserTurn => turn.role === 'user' && turn.label === undefined)
        .at(-1)?.text ?? '';
    setText(textForAngle(notes, angles, index));
    const angle = angles.angles[index];
    if (angle !== undefined) {
      setChips((c) => ({ ...c, videoRatios: [...angle.suggestedRatios] }));
    }
    document.getElementById('say')?.focus();
  };

  const retry = (turn: AssistantTurn): void => {
    const user = turns.find((candidate): candidate is UserTurn => candidate.id === turn.retryOf);
    if (user === undefined) {
      return;
    }
    setText(user.text);
    setAttachments([...user.attachments]);
    setChips(user.chips);
    document.getElementById('say')?.focus();
  };

  /** The ask card's website field: remember it in the brand bar, then run the asking turn again with it. */
  const answerWithWebsite = (website: string, turn: AssistantTurn): void => {
    setMemory((m) => ({ ...m, website }));
    const user = turns.find((candidate): candidate is UserTurn => candidate.id === turn.retryOf);
    if (user?.action === 'create') {
      setText(user.text);
      document.getElementById('say')?.focus();
      return;
    }
    anglesTurn(website, user?.text ?? '');
  };

  const newThread = (): void => {
    setMemory(EMPTY_MEMORY);
    setTurns([]);
    setText('');
    setAttachments([]);
    setChips(DEFAULT_CHIPS);
  };

  const lastKit = memory.lastKitId === undefined ? undefined : jobs[memory.lastKitId];
  const lastTurn = turns.at(-1);
  const needsWebsite =
    memory.website === '' &&
    lastTurn?.role === 'assistant' &&
    lastTurn.kind === 'ask' &&
    lastTurn.question === 'no_site';

  return (
    <div className="flex min-h-screen flex-col">
      <Header onNewThread={newThread} />
      <BrandBar
        website={memory.website}
        referenceUrl={memory.referenceUrl}
        logo={memory.logo}
        lastKit={lastKit}
        highlight={needsWebsite}
        onChange={({ website, referenceUrl }) => {
          setMemory((m) => ({ ...m, website, referenceUrl }));
        }}
      />
      <main className="mx-auto box-border flex w-full max-w-[860px] flex-1 flex-col gap-[22px] px-6 pt-7 pb-6">
        <EnvBanner />
        {turns.length === 0 ? (
          <section className="flex flex-col items-start gap-3 py-10">
            <h1 className="m-0 text-[28px] leading-[1.15] font-extrabold tracking-[-0.5px] text-ink">
              {t.empty.heading}
            </h1>
            <p className="m-0 max-w-[560px] text-[15px] leading-[1.55] text-muted">
              {t.empty.body}
            </p>
            <button
              type="button"
              className={`inline-flex min-h-9 cursor-pointer items-center gap-[6px] rounded-full border border-field bg-white px-3 py-[7px] text-[13px] font-semibold text-ink hover:bg-ground ${focusRing}`}
              onClick={() => {
                anglesTurn();
              }}
              disabled={busy}
            >
              {t.empty.findAngles}
            </button>
          </section>
        ) : null}
        {turns.map((turn) =>
          turn.role === 'user' ? (
            <UserBubble key={turn.id} turn={turn} moods={t.composer.moods} />
          ) : (
            <div key={turn.id} className="flex flex-col items-start gap-[10px]">
              {turn.kind === 'create' && turn.kitId !== undefined ? (
                <KitTurn
                  turn={turn}
                  job={jobs[turn.kitId]}
                  chips={turnChips(turns, turn)}
                  now={now}
                  onFollowUp={followUp}
                  onRetry={() => {
                    retry(turn);
                  }}
                />
              ) : turn.kind === 'edit' && turn.kitId !== undefined ? (
                <EditTurn turn={turn} job={jobs[turn.kitId]} now={now} onFollowUp={followUp} />
              ) : turn.kind === 'angles' && turn.researchId !== undefined ? (
                <AnglesTurn turn={turn} research={research[turn.researchId]} onPick={pickAngle} />
              ) : turn.kind === 'ask' ? (
                <AskTurn
                  turn={turn}
                  onUseWebsite={answerWithWebsite}
                  onFindAngles={() => {
                    anglesTurn();
                  }}
                  onDescribe={() => {
                    document.getElementById('say')?.focus();
                  }}
                />
              ) : (
                <div className="flex flex-col gap-2">
                  <StatusLine>{fill(t.turn.error, { error: turn.error ?? '' })}</StatusLine>
                  <button
                    type="button"
                    className={`inline-flex min-h-9 cursor-pointer items-center rounded-full border border-field bg-white px-3 py-[7px] text-[13px] font-semibold text-ink hover:bg-ground ${focusRing}`}
                    onClick={() => {
                      retry(turn);
                    }}
                  >
                    {t.turn.retry}
                  </button>
                </div>
              )}
            </div>
          ),
        )}
        {busy ? <PendingLine /> : null}
        <div ref={bottom} />
      </main>
      <Composer
        text={text}
        onText={setText}
        attachments={attachments}
        onAttach={(fresh) => {
          setAttachments((current) => [
            ...current.filter((c) => !fresh.some((f) => f.kind === 'logo' && c.kind === 'logo')),
            ...fresh,
          ]);
        }}
        onRemove={(id) => {
          setAttachments((current) => current.filter((c) => c.id !== id));
          setMemory((m) => (m.logo?.id === id ? { ...m, logo: undefined } : m));
        }}
        chips={chips}
        onChips={setChips}
        website={memory.website}
        busy={busy}
        hasKit={memory.lastKitId !== undefined}
        onCreate={createTurn}
        onFindAngles={() => {
          anglesTurn();
        }}
      />
    </div>
  );
}

/** The chips of the user turn that produced an assistant turn (the one just before it). */
function turnChips(turns: readonly Turn[], turn: AssistantTurn): ComposerChips {
  const index = turns.indexOf(turn);
  for (let i = index - 1; i >= 0; i -= 1) {
    const candidate = turns[i];
    if (candidate?.role === 'user') {
      return candidate.chips;
    }
  }
  return DEFAULT_CHIPS;
}
