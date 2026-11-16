'use client';

import type { ReactNode } from 'react';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

import type { AnglePrefill } from '@shipreel/schema';

import type { BrandSnapshot } from '../../lib/brand';
import type { JobSnapshot } from '../../lib/jobs';
import type { FormatKey, KitRequest } from '../../lib/home';
import { DEFAULT_FORMATS, effectiveFormats, isTextOnly, normalizeUrl } from '../../lib/home';
import type { UploadChip } from '../../lib/uploads';

// What the UX4 pages share while the user moves home → angles → working (PRD §6): the brand bar (website capture,
// logo, color; no Style like since S7-W4 U1) and the home draft, so "None fit — edit my notes" comes back to the same input. It lives
// in the (ux4) layout, which stays mounted across those pages, and in sessionStorage for a reload (a per-tab
// convenience; uploads and jobs live on the server).

export interface BrandDraft {
  /** As typed. */
  readonly website: string;
  /** The capture of `normalizeUrl(website)` once started. */
  readonly capture?: BrandSnapshot;
  /** An uploaded logo: overrides the captured one (PRD F-1). */
  readonly logo?: UploadChip;
  /** The main color set by hand. */
  readonly color?: string;
}

export interface HomeDraft {
  readonly text: string;
  readonly uploads: readonly UploadChip[];
  readonly formats: readonly FormatKey[];
  readonly findAngles: boolean;
}

export const EMPTY_BRAND: BrandDraft = { website: '' };

export const EMPTY_DRAFT: HomeDraft = {
  text: '',
  uploads: [],
  formats: DEFAULT_FORMATS,
  findAngles: false,
};

interface Ux4ContextValue {
  readonly brand: BrandDraft;
  readonly setBrand: (update: (brand: BrandDraft) => BrandDraft) => void;
  readonly draft: HomeDraft;
  readonly setDraft: (update: (draft: HomeDraft) => HomeDraft) => void;
  /** Client navigation (the Next router in the app, a spy in tests). */
  readonly navigate: (href: string) => void;
}

const Ux4Context = createContext<Ux4ContextValue | undefined>(undefined);

export function useUx4(): Ux4ContextValue {
  const value = useContext(Ux4Context);
  if (value === undefined) {
    throw new Error('UX4 pages need the Ux4Provider (src/app/(ux4)/layout.tsx).');
  }
  return value;
}

const STORAGE_KEY = 'shipreel.ux4.draft';

interface Stored {
  readonly brand: BrandDraft;
  readonly draft: HomeDraft;
}

function readStored(): Stored | undefined {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    return raw === null ? undefined : (JSON.parse(raw) as Stored);
  } catch {
    return undefined;
  }
}

function writeStored(value: Stored): void {
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    // Storage blocked (private window): the draft still lives while the layout is mounted.
  }
}

export function Ux4Provider({
  children,
  navigate,
  initialBrand = EMPTY_BRAND,
  initialDraft = EMPTY_DRAFT,
  persist = true,
}: {
  children: ReactNode;
  navigate: (href: string) => void;
  initialBrand?: BrandDraft;
  initialDraft?: HomeDraft;
  /** Off in tests. */
  persist?: boolean;
}) {
  const [brand, setBrandState] = useState<BrandDraft>(initialBrand);
  const [draft, setDraftState] = useState<HomeDraft>(initialDraft);
  const [loaded, setLoaded] = useState(!persist);
  useEffect(() => {
    if (!persist) {
      return;
    }
    const stored = readStored();
    if (stored !== undefined) {
      setBrandState(stored.brand);
      setDraftState(stored.draft);
    }
    setLoaded(true);
  }, [persist]);
  useEffect(() => {
    if (persist && loaded) {
      writeStored({ brand, draft });
    }
  }, [persist, loaded, brand, draft]);
  const setBrand = useCallback((update: (brand: BrandDraft) => BrandDraft) => {
    setBrandState(update);
  }, []);
  const setDraft = useCallback((update: (draft: HomeDraft) => HomeDraft) => {
    setDraftState(update);
  }, []);
  const value = useMemo(
    () => ({ brand, setBrand, draft, setDraft, navigate }),
    [brand, setBrand, draft, setDraft, navigate],
  );
  return <Ux4Context.Provider value={value}>{children}</Ux4Context.Provider>;
}

/** Whether the brand bar's website gives no product pixels: blocked (or failed) capture. */
export function websiteBlocked(brand: BrandDraft): boolean {
  return brand.capture?.state === 'blocked' || brand.capture?.state === 'failed';
}

export function textOnlyOf(brand: BrandDraft, draft: HomeDraft): boolean {
  return isTextOnly({
    uploads: draft.uploads.length,
    website: brand.website,
    websiteBlocked: websiteBlocked(brand),
  });
}

/** The colors the kit gets: the hand-set main color first, then the captured ones; none when nothing was set. */
export function brandColorsOf(brand: BrandDraft): string[] | undefined {
  if (brand.color === undefined) {
    return undefined;
  }
  const captured = brand.capture?.colors ?? [];
  return [brand.color, ...captured.filter((color) => color !== brand.color)].slice(0, 3);
}

/** The body of POST /api/kits and /api/research. */
export function kitRequestOf(
  brand: BrandDraft,
  draft: HomeDraft,
  angle?: AnglePrefill,
): KitRequest {
  const colors = brandColorsOf(brand);
  return {
    text: draft.text,
    website: normalizeUrl(brand.website),
    uploadIds: draft.uploads.map((upload) => upload.id),
    ...(brand.logo === undefined ? {} : { logoId: brand.logo.id }),
    ...(colors === undefined ? {} : { brandColors: colors }),
    formats: effectiveFormats(draft.formats, textOnlyOf(brand, draft)),
    ...(angle === undefined ? {} : { angle }),
  };
}

/** POSTs JSON; the parsed body on success (the caller names its type), else the route's error message. */
export async function postJson(
  url: string,
  body: unknown,
): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = (await response.json()) as unknown;
    return response.ok
      ? { ok: true, data }
      : { ok: false, error: (data as { error?: string }).error ?? response.statusText };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export type KitRead =
  | { readonly kind: 'kit'; readonly job: JobSnapshot }
  | { readonly kind: 'missing' }
  /** The server could not read it (S7-W3: the database or storage is down); the message says what to start. */
  | { readonly kind: 'error'; readonly error: string };

/** GETs a kit's snapshot for the working and results pages. */
export async function getKit(id: string): Promise<KitRead> {
  try {
    const data = (await getJson(`/api/kits/${encodeURIComponent(id)}`)) as
      JobSnapshot | { readonly error?: string } | undefined;
    if (data === undefined) {
      return { kind: 'missing' };
    }
    return 'state' in data
      ? { kind: 'kit', job: data }
      : { kind: 'error', error: data.error ?? 'The kit could not be read.' };
  } catch (error: unknown) {
    return { kind: 'error', error: error instanceof Error ? error.message : String(error) };
  }
}

/** GETs JSON (the caller names its type); undefined on 404. */
export async function getJson(url: string): Promise<unknown> {
  const response = await fetch(url, { cache: 'no-store' });
  if (response.status === 404) {
    return undefined;
  }
  return (await response.json()) as unknown;
}
