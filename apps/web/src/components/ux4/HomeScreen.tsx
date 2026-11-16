'use client';

import { Upload } from 'lucide-react';
import { useRef, useState } from 'react';

import type { FormatKey, HomeProblem } from '../../lib/home';
import {
  effectiveFormats,
  FORMAT_KEYS,
  homeProblem,
  isLocked,
  primaryAction,
  SCREENSHOTS_MAX,
  SHARP_WIDTH,
  TEXT_MAX,
  toggleFormat,
  uploadKindOf,
} from '../../lib/home';
import { browserStorage, uploadFile, UploadInterrupted } from '../../lib/upload-client';
import type { UploadChip, UploadKind } from '../../lib/uploads';
import { fill, Spinner, useStrings } from '../ui';
import { kitRequestOf, postJson, textOnlyOf, useUx4 } from './state';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { Progress } from './ui/progress';
import { Switch } from './ui/switch';
import { Textarea } from './ui/textarea';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';

// The UX4 home (PRD §6 首頁, design/ux4-home.html): the drop zone (a recording ≤ 90 s or ≤ 10 screenshots, validated
// on the server with packages/media), "What did you ship?" with the numbers hint, the 5 format chips (video and
// carousel locked for text only, L0), and the "Find angles first" toggle that switches the primary button (the
// angles come from the website and the notes; no competitor fields, S7-W4 U2). No music or transition controls
// (changed on results). Uploads are signed and resumable (S7-W3); no emoji, a line icon marks the drop zone (U3).

const chipClass = (on: boolean, locked: boolean): string =>
  `inline-flex min-h-9 items-center gap-[6px] rounded-full border-[1.5px] px-3 py-[7px] text-[13px] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:outline-none ${
    locked
      ? 'cursor-not-allowed border-dashed border-field bg-chip-lock font-semibold text-placeholder'
      : on
        ? 'cursor-pointer border-accent bg-accent-soft font-bold text-accent-strong'
        : 'cursor-pointer border-field bg-white font-semibold text-ink'
  }`;

const LockIcon = () => (
  <svg
    width="12"
    height="12"
    viewBox="0 0 24 24"
    aria-hidden="true"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
  >
    <rect x="5" y="11" width="14" height="10" rx="2" />
    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
  </svg>
);

export function HomeScreen() {
  const { t } = useStrings();
  const s = t.ux4.home;
  const { brand, draft, setDraft, navigate } = useUx4();
  const [uploading, setUploading] = useState(false);
  /** The file being sent and how far (S7-W3: signed, resumable uploads). */
  const [progress, setProgress] = useState<{ name: string; percent: number } | undefined>();
  /** Files left when an upload stopped part-way; Resume sends them again from where storage stopped. */
  const [paused, setPaused] = useState<
    { files: readonly File[]; name: string; percent: number } | undefined
  >();
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const textOnly = textOnlyOf(brand, draft);
  const formats = effectiveFormats(draft.formats, textOnly);
  const problem = homeProblem({ text: draft.text, formats, uploading });
  const action = primaryAction(draft.findAngles);
  const soft = draft.uploads.some(
    (upload) =>
      upload.kind === 'recording' && upload.width !== undefined && upload.width < SHARP_WIDTH,
  );

  const upload = async (files: readonly File[]): Promise<void> => {
    if (files.length === 0) {
      return;
    }
    setError(undefined);
    const byKind = new Map<UploadKind, File[]>();
    for (const file of files) {
      const kind = uploadKindOf(file.name);
      if (kind === undefined) {
        setError(fill(s.unsupported, { name: file.name }));
        return;
      }
      byKind.set(kind, [...(byKind.get(kind) ?? []), file]);
    }
    const screenshots =
      draft.uploads.filter((chip) => chip.kind === 'screenshot').length +
      (byKind.get('screenshot')?.length ?? 0);
    if (screenshots > SCREENSHOTS_MAX) {
      setError(s.tooManyScreenshots);
      return;
    }
    // One recording per kit: a new one replaces the old (the drop zone draws one card).
    const queue = [...byKind].flatMap(([kind, group]) =>
      (kind === 'recording' ? group.slice(-1) : group).map((file) => ({ kind, file })),
    );
    setUploading(true);
    setPaused(undefined);
    const storage = browserStorage();
    try {
      for (const [index, { kind, file }] of queue.entries()) {
        let chip: UploadChip;
        try {
          chip = await uploadFile(file, kind, {
            storage,
            onProgress: (sent, total) => {
              setProgress({
                name: file.name,
                percent: Math.floor((sent * 100) / Math.max(1, total)),
              });
            },
          });
        } catch (caught: unknown) {
          if (caught instanceof UploadInterrupted) {
            setPaused({
              files: queue.slice(index).map((entry) => entry.file),
              name: file.name,
              percent: Math.floor((caught.sent * 100) / Math.max(1, caught.total)),
            });
          } else {
            setError(caught instanceof Error ? caught.message : String(caught));
          }
          return;
        }
        setDraft((current) => ({
          ...current,
          uploads: [
            ...current.uploads.filter(
              (other) => kind !== 'recording' || other.kind !== 'recording',
            ),
            chip,
          ],
        }));
      }
    } finally {
      setUploading(false);
      setProgress(undefined);
    }
  };

  const go = async (): Promise<void> => {
    if (problem !== undefined) {
      return;
    }
    setBusy(true);
    setError(undefined);
    const result = await postJson(
      action === 'create' ? '/api/kits' : '/api/research',
      kitRequestOf(brand, draft),
    );
    if (result.ok) {
      const { id } = result.data as { id: string };
      navigate(
        action === 'create'
          ? `/kits/${encodeURIComponent(id)}`
          : `/angles/${encodeURIComponent(id)}`,
      );
    } else {
      setError(result.error);
      setBusy(false);
    }
  };

  const problemText: Record<HomeProblem, string> = {
    text: s.needText,
    too_long: s.tooLong,
    formats: s.needFormat,
    uploading: s.uploading,
  };

  return (
    <main className="mx-auto box-border flex w-full max-w-[960px] flex-col gap-[18px] px-6 pt-9 pb-14">
      <div>
        <h1 className="m-0 text-[36px] leading-[1.1] font-extrabold tracking-[-0.6px]">
          {s.heading}
        </h1>
        <p className="mt-2 mb-0 text-[16px] text-muted">{s.lead}</p>
      </div>

      <Card className="gap-[18px] p-[22px]">
        <div
          data-testid="drop-zone"
          className={`flex flex-wrap items-center gap-[22px] rounded-[14px] border-2 border-dashed p-[22px] ${dragging ? 'border-accent bg-accent-soft' : 'border-drop-line bg-drop'}`}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => {
            setDragging(false);
          }}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            void upload([...event.dataTransfer.files]);
          }}
        >
          <div className="flex min-w-[240px] flex-1 flex-col gap-2">
            <div className="flex items-center gap-[10px] text-[18px] font-extrabold">
              <Upload aria-hidden="true" className="size-[26px] text-accent" strokeWidth={1.8} />
              {s.drop}
            </div>
            <div className="text-[14px] text-muted">{s.dropHint}</div>
            <div>
              <Button
                variant="outline"
                size="sm"
                disabled={uploading}
                onClick={() => {
                  fileInput.current?.click();
                }}
              >
                {uploading ? <Spinner /> : null}
                {uploading ? s.checking : s.browse}
              </Button>
              {progress === undefined ? null : (
                <div className="mt-2 flex flex-col gap-1" data-testid="upload-progress">
                  <Progress value={progress.percent} />
                  <span className="text-[12px] text-muted">
                    {fill(s.uploadProgress, { name: progress.name, percent: progress.percent })}
                  </span>
                </div>
              )}
              {paused === undefined ? null : (
                <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="upload-paused">
                  <span role="status" className="text-[12px] text-note-ink">
                    {fill(s.uploadPaused, { name: paused.name, percent: paused.percent })}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={uploading}
                    onClick={() => {
                      void upload(paused.files);
                    }}
                  >
                    {s.resumeUpload}
                  </Button>
                </div>
              )}
              <input
                ref={fileInput}
                type="file"
                multiple
                accept=".mp4,.mov,.webm,.png,.jpg,.jpeg"
                className="sr-only"
                aria-label={s.browse}
                onChange={(event) => {
                  void upload([...(event.target.files ?? [])]);
                  event.target.value = '';
                }}
              />
            </div>
          </div>
          {draft.uploads.length === 0 ? null : (
            <ul className="m-0 flex w-[300px] list-none flex-col gap-2 p-0">
              {draft.uploads.map((chip) => (
                <li key={chip.id}>
                  <Card className="flex-row items-center gap-[10px] p-[10px]">
                    <div className="flex min-w-0 flex-col gap-1">
                      <div className="truncate text-[14px] font-bold">{chip.name}</div>
                      <div className="text-[12px] text-muted">
                        {chip.kind === 'recording'
                          ? fill(s.recordingMeta, {
                              seconds: ((chip.durationMs ?? 0) / 1000).toFixed(1),
                              width: chip.width ?? '?',
                              height: chip.height ?? '?',
                            })
                          : fill(s.screenshotMeta, {
                              width: chip.width ?? '?',
                              height: chip.height ?? '?',
                            })}
                      </div>
                      <div className="flex items-center gap-[6px]">
                        <Badge>{chip.kind === 'recording' ? s.recording : s.screenshot}</Badge>
                        <button
                          type="button"
                          aria-label={fill(s.remove, { name: chip.name })}
                          className="min-h-6 min-w-6 rounded border-0 bg-transparent text-[16px] text-muted hover:text-ink"
                          onClick={() => {
                            setDraft((current) => ({
                              ...current,
                              uploads: current.uploads.filter((other) => other.id !== chip.id),
                            }));
                          }}
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  </Card>
                </li>
              ))}
            </ul>
          )}
        </div>
        {soft ? <div className="-mt-2 text-[12px] text-muted">{s.soft}</div> : null}

        <div className="flex flex-col gap-2">
          <label htmlFor="what-shipped" className="text-[13px] font-bold text-muted">
            {s.textLabel}
          </label>
          <Textarea
            id="what-shipped"
            name="text"
            maxLength={TEXT_MAX}
            placeholder={s.textPlaceholder}
            value={draft.text}
            onChange={(event) => {
              const text = event.target.value;
              setDraft((current) => ({ ...current, text }));
            }}
          />
          <div className="text-[12px] text-muted">{s.numbersHint}</div>
        </div>

        <div className="flex flex-col gap-2">
          <div
            className="flex flex-wrap items-center gap-[10px]"
            role="group"
            aria-label={s.youGet}
          >
            <span className="min-w-[76px] text-[13px] font-bold text-muted">{s.youGet}</span>
            {FORMAT_KEYS.map((format: FormatKey) => {
              const locked = isLocked(format, textOnly);
              const on = !locked && draft.formats.includes(format);
              const label = s.formats[format];
              return (
                <button
                  key={format}
                  type="button"
                  aria-pressed={on}
                  aria-disabled={locked || undefined}
                  aria-label={locked ? fill(s.lockedFormat, { label }) : label}
                  data-locked={locked ? 'true' : undefined}
                  className={chipClass(on, locked)}
                  onClick={() => {
                    if (!locked) {
                      setDraft((current) => ({
                        ...current,
                        formats: toggleFormat(current.formats, format),
                      }));
                    }
                  }}
                >
                  {locked ? <LockIcon /> : null}
                  {label}
                </button>
              );
            })}
          </div>
          {textOnly ? (
            <div className="rounded-[10px] border border-note-line bg-note px-[10px] py-2 text-[12px] leading-[1.45] text-note-ink">
              {s.unlock}
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-line pt-[14px]">
          <div className="flex items-center gap-[10px]">
            <Switch
              id="find-angles"
              checked={draft.findAngles}
              onCheckedChange={(findAngles) => {
                setDraft((current) => ({ ...current, findAngles }));
              }}
            />
            <label htmlFor="find-angles" className="cursor-pointer text-[14px] font-bold">
              {s.findAngles}
            </label>
            <span className="text-[12px] text-muted">{s.research}</span>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={s.researchInfoLabel}
                  className="flex h-[18px] w-[18px] items-center justify-center rounded-full border-[1.5px] border-placeholder text-[11px] font-extrabold text-muted"
                >
                  i
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom" align="start">
                {s.researchInfo}
              </TooltipContent>
            </Tooltip>
          </div>
          <Button
            disabled={problem !== undefined || busy}
            aria-busy={busy || undefined}
            onClick={() => {
              void go();
            }}
          >
            {busy ? <Spinner /> : null}
            {busy ? s.starting : action === 'create' ? s.create : s.angles}
            {busy ? null : (
              <span className="text-[12px] font-semibold opacity-85">
                {action === 'create' ? s.createTime : s.anglesTime}
              </span>
            )}
          </Button>
        </div>

        {problem === 'formats' || problem === 'too_long' ? (
          <p className="m-0 text-[12px] text-muted">{problemText[problem]}</p>
        ) : null}
        {error === undefined ? null : (
          <p role="alert" className="m-0 rounded-[10px] bg-red-50 px-3 py-2 text-[14px] text-warn">
            {error}
          </p>
        )}
      </Card>
    </main>
  );
}
