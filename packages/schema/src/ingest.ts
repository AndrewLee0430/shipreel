import { z } from 'zod';

import { BrandKitSchema, StyleParamsSchema } from './brand.js';
import { HttpUrlSchema, IdSchema, NonEmptyTextSchema } from './primitives.js';
import { FootageTimelineSchema } from './timeline.js';

// Shapes produced by the ingest steps (ARCHITECTURE §5 `ingest.upload`, `ingest.url`, `ingest.reference`)
// and shared by packages/media, packages/capture, apps/cli and later apps/worker.

/** PRD F-2 upload limits. */
export const UPLOAD_LIMITS = {
  recordingMaxMs: 90_000,
  recordingMaxBytes: 500 * 1024 * 1024,
  screenshotsMax: 10,
  recordingExtensions: ['mp4', 'mov', 'webm'],
  screenshotExtensions: ['png', 'jpg', 'jpeg'],
} as const;

export const AssetKindSchema = z.enum(['recording', 'screenshot']);
export type AssetKind = z.infer<typeof AssetKindSchema>;

/** What ffprobe reports about an upload after validation. */
export const AssetProbeSchema = z.object({
  kind: AssetKindSchema,
  /** Container or image format, e.g. 'mp4', 'webm', 'png'. */
  format: z.string().min(1),
  width: z.int().positive(),
  height: z.int().positive(),
  /** 0 for screenshots. */
  durationMs: z.int().min(0),
  fps: z.number().positive().optional(),
  videoCodec: z.string().min(1).optional(),
  hasAudio: z.boolean(),
  sizeBytes: z.int().min(0),
});
export type AssetProbe = z.infer<typeof AssetProbeSchema>;

/** One extracted frame (scene change or interval sample), width 768 px (ARCHITECTURE §5). */
export const FrameSchema = z.object({
  assetId: IdSchema,
  atMs: z.int().min(0),
  path: z.string().min(1),
  width: z.int().positive(),
  height: z.int().positive(),
  reason: z.enum(['scene_change', 'interval', 'screenshot']),
});
export type Frame = z.infer<typeof FrameSchema>;

/** A brand kit proposed by capture or by frame colors, before it is saved (and gets an id). */
export const BrandKitCandidateSchema = BrandKitSchema.omit({ id: true });
export type BrandKitCandidate = z.infer<typeof BrandKitCandidateSchema>;

export const CaptureBlockReasonSchema = z.enum([
  /** HTTP 403 or 503. */
  'http_status',
  /** A bot-challenge page (detected by title or known challenge markers). */
  'challenge',
  /** robots.txt disallows the page for our user agent. */
  'robots',
  /** The URL fails the SSRF guard (scheme, private or metadata address). */
  'unsafe_url',
  /** Navigation failed or timed out (30 s per page). */
  'navigation_error',
]);
export type CaptureBlockReason = z.infer<typeof CaptureBlockReasonSchema>;

/** Capture could not or must not proceed. Never produces screenshot assets (PRD F-2, EVALS A16). */
export const BlockedCaptureSchema = z.object({
  status: z.literal('blocked'),
  url: z.string().min(1),
  reason: CaptureBlockReasonSchema,
  httpStatus: z.int().optional(),
  title: z.string().optional(),
  detail: z.string().optional(),
});
export type BlockedCapture = z.infer<typeof BlockedCaptureSchema>;

export const CapturedPageSchema = z.object({
  url: HttpUrlSchema,
  title: z.string(),
  /** Visible page text, used by analyze and by the reference-text leak guardrail. */
  text: z.string(),
  /** Q4: the meta description and the h1/h2 headings in page order (own-site tagline candidates). */
  description: z.string().optional(),
  headings: z.array(z.string()).optional(),
  /** B6: the text lines of buttons, links, nav and [role=button] elements, which never become the tagline. */
  controls: z.array(z.string()).optional(),
  screenshots: z.object({
    /** 1440×900 viewport. */
    desktop: z.string().min(1),
    /** 390×844 viewport. */
    mobile: z.string().min(1),
    /** Full-page screenshot at desktop width. */
    fullPage: z.string().min(1),
  }),
});
export type CapturedPage = z.infer<typeof CapturedPageSchema>;

/** Every captured text of the user's own site (title, description, headings, body), one per line (Q4 tagline). */
export function ownSiteText(pages: readonly CapturedPage[]): string {
  return pages
    .flatMap((page) => [page.title, page.description ?? '', ...(page.headings ?? []), page.text])
    .join('\n');
}

const spaced = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** True when `text` appears word for word in `haystack` (whitespace runs compare equal). */
export function isVerbatimIn(text: string, haystack: string): boolean {
  const needle = spaced(text);
  return needle !== '' && spaced(haystack).includes(needle);
}

/** Result of `ingest.url`: up to 5 pages from the product site, plus a brand kit candidate. */
export const UrlCaptureSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ok'),
    url: HttpUrlSchema,
    pages: z.array(CapturedPageSchema).min(1).max(5),
    brand: BrandKitCandidateSchema,
    /** Sub-pages skipped because they were blocked; they never become assets. */
    skipped: z.array(BlockedCaptureSchema),
  }),
  BlockedCaptureSchema,
]);
export type UrlCapture = z.infer<typeof UrlCaptureSchema>;

/** Result of `ingest.reference`: style parameters only, plus the page text for guardrail 7. */
export const ReferenceCaptureSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ok'),
    url: HttpUrlSchema,
    title: z.string(),
    style: StyleParamsSchema,
    text: NonEmptyTextSchema,
  }),
  BlockedCaptureSchema,
]);
export type ReferenceCapture = z.infer<typeof ReferenceCaptureSchema>;

/** An upload after `ingest.upload`: its working copy and size (packages/media `IngestedAsset`). */
export const IngestedAssetSchema = z.object({
  id: IdSchema,
  kind: AssetKindSchema,
  path: z.string().min(1),
  sourcePath: z.string().min(1),
  width: z.int().positive(),
  height: z.int().positive(),
  /** 0 for screenshots. */
  durationMs: z.number().min(0),
});

/** How the brand colors were read from the frames (packages/media `BrandAnalysis`). */
export const BrandAnalysisSchema = z.object({
  colors: z.array(z.string()),
  theme: z.enum(['light', 'dark']),
  confidence: z.enum(['high', 'low']),
  reasons: z.array(z.string()),
});

/**
 * `steps/ingest.upload.json` data (B9: a resumed run validates it instead of trusting the file). `brandAnalysis` and
 * `timelines` are absent in step files from before Q1.
 */
export const IngestStepSchema = z.object({
  assets: z.array(IngestedAssetSchema),
  frames: z.array(FrameSchema),
  brandKit: BrandKitSchema,
  brandAnalysis: BrandAnalysisSchema.optional(),
  timelines: z.record(z.string(), FootageTimelineSchema).optional(),
  capture: UrlCaptureSchema.optional(),
  reference: ReferenceCaptureSchema.optional(),
  pageText: z.string().optional(),
});
export type IngestStep = z.infer<typeof IngestStepSchema>;
