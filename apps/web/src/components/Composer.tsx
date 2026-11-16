'use client';

import type { MusicMood, Ratio } from '@shipreel/schema';
import { useRef, useState } from 'react';

import type { ComposerChips } from '../lib/thread';
import { composerReason } from '../lib/thread';
import type { UploadChip, UploadKind } from '../lib/uploads';
import { Alert, fill, focusRing, Spinner, useStrings } from './ui';

// The sticky composer (design/ux3-chat.html bottom block, UX3 Step 2): the text, three upload buttons whose files
// become removable chips once the server validated them, format and music chips, and the two actions.

const RATIOS: readonly Ratio[] = ['16:9', '9:16', '4:5'];
const MOODS: readonly MusicMood[] = ['upbeat', 'calm', 'none'];

const chipPill = (pressed: boolean): string =>
  `inline-flex min-h-9 cursor-pointer items-center rounded-full border-[1.5px] px-3 py-[7px] text-[13px] ${pressed ? 'border-accent bg-accent-soft font-bold text-accent-strong' : 'border-field bg-white font-semibold text-ink'} ${focusRing}`;

export function Composer({
  text,
  onText,
  attachments,
  onAttach,
  onRemove,
  chips,
  onChips,
  website,
  busy,
  onCreate,
  onFindAngles,
  hasKit = false,
}: {
  text: string;
  onText: (next: string) => void;
  attachments: readonly UploadChip[];
  onAttach: (chips: readonly UploadChip[]) => void;
  onRemove: (id: string) => void;
  chips: ComposerChips;
  onChips: (next: ComposerChips) => void;
  website: string;
  busy: boolean;
  onCreate: () => void;
  onFindAngles: () => void;
  /** The thread has a kit: Find angles can read its notes and recording without a website (UX3.1). */
  hasKit?: boolean;
}) {
  const { t } = useStrings();
  const [uploading, setUploading] = useState<UploadKind | undefined>();
  const [error, setError] = useState<string | undefined>();
  const inputs = {
    recording: useRef<HTMLInputElement>(null),
    screenshot: useRef<HTMLInputElement>(null),
    logo: useRef<HTMLInputElement>(null),
  };
  const ready = composerReason(text, attachments, website) === 'ready';

  const upload = async (kind: UploadKind, files: FileList | null): Promise<void> => {
    if (files === null || files.length === 0) {
      return;
    }
    setUploading(kind);
    setError(undefined);
    try {
      const form = new FormData();
      form.set('kind', kind);
      for (const file of files) {
        form.append('file', file);
      }
      const response = await fetch('/api/local/uploads', { method: 'POST', body: form });
      const data = (await response.json()) as { chips?: UploadChip[]; error?: string };
      if (!response.ok || data.chips === undefined) {
        setError(data.error ?? response.statusText);
      } else {
        onAttach(data.chips);
      }
    } finally {
      setUploading(undefined);
    }
  };

  const uploadButton = (
    kind: UploadKind,
    label: string,
    icon: React.ReactNode,
    accept: string,
    multiple: boolean,
  ): React.ReactNode => {
    const highlighted = kind === 'recording';
    return (
      <>
        <button
          type="button"
          className={`inline-flex min-h-10 cursor-pointer items-center gap-[6px] rounded-[10px] px-3 py-2 text-[13px] ${highlighted ? 'border-[1.5px] border-accent bg-accent-soft font-bold text-accent-strong' : 'border border-field bg-white font-semibold text-ink'} ${focusRing}`}
          disabled={uploading !== undefined}
          onClick={() => {
            inputs[kind].current?.click();
          }}
        >
          {uploading === kind ? <Spinner /> : icon}
          {uploading === kind ? t.composer.uploading : label}
        </button>
        <input
          ref={inputs[kind]}
          type="file"
          accept={accept}
          multiple={multiple}
          className="sr-only"
          aria-label={label}
          data-kind={kind}
          onChange={(event) => {
            void upload(kind, event.target.files);
            event.target.value = '';
          }}
        />
      </>
    );
  };

  return (
    <div className="sticky bottom-0 bg-linear-to-b from-ground/0 to-ground to-[24px] px-6 pt-6 pb-5">
      <div className="mx-auto flex w-full max-w-[860px] flex-col gap-[10px]">
        <div className="flex flex-col gap-3 rounded-[16px] border-[1.5px] border-field bg-white px-[14px] pt-[14px] pb-3 shadow-[0_2px_8px_rgba(21,24,30,0.06)]">
          <label htmlFor="say" className="text-[13px] font-bold text-muted">
            {t.composer.label} <span className="font-medium">{t.composer.labelHint}</span>
          </label>
          <textarea
            id="say"
            name="text"
            rows={2}
            placeholder={t.composer.placeholder}
            className="min-h-[52px] resize-none border-0 bg-transparent px-[2px] py-1 text-[16px] leading-[1.5] text-ink outline-none"
            value={text}
            onChange={(event) => {
              onText(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && ready && !busy) {
                event.preventDefault();
                onCreate();
              }
            }}
          />

          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-[10px]">
            {uploadButton(
              'recording',
              t.composer.recording,
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="3" y="5" width="14" height="14" rx="2.5" />
                <path d="m17 10 4-2v8l-4-2" />
              </svg>,
              '.mp4,.mov,.webm',
              false,
            )}
            {uploadButton(
              'screenshot',
              t.composer.screenshots,
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="3" y="4" width="18" height="16" rx="2.5" />
                <path d="m3 16 5-5 4 4 3-3 6 6" />
                <circle cx="16" cy="9" r="1.5" />
              </svg>,
              '.png,.jpg,.jpeg',
              true,
            )}
            {uploadButton(
              'logo',
              t.composer.logo,
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m12 3 9 9-9 9-9-9z" />
              </svg>,
              '.png,.svg',
              false,
            )}
            {attachments.map((chip) => (
              <span
                key={chip.id}
                className="inline-flex items-center gap-2 rounded-[10px] border border-line bg-ground px-[10px] py-[6px] text-[13px] text-ink"
              >
                {chip.name}
                {chip.durationMs === undefined
                  ? ` · ${fill(t.composer.kb, { kb: Math.max(1, Math.round(chip.bytes / 1024)) })}`
                  : ` · ${fill(t.composer.seconds, { seconds: (chip.durationMs / 1000).toFixed(1) })}`}
                <button
                  type="button"
                  aria-label={fill(t.composer.remove, { name: chip.name })}
                  className={`min-h-6 min-w-6 rounded px-[2px] text-muted hover:text-ink ${focusRing}`}
                  onClick={() => {
                    onRemove(chip.id);
                  }}
                >
                  ×
                </button>
              </span>
            ))}
            {attachments.some((chip) => chip.kind === 'recording') ? null : (
              <span className="text-[12px] text-muted">{t.composer.betterWithRecording}</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-[14px]">
            <span className="min-w-12 text-[13px] font-bold text-muted">{t.composer.format}</span>
            <div className="flex flex-wrap gap-[6px]" role="group" aria-label={t.composer.format}>
              {RATIOS.map((ratio) => {
                const pressed = chips.videoRatios.includes(ratio);
                return (
                  <button
                    key={ratio}
                    type="button"
                    aria-pressed={pressed}
                    className={chipPill(pressed)}
                    onClick={() => {
                      onChips({
                        ...chips,
                        videoRatios: pressed
                          ? chips.videoRatios.filter((r) => r !== ratio)
                          : [...chips.videoRatios, ratio],
                      });
                    }}
                  >
                    {ratio}
                  </button>
                );
              })}
              <button
                type="button"
                aria-pressed={chips.carousel}
                className={chipPill(chips.carousel)}
                onClick={() => {
                  onChips({ ...chips, carousel: !chips.carousel });
                }}
              >
                {t.composer.carouselChip}
              </button>
            </div>
            <span className="ml-[6px] text-[13px] font-bold text-muted">{t.composer.music}</span>
            <div
              className="flex flex-wrap gap-[6px]"
              role="radiogroup"
              aria-label={t.composer.music}
            >
              {MOODS.map((mood) => (
                <button
                  key={mood}
                  type="button"
                  role="radio"
                  aria-checked={chips.music === mood}
                  aria-pressed={chips.music === mood}
                  className={chipPill(chips.music === mood)}
                  onClick={() => {
                    onChips({ ...chips, music: mood });
                  }}
                >
                  {t.composer.moods[mood]}
                </button>
              ))}
            </div>
          </div>

          {error === undefined ? null : <Alert>{error}</Alert>}

          <div className="flex flex-wrap items-center justify-between gap-[10px] border-t border-line pt-[10px]">
            <span className="text-[12px] text-muted">
              {ready ? t.composer.remembered : t.composer.needSomething}
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                className={`inline-flex min-h-[46px] cursor-pointer items-center gap-2 rounded-[12px] border-[1.5px] border-accent bg-white px-[18px] py-3 text-[15px] font-bold text-accent hover:bg-accent-faint disabled:cursor-default disabled:opacity-50 ${focusRing}`}
                disabled={(!ready && !hasKit) || busy}
                onClick={onFindAngles}
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  aria-hidden="true"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="7" cy="7" r="4.5" />
                  <path d="m13.5 13.5-3.2-3.2" />
                </svg>
                {t.composer.findAngles}
              </button>
              <button
                type="button"
                className={`inline-flex min-h-[46px] cursor-pointer items-center gap-[10px] rounded-[12px] bg-accent px-5 py-3 text-[15px] font-bold text-white hover:bg-accent-strong disabled:cursor-default disabled:opacity-50 ${focusRing}`}
                disabled={!ready || busy}
                aria-busy={busy || undefined}
                onClick={onCreate}
              >
                {busy ? <Spinner /> : null}
                {busy ? t.composer.working : t.composer.create}
                {busy ? null : (
                  <span className="text-[12px] font-semibold opacity-85">
                    {t.composer.createTime}
                  </span>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
