'use client';

import { useEffect, useState } from 'react';

import type { LaunchAngle } from '@shipreel/schema';

import { hostOf } from '../../lib/home';
import type { ResearchSnapshot } from '../../lib/research';
import { fill, Spinner, useStrings } from '../ui';
import { getJson, kitRequestOf, postJson, useUx4 } from './state';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card } from './ui/card';

// The UX4 angles page (PRD §6 角度頁, F-4, design/ux4-angles.html): who it is for, the competitor phrases to avoid
// (hidden for angles from the notes only, whose cards say so), and 3 angle cards. "Use this angle" starts the kit with
// the angle's claim, hook and tone and the formats chosen on home (the card's suggested format is a hint); nothing
// renders before it. "None fit — edit my notes" goes back to home with the input kept.

const POLL_MS = 1000;

export function AnglesScreen({ id }: { id: string }) {
  const { t } = useStrings();
  const s = t.ux4.angles;
  const { brand, draft, navigate } = useUx4();
  const [research, setResearch] = useState<ResearchSnapshot | undefined>();
  const [missing, setMissing] = useState(false);
  const [starting, setStarting] = useState<number | undefined>();
  const [error, setError] = useState<string | undefined>();

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async (): Promise<void> => {
      const next = (await getJson(`/api/research/${encodeURIComponent(id)}`)) as
        ResearchSnapshot | undefined;
      if (stopped) {
        return;
      }
      if (next === undefined) {
        setMissing(true);
        return;
      }
      setResearch(next);
      if (next.state === 'running') {
        timer = setTimeout(() => void poll(), POLL_MS);
      }
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [id]);

  const back = (): void => {
    navigate('/create');
  };

  const pickAngle = async (angle: LaunchAngle, index: number): Promise<void> => {
    if (draft.text.trim() === '') {
      setError(s.missingDraft);
      return;
    }
    setStarting(index);
    setError(undefined);
    const result = await postJson(
      '/api/kits',
      kitRequestOf(brand, draft, {
        source: `${id}#${String(index + 1)}`,
        claim: angle.claim,
        hook: angle.hook,
        tone: angle.tone,
      }),
    );
    if (result.ok) {
      navigate(`/kits/${encodeURIComponent((result.data as { id: string }).id)}`);
    } else {
      setError(result.error);
      setStarting(undefined);
    }
  };

  const backLink = (
    <button
      type="button"
      className="self-start border-0 bg-transparent p-0 text-[14px] font-semibold text-muted hover:text-ink"
      onClick={back}
    >
      {s.back}
    </button>
  );

  if (missing || research?.state === 'failed') {
    return (
      <main className="mx-auto box-border flex w-full max-w-[1080px] flex-col gap-[18px] px-6 pt-8 pb-14">
        {backLink}
        <p role="alert" className="m-0 rounded-[10px] bg-red-50 px-3 py-2 text-[14px] text-warn">
          {missing ? s.missing : fill(s.failed, { error: research?.error ?? '' })}
        </p>
      </main>
    );
  }

  const angles = research?.state === 'done' ? research.angles : undefined;
  if (angles === undefined) {
    return (
      <main className="mx-auto box-border flex w-full max-w-[1080px] flex-col gap-[18px] px-6 pt-8 pb-14">
        {backLink}
        <Card className="flex-row items-center gap-3 p-[18px]" role="status">
          <Spinner className="text-accent" />
          <div>
            <div className="text-[16px] font-extrabold">{s.finding}</div>
            <div className="text-[13px] text-muted">{s.findingHint}</div>
          </div>
        </Card>
      </main>
    );
  }

  const notesOnly = angles.basis === 'notes';
  const source = notesOnly ? s.sourceNotes : s.sourceSite;
  const seconds = Math.round(research?.cost?.wallSeconds ?? 0);
  const phrases = angles.competitorPhrases.flatMap((competitor) => competitor.phrases);
  // UX4 sends no competitors (S7-W4 U2): the competitor card shows only when competitor pages were read or tried.
  const competitors = angles.competitorPhrases.length > 0 || angles.blocked.length > 0;

  return (
    <main className="mx-auto box-border flex w-full max-w-[1080px] flex-col gap-[18px] px-6 pt-8 pb-14">
      {backLink}
      <div>
        <h1 className="m-0 text-[30px] font-extrabold tracking-[-0.4px]">{s.heading}</h1>
        <p className="mt-[6px] mb-0 text-[15px] text-muted">
          {notesOnly || angles.productUrl === undefined
            ? fill(s.fromNotes, { seconds })
            : competitors
              ? fill(s.fromSite, {
                  host: hostOf(angles.productUrl),
                  competitors: angles.competitorPhrases.length,
                  seconds,
                })
              : fill(s.fromSiteOnly, { host: hostOf(angles.productUrl), seconds })}
        </p>
      </div>

      <div className={`grid gap-4 ${notesOnly || !competitors ? '' : 'md:grid-cols-[1fr_1.4fr]'}`}>
        <Card className="gap-2 p-4" data-testid="audience">
          <span className="text-[13px] font-bold text-muted">{s.audience}</span>
          <div className="font-bold">{angles.audience.note}</div>
          {angles.audience.evidence[0] === undefined ? null : (
            <div className="text-[12px] text-muted">
              {fill(s.quote, { line: angles.audience.evidence[0], source })}
            </div>
          )}
        </Card>
        {notesOnly || !competitors ? null : (
          <Card className="gap-2 p-4" data-testid="competitors">
            <span className="text-[13px] font-bold text-muted">{s.competitorsSay}</span>
            {phrases.length === 0 ? (
              <div className="text-[13px] text-muted">{s.noPhrases}</div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {phrases.map((phrase) => (
                  <span
                    key={phrase}
                    className="inline-flex min-h-[30px] items-center rounded-full border-[1.5px] border-field bg-white px-3 text-[13px] font-semibold"
                  >
                    {phrase}
                  </span>
                ))}
              </div>
            )}
            {angles.blocked.length === 0 ? null : (
              <div className="text-[12px] text-muted">
                {fill(s.blocked, { urls: angles.blocked.map(hostOf).join(', ') })}
              </div>
            )}
          </Card>
        )}
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        {angles.angles.map((angle, index) => (
          <Card key={angle.claim} className="gap-[10px] p-[18px]" data-testid="angle-card">
            <Badge>{fill(s.angle, { n: index + 1 })}</Badge>
            <div className="text-[19px] leading-[1.3] font-extrabold">{angle.claim}</div>
            <div className="text-[14px] leading-[1.5]">
              <b>{s.hook}</b> {angle.hook}
            </div>
            <div className="text-[12px] text-muted">
              {fill(s.toneAndFormat, {
                tone: angle.tone,
                formats: angle.suggestedRatios.join(' + '),
              })}
            </div>
            {angle.evidence.map((line) => (
              <div key={line} className="border-l-[3px] border-line pl-2 text-[12px] text-muted">
                {fill(s.evidence, { line })}
              </div>
            ))}
            {notesOnly ? <div className="text-[12px] text-note-ink">{s.notesOnly}</div> : null}
            <Button
              size="sm"
              className="mt-auto self-start"
              disabled={starting !== undefined}
              aria-busy={starting === index || undefined}
              onClick={() => {
                void pickAngle(angle, index);
              }}
            >
              {starting === index ? <Spinner /> : null}
              {starting === index ? s.starting : s.use}
            </Button>
          </Card>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" size="sm" onClick={back}>
          {s.noneFit}
        </Button>
        <span className="text-[12px] text-muted">{s.useHint}</span>
      </div>
      {error === undefined ? null : (
        <p role="alert" className="m-0 rounded-[10px] bg-red-50 px-3 py-2 text-[14px] text-warn">
          {error}
        </p>
      )}
    </main>
  );
}
