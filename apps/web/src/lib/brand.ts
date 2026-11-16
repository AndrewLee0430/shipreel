import { join } from 'node:path';

import type { CaptureBlockReason, UrlCapture } from '@shipreel/schema';

import { LOCAL_IDENTITY } from './local';
import { pipeline } from './pipeline';

// The UX4 brand bar's website capture (PRD §6: on blur or Enter, no Set button; F-1, F-2): an in-process job like the
// research and kit jobs, so the capture never runs inside a request. One page is enough for the logo and colors; the
// kit captures the site again for its pages. A blocked site (403 / 503 / bot check / robots) is reported as such and
// never worked around (ARCHITECTURE §10).

export type BrandState = 'running' | 'captured' | 'blocked' | 'failed';

export interface BrandSnapshot {
  readonly id: string;
  readonly url: string;
  readonly state: BrandState;
  /** 1–3 hex colors once captured. */
  readonly colors: readonly string[];
  /** Whether a logo was found (served by `/api/brand/:id/logo`). */
  readonly logo: boolean;
  readonly reason?: CaptureBlockReason;
  readonly error?: string;
}

interface BrandJob {
  readonly id: string;
  readonly url: string;
  state: BrandState;
  colors: string[];
  logoPath?: string;
  reason?: CaptureBlockReason;
  error?: string;
}

export type BrandStore = Map<string, BrandJob>;

/** Captures one page of a site into `outDir`. */
export type BrandCapture = (url: string, outDir: string) => Promise<UrlCapture>;

const GLOBAL_KEY = '__shipreelBrandByWorkspace';
const globalJobs = globalThis as typeof globalThis & { [GLOBAL_KEY]?: Map<string, BrandStore> };

/** The website captures of one workspace (S7-W5). */
export function defaultBrandStore(workspaceId: string = LOCAL_IDENTITY.workspaceId): BrandStore {
  const all = (globalJobs[GLOBAL_KEY] ??= new Map<string, BrandStore>());
  let store = all.get(workspaceId);
  if (store === undefined) {
    store = new Map();
    all.set(workspaceId, store);
  }
  return store;
}

/** Forgets a deleted workspace's captures. */
export function dropBrandStore(workspaceId: string): void {
  globalJobs[GLOBAL_KEY]?.delete(workspaceId);
}

function snapshot(job: BrandJob): BrandSnapshot {
  return {
    id: job.id,
    url: job.url,
    state: job.state,
    colors: [...job.colors],
    logo: job.logoPath !== undefined,
    ...(job.reason === undefined ? {} : { reason: job.reason }),
    ...(job.error === undefined ? {} : { error: job.error }),
  };
}

/** The real capture: Playwright with the configured user agent; throws `EnvError` without CAPTURE_USER_AGENT. */
export async function realBrandCapture(): Promise<BrandCapture> {
  const { captureProductUrl, loadConfig } = await pipeline();
  const { capture } = loadConfig(['capture']);
  return (url, outDir) =>
    captureProductUrl(url, { outDir, userAgent: capture.userAgent, maxPages: 1 });
}

/** Starts a capture in the background and returns its first snapshot. */
export function startBrandCapture(
  url: string,
  capture: BrandCapture,
  outRoot: string,
  store: BrandStore = defaultBrandStore(),
): BrandSnapshot {
  const id = `brand-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const job: BrandJob = { id, url, state: 'running', colors: [] };
  store.set(id, job);
  void capture(url, join(outRoot, 'brand', id))
    .then((result) => {
      if (result.status === 'blocked') {
        job.state = 'blocked';
        job.reason = result.reason;
        return;
      }
      job.colors = [...result.brand.colors];
      const logo = result.brand.logoUrl;
      if (logo?.startsWith('file:') === true) {
        job.logoPath = logo;
      }
      job.state = 'captured';
    })
    .catch((error: unknown) => {
      job.state = 'failed';
      job.error = error instanceof Error ? error.message : String(error);
    });
  return snapshot(job);
}

export function getBrand(
  id: string,
  store: BrandStore = defaultBrandStore(),
): BrandSnapshot | undefined {
  const job = store.get(id);
  return job === undefined ? undefined : snapshot(job);
}

/** The captured logo as a file URL. */
export function brandLogoUrl(
  id: string,
  store: BrandStore = defaultBrandStore(),
): string | undefined {
  return store.get(id)?.logoPath;
}
