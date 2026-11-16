'use client';

import { useState } from 'react';

import type { JobSnapshot } from '../lib/jobs';
import type { UploadChip } from '../lib/uploads';
import { fill, focusRing, useStrings } from './ui';

// The brand context bar (design/ux3-chat.html, UX3 Step 1): website (set once per thread, https:// added), the
// captured logo and accent swatches once a kit ran, "Style like <reference>", and Change.

const pillClass =
  'inline-flex items-center gap-[6px] rounded-full border border-line bg-ground px-[10px] py-[6px]';
const fieldClass = `min-h-9 rounded-[8px] border border-field bg-white px-[10px] py-[6px] text-[13px] text-ink ${focusRing}`;

export function hostOf(url: string): string {
  return url.replace(/^[a-z]+:\/\//i, '').replace(/\/$/, '');
}

export function BrandBar({
  website,
  referenceUrl,
  logo,
  lastKit,
  onChange,
  highlight = false,
}: {
  website: string;
  referenceUrl: string;
  logo?: UploadChip;
  lastKit?: JobSnapshot;
  onChange: (next: { website: string; referenceUrl: string }) => void;
  /** An open question needs the website (UX3.1): show the field and mark it. */
  highlight?: boolean;
}) {
  const { t } = useStrings();
  const [editing, setEditing] = useState(website === '' && referenceUrl === '');
  const [draftSite, setDraftSite] = useState(website);
  const [draftRef, setDraftRef] = useState(referenceUrl);
  const brand = lastKit?.brand;
  const colors = brand?.colors ?? [];

  if (editing || highlight) {
    return (
      <form
        className="flex flex-wrap items-center justify-center gap-[10px] border-b border-line bg-white px-6 py-[10px] text-[13px] text-muted"
        onSubmit={(event) => {
          event.preventDefault();
          onChange({ website: draftSite.trim(), referenceUrl: draftRef.trim() });
          setEditing(false);
        }}
      >
        <label className="flex items-center gap-2">
          <span className="font-bold text-ink">{t.brand.website}</span>
          <input
            name="website"
            type="text"
            inputMode="url"
            placeholder={t.brand.websitePlaceholder}
            className={highlight ? `${fieldClass} border-accent ring-2 ring-accent` : fieldClass}
            data-highlight={highlight ? 'true' : undefined}
            value={draftSite}
            onChange={(event) => {
              setDraftSite(event.target.value);
            }}
          />
        </label>
        <label className="flex items-center gap-2">
          <span>{t.brand.styleLike}</span>
          <input
            name="referenceUrl"
            type="text"
            inputMode="url"
            placeholder={t.brand.styleLikePlaceholder}
            className={fieldClass}
            value={draftRef}
            onChange={(event) => {
              setDraftRef(event.target.value);
            }}
          />
        </label>
        <button
          type="submit"
          className={`inline-flex min-h-9 items-center rounded-[8px] border border-accent bg-white px-3 text-[13px] font-semibold text-accent ${focusRing}`}
        >
          {website === '' && referenceUrl === '' ? t.brand.websiteSet : t.brand.done}
        </button>
      </form>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-center gap-[10px] border-b border-line bg-white px-6 py-[10px] text-[13px] text-muted">
      {website === '' ? (
        <span className={pillClass}>{t.brand.website}</span>
      ) : (
        <span className={pillClass}>
          {lastKit?.brand?.logo === 'captured' || lastKit?.brand?.logo === 'uploaded' ? (
            // Plain <img>: the kit's logo, served by the API route.
            <img
              src={`/api/local/kits/${encodeURIComponent(lastKit.id)}/logo`}
              alt=""
              className="h-[14px] w-[14px] rounded-[3px] object-contain"
            />
          ) : (
            <span
              className="inline-block h-[14px] w-[14px] rounded-[3px] bg-ink"
              aria-hidden="true"
            />
          )}
          <span className="font-bold text-ink">{hostOf(website).split('.')[0]}</span>
          <span>{hostOf(website)}</span>
        </span>
      )}
      <span className={pillClass}>
        {colors.length > 0 ? (
          colors
            .slice(0, 3)
            .map((color) => (
              <span
                key={color}
                className="inline-block h-[10px] w-[10px] rounded-full"
                style={{ background: color }}
                aria-hidden="true"
              />
            ))
        ) : (
          <span
            className="inline-block h-[10px] w-[10px] rounded-full bg-accent"
            aria-hidden="true"
          />
        )}
        <span>
          {logo !== undefined
            ? fill(t.brand.uploadedLogo, { name: logo.name })
            : brand !== undefined
              ? t.brand.captured
              : t.brand.noBrand}
        </span>
      </span>
      {referenceUrl === '' ? null : (
        <span className={pillClass}>
          {t.brand.styleLike} <span className="font-bold text-ink">{hostOf(referenceUrl)}</span>
        </span>
      )}
      <button
        type="button"
        className={`inline-flex min-h-9 items-center rounded-md font-semibold text-accent hover:text-accent-strong ${focusRing}`}
        onClick={() => {
          setDraftSite(website);
          setDraftRef(referenceUrl);
          setEditing(true);
        }}
      >
        {t.brand.change}
      </button>
    </div>
  );
}
