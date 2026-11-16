'use client';

import { useEffect, useRef, useState } from 'react';

import type { BrandSnapshot } from '../../lib/brand';
import { hostOf, normalizeUrl } from '../../lib/home';
import { browserStorage, uploadFile } from '../../lib/upload-client';
import type { UploadChip } from '../../lib/uploads';
import { fill, useStrings } from '../ui';
import type { BrandDraft } from './state';
import { getJson, postJson, useUx4 } from './state';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Input } from './ui/input';

// The UX4 brand bar (top of every UX4 page, design/ux4-home.html; PRD §6, F-1, F-2, F-15): the website captures on
// blur or Enter (no Set button); a logo upload overrides the captured logo; the main color can be set by hand. No "Style
// like" field (S7-W4 U1: the backend and CLI keep reference style). A blocked site says so and points to screenshots or a
// recording.

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

const POLL_MS = 1000;
const DEFAULT_COLOR = '#3f3ad6';

export function BrandBar() {
  const { t } = useStrings();
  const s = t.ux4.brand;
  const { brand, setBrand } = useUx4();
  const [logoPreview, setLogoPreview] = useState<string | undefined>();
  const [logoError, setLogoError] = useState<string | undefined>();
  const [captureError, setCaptureError] = useState<string | undefined>();
  const logoInput = useRef<HTMLInputElement>(null);
  const capture = brand.capture;

  // Poll a running capture until it settles.
  useEffect(() => {
    if (capture?.state !== 'running') {
      return;
    }
    const id = capture.id;
    const timer = setInterval(() => {
      void getJson(`/api/brand/${encodeURIComponent(id)}`).then((found) => {
        const next = found as BrandSnapshot | undefined;
        setBrand((current) =>
          current.capture?.id !== id
            ? current
            : next === undefined
              ? { ...current, capture: { ...current.capture, state: 'failed', error: 'gone' } }
              : { ...current, capture: next },
        );
      });
    }, POLL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [capture?.id, capture?.state, setBrand]);

  const startCapture = async (typed: string): Promise<void> => {
    const url = normalizeUrl(typed);
    if (url === '') {
      setBrand((current) => {
        const next: Mutable<BrandDraft> = { ...current };
        delete next.capture;
        return next;
      });
      return;
    }
    if (capture?.url === url && capture.state !== 'failed') {
      return;
    }
    setCaptureError(undefined);
    const result = await postJson('/api/brand', { url });
    if (result.ok) {
      const started = result.data as BrandSnapshot;
      setBrand((current) => ({ ...current, capture: started }));
    } else {
      setCaptureError(result.error);
    }
  };

  const uploadLogo = async (file: File | undefined): Promise<void> => {
    if (file === undefined) {
      return;
    }
    setLogoError(undefined);
    let chip: UploadChip;
    try {
      chip = await uploadFile(file, 'logo', { storage: browserStorage() });
    } catch (error: unknown) {
      setLogoError(
        error instanceof Error && error.message !== ''
          ? error.message
          : fill(s.logoUnsupported, { name: file.name }),
      );
      return;
    }
    setLogoPreview(URL.createObjectURL(file));
    setBrand((current) => ({ ...current, logo: chip }));
  };

  const colors =
    brand.color === undefined
      ? (capture?.colors ?? [])
      : [brand.color, ...(capture?.colors ?? []).filter((color) => color !== brand.color)];
  const host = hostOf(normalizeUrl(brand.website));

  return (
    <div className="border-b border-line bg-white">
      <div
        className="flex flex-wrap items-center gap-[18px] px-8 py-3 text-[13px]"
        role="group"
        aria-label={s.label}
      >
        <label className="flex items-center gap-2">
          <span className="font-bold whitespace-nowrap text-muted">{s.website}</span>
          <span className="relative flex items-center">
            <Input
              name="website"
              inputMode="url"
              className={`w-[220px] ${capture?.state === 'captured' ? 'border-drop-line' : ''}`}
              placeholder={s.websitePlaceholder}
              value={brand.website}
              onChange={(event) => {
                const website = event.target.value;
                setBrand((current) => ({ ...current, website }));
              }}
              onBlur={(event) => {
                void startCapture(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void startCapture(event.currentTarget.value);
                }
              }}
            />
          </span>
          {capture?.state === 'running' ? <Badge variant="muted">{s.capturing}</Badge> : null}
          {capture?.state === 'captured' ? <Badge variant="ok">{s.captured}</Badge> : null}
        </label>

        <div className="flex items-center gap-2">
          <span className="font-bold text-muted">{s.logo}</span>
          {brand.logo !== undefined ? (
            <>
              {logoPreview === undefined ? null : (
                <img src={logoPreview} alt="" className="h-7 w-7 rounded-[7px] object-contain" />
              )}
              <span className="text-[12px] text-muted">
                {fill(s.logoUploaded, { name: brand.logo.name })}
              </span>
              <button
                type="button"
                aria-label={s.removeLogo}
                className="min-h-6 min-w-6 rounded px-[2px] text-[16px] text-muted hover:text-ink"
                onClick={() => {
                  setLogoPreview(undefined);
                  setBrand((current) => {
                    const next: Mutable<BrandDraft> = { ...current };
                    delete next.logo;
                    return next;
                  });
                }}
              >
                ×
              </button>
            </>
          ) : capture?.state === 'captured' && capture.logo ? (
            <>
              <img
                src={`/api/brand/${encodeURIComponent(capture.id)}/logo`}
                alt=""
                className="h-7 w-7 rounded-[7px] object-contain"
              />
              <span className="text-[12px] text-muted">{s.logoCaptured}</span>
            </>
          ) : (
            <span className="text-[12px] text-muted">{s.logoNone}</span>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              logoInput.current?.click();
            }}
          >
            {capture?.logo === true || brand.logo !== undefined ? s.uploadToOverride : s.uploadLogo}
          </Button>
          <input
            ref={logoInput}
            type="file"
            accept=".png,.svg"
            className="sr-only"
            aria-label={s.uploadLogo}
            onChange={(event) => {
              void uploadLogo(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
        </div>

        <div className="flex items-center gap-2">
          <span className="font-bold text-muted">{s.colors}</span>
          {colors.slice(0, 3).map((color) => (
            <span
              key={color}
              className="inline-block h-4 w-4 rounded-[5px] border border-black/10"
              style={{ background: color }}
              aria-hidden="true"
            />
          ))}
          <input
            type="color"
            aria-label={s.colorPick}
            className="h-7 w-9 cursor-pointer rounded-[7px] border border-field bg-white p-[2px]"
            value={brand.color ?? capture?.colors[0] ?? DEFAULT_COLOR}
            onChange={(event) => {
              const color = event.target.value.toLowerCase();
              setBrand((current) => ({ ...current, color }));
            }}
          />
        </div>
      </div>
      {capture?.state === 'blocked' ? (
        <p role="status" className="bg-note px-8 py-2 text-[13px] text-note-ink">
          {fill(s.blocked, {
            host,
            reason: capture.reason === undefined ? '' : s.reasons[capture.reason],
          })}
        </p>
      ) : null}
      {capture?.state === 'failed' || captureError !== undefined ? (
        <p role="alert" className="bg-red-50 px-8 py-2 text-[13px] text-warn">
          {fill(s.failed, { host, error: captureError ?? capture?.error ?? '' })}
        </p>
      ) : null}
      {logoError === undefined ? null : (
        <p role="alert" className="bg-red-50 px-8 py-2 text-[13px] text-warn">
          {logoError}
        </p>
      )}
    </div>
  );
}
