import type {
  AssetMasks,
  Box,
  Brief,
  FootageTimeline,
  HookPlatform,
  KeyMoment,
  LlmCall,
  Locale,
  MusicTrackInfo,
  OutputFlag,
  ProductUnderstanding,
  Scene,
  SceneText,
  SceneTextField,
  SceneTextScene,
  Storyboard,
  StyleMode,
  StyleParams,
  TemplateId,
} from '@shipreel/schema';
import {
  alignMusic,
  chosenHookIndex,
  countCharacters,
  dropSceneIndex,
  FIRST_FOOTAGE_MAX_FRAME,
  holdUntilMs,
  LocaleSchema,
  measureClaim,
  measureReading,
  musicPlacement,
  READING_RATE,
  readingLimit,
  sceneLineField,
  settledFrameAt,
  STABLE_FRAME,
  stillShareIn,
  StoryboardSchema,
  VIDEO_FPS,
  VIDEO_MAX_FRAMES,
  VIDEO_MIN_FRAMES,
  ZOOM_LEAD_MS,
} from '@shipreel/schema';
import { z } from 'zod';

import type { LlmClient, UserContent } from '../client.js';
import type { LengthMeasure } from '../guardrails/index.js';
import {
  applyTextGuardrails,
  competitorTerms,
  enforceAll,
  findUnverifiedClaims,
} from '../guardrails/index.js';
import { LANGUAGE_NAMES, loadPrompt, renderPrompt } from '../prompts.js';
import type { StepConfig, StepResult } from './common.js';
import { changelogFromText, changelogSceneText } from './changelog.js';
import { shortener } from './shorten.js';
import { choose, planShots, seededRandom } from './shots.js';

// `storyboard` (ARCHITECTURE §5 step 5, §8 v1.6; PRD F-5, F-6, F-9): the writer picks key moments and writes
// scene text in every selected locale. Code owns everything numeric: scene durations from reading speed (EVALS
// A09), hook ≤ 90 frames (A07), total 450–900 frames (A08); clip windows that never replay footage, settled clip
// starts and key stills from the footage timeline, continuous zooms that pull back when a moment ends early,
// operator masks; and, seeded by kitId + templateId, the shot library picks and the music track.
// T16 (ARCHITECTURE §5 20 秒預覽) splits it in two: `sceneText` (the LLM call, its checks, frozen scene lengths and
// limits, guardrail flags) runs in the brief phase; `storyboardFromText` (code only) builds the storyboard from that
// text, and from the text as the 20 s preview or the results page edited it. `storyboard` runs both.

export const STORYBOARD_PROMPT_VERSION = 'v1';

/** Frames reserved for a scene's entrance animation before reading starts. */
const ENTRANCE = 15;
const MIN_FRAMES = { hook: 60, showcase: 105, claim: 75, cta: 75 } as const;
const MAX_FRAMES = { hook: FIRST_FOOTAGE_MAX_FRAME, showcase: 180, claim: 120, cta: 105 } as const;
const CLIP_PREROLL_MS = 1500;
/** Zoom stops at about 2.9× so UI text stays sharp. */
const MIN_ZOOM_BOX = 0.35;
/** A clip that starts within this of the previous clip's end continues it (same screen, same camera). */
const CONTINUOUS_GAP_MS = 300;
/** A clip start moves at most this far forward to land on a settled frame. */
const CLIP_START_NUDGE_MS = 700;
/** How long the camera takes to pull back after a key moment ends. */
const PULL_BACK_MS = 700;

export interface StoryboardAssetInfo {
  readonly kind: 'recording' | 'screenshot';
  readonly durationMs: number;
  /** Source size; full-bleed shots need landscape footage. */
  readonly width?: number;
  readonly height?: number;
}

export interface StoryboardInput {
  readonly kitId: string;
  readonly brandKitId: string;
  readonly brief: Brief;
  readonly understanding: ProductUnderstanding;
  readonly updateText: string;
  readonly templateId: Exclude<TemplateId, 'kinetic-text'>;
  /** Version of the template that will render this storyboard (from @shipreel/compositions). */
  readonly templateVersion: string;
  /** OutputSelection.locales; the first is primary (the brief's language). */
  readonly locales: readonly Locale[];
  readonly assets: Readonly<Record<string, StoryboardAssetInfo>>;
  readonly masks?: AssetMasks;
  readonly style?: StyleParams;
  readonly mode?: StyleMode;
  readonly version?: number;
  readonly competitorUrls?: readonly string[];
  readonly referenceText?: string;
  readonly bannedWords?: readonly string[];
  /** Footage timelines from ingest.upload; without them stills stay on the key moment and nothing goes full-bleed. */
  readonly timelines?: Readonly<Record<string, FootageTimeline>>;
  /** Library tracks to choose from (packages/audio); without them the video is silent. */
  readonly music?: readonly MusicTrackInfo[];
  /** Changelog (Q3): the product's name for the intro's "<name> · CHANGELOG" line (else from the CTA URL's host). */
  readonly productName?: string;
  /** Changelog: the site's own tagline for the outro (Q4: picked from the own-site capture), checked by the guardrails. */
  readonly tagline?: string;
  /** Changelog (Q4): every captured own-site text; the tagline is used only as a verbatim quote of it. */
  readonly ownSiteText?: string;
  /** Changelog (Q4): the prompt version; v3 by default, v2 for kits that keep the Q3 wording. */
  readonly storyboardPrompt?: 'v2' | 'v3';
  /** Changelog: the kit's release month, shown as the intro pill (kit metadata, not a claim). */
  readonly release?: { readonly year: number; readonly month: number };
  /**
   * Autopilot (as BriefInput.strictFacts): scene text with a number or comparative the facts do not back is invalid
   * output, so the gateway asks the model again (≤ 2 retries). The brief's own claim and CTA are checked there.
   */
  readonly strictFacts?: boolean;
  /** With `strictFacts`, on the 20 s preview path (D36): unbacked text left after the retries is kept and flagged. */
  readonly flagAfterRetries?: boolean;
}

export interface StoryboardResult {
  readonly storyboard: Storyboard;
  /** Guardrail findings on captions (output "storyboard"). */
  readonly flags: readonly OutputFlag[];
}

export class StoryboardError extends Error {
  override readonly name = 'StoryboardError';
}

/** Frames a caption needs at the A09 reading speed, plus the entrance. */
export function readingFrames(text: string, locale: Locale): number {
  const characters = countCharacters(text.replace(/\s+/g, ''));
  return Math.ceil((characters / READING_RATE[locale]) * VIDEO_FPS) + ENTRANCE;
}

const LocalizedTextSchema = z.array(z.object({ locale: LocaleSchema, text: z.string() }));

/**
 * Under `strictFacts`, reports each locale of `text` that states a number or comparative the brief's facts do not
 * back, so the gateway asks again with the problem (the brief's `strictFacts` check, extended to scene text).
 */
export function checkSceneFacts(
  input: StoryboardInput,
  what: string,
  text: Partial<Record<Locale, string>>,
  path: (string | number)[],
  ctx: z.RefinementCtx,
): void {
  if (input.strictFacts !== true) {
    return;
  }
  for (const [locale, value] of Object.entries(text) as [Locale, string][]) {
    const found = findUnverifiedClaims(value, input.brief.userProvidedFacts);
    if (found.length > 0) {
      ctx.addIssue({
        code: 'custom',
        message: `${what} (${locale}) states ${found.map((f) => `"${f.text}"`).join(', ')}, which the user's facts do not back; remove every number and comparative that is not in the facts`,
        path,
      });
    }
  }
}

/** `text` without the primary locale (the brief's own claim or CTA there, checked by the brief step). */
export function withoutPrimary(
  text: Partial<Record<Locale, string>>,
  primary: Locale | undefined,
): Partial<Record<Locale, string>> {
  return Object.fromEntries(Object.entries(text).filter(([locale]) => locale !== primary));
}

interface Draft {
  readonly hook: Partial<Record<Locale, string>>;
  readonly showcases: readonly {
    readonly momentIndex: number;
    readonly captions: Partial<Record<Locale, string>>;
  }[];
  readonly claim: Partial<Record<Locale, string>>;
  readonly cta: Partial<Record<Locale, string>>;
}

/** What the model writes; checked for locales, moment indexes and text lengths (retried on failure). */
export function storyboardResponseSchema(input: StoryboardInput) {
  const moments = input.understanding.keyMoments;
  const primary = input.locales[0];
  return z
    .object({
      hook: LocalizedTextSchema,
      showcases: z.array(z.object({ momentIndex: z.int(), captions: LocalizedTextSchema })),
      claim: LocalizedTextSchema,
      cta: LocalizedTextSchema,
    })
    .transform((wire, ctx): Draft => {
      const localized = (
        entries: readonly { locale: Locale; text: string }[],
        path: (string | number)[],
      ) => {
        const out: Partial<Record<Locale, string>> = {};
        for (const entry of entries) {
          const text = entry.text.trim();
          if (input.locales.includes(entry.locale) && text !== '') {
            out[entry.locale] = text;
          }
        }
        const missing = input.locales.filter((locale) => out[locale] === undefined);
        if (missing.length > 0) {
          ctx.addIssue({
            code: 'custom',
            message: `missing text for locale(s): ${missing.join(', ')}`,
            path,
          });
        }
        return out;
      };
      const hook = localized(wire.hook, ['hook']);
      for (const locale of input.locales) {
        const text = hook[locale];
        if (text !== undefined && readingFrames(text, locale) > MAX_FRAMES.hook) {
          ctx.addIssue({
            code: 'custom',
            message: `hook (${locale}) is too long to read in 3 seconds; shorten it`,
            path: ['hook'],
          });
        }
      }
      if (wire.showcases.length < 1 || wire.showcases.length > 3) {
        ctx.addIssue({
          code: 'custom',
          message: 'showcases needs 1 to 3 entries',
          path: ['showcases'],
        });
      }
      const seen = new Set<number>();
      const showcases = wire.showcases.map((entry, index) => {
        if (moments[entry.momentIndex] === undefined || seen.has(entry.momentIndex)) {
          ctx.addIssue({
            code: 'custom',
            message: `momentIndex must be a distinct index 0–${String(moments.length - 1)}`,
            path: ['showcases', index, 'momentIndex'],
          });
        }
        seen.add(entry.momentIndex);
        const captions = localized(entry.captions, ['showcases', index, 'captions']);
        for (const locale of input.locales) {
          const text = captions[locale];
          if (text !== undefined && readingFrames(text, locale) > MAX_FRAMES.showcase) {
            ctx.addIssue({
              code: 'custom',
              message: `caption (${locale}) is too long to read in 6 seconds`,
              path: ['showcases', index, 'captions'],
            });
          }
        }
        return { momentIndex: entry.momentIndex, captions };
      });
      const claim = localized(wire.claim, ['claim']);
      const cta = localized(wire.cta, ['cta']);
      if (primary !== undefined) {
        // The confirmed brief wins for the primary locale.
        claim[primary] = input.brief.claim;
        cta[primary] = input.brief.cta.label;
      }
      for (const locale of input.locales) {
        const text = claim[locale];
        if (text !== undefined && locale !== primary) {
          const measure = measureClaim(text);
          if (measure.count > measure.limit) {
            ctx.addIssue({
              code: 'custom',
              message: `claim (${locale}) is ${String(measure.count)} long; the limit is ${String(measure.limit)}`,
              path: ['claim'],
            });
          }
        }
      }
      checkSceneFacts(input, 'hook', hook, ['hook'], ctx);
      showcases.forEach((entry, index) => {
        checkSceneFacts(input, 'caption', entry.captions, ['showcases', index, 'captions'], ctx);
      });
      checkSceneFacts(input, 'claim', withoutPrimary(claim, primary), ['claim'], ctx);
      checkSceneFacts(input, 'cta', withoutPrimary(cta, primary), ['cta'], ctx);
      return { hook, showcases, claim, cta };
    });
}

function needed(captions: Partial<Record<Locale, string>>): number {
  return Math.max(
    0,
    ...Object.entries(captions).map(([locale, text]) => readingFrames(text, locale as Locale)),
  );
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Expands a key-moment box so zoom stays ≤ ~2.9×, keeping it centered and inside the frame. */
export function zoomBoxFor(box: Box): Box {
  const [x, y, w, h] = box;
  const width = Math.max(w, MIN_ZOOM_BOX);
  const height = Math.max(h, MIN_ZOOM_BOX);
  const left = clamp(x + w / 2 - width / 2, 0, 1 - width);
  const top = clamp(y + h / 2 - height / 2, 0, 1 - height);
  return [round4(left), round4(top), round4(width), round4(height)];
}

const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;
const msFor = (frames: number): number => Math.round((frames / VIDEO_FPS) * 1000);
const FULL: Box = [0, 0, 1, 1];

/** Share of a full-bleed view the caption band covers (the layout reserves 22 % of the frame height). */
const CAPTION_BAND = 0.22;

/** The view for a full-bleed shot: the zoom box grown on the band side so the key region stays clear of the caption. */
export function bleedView(box: Box, band: 'top' | 'bottom'): Box {
  const [x, y, w, h] = box;
  const height = Math.min(1, h / (1 - CAPTION_BAND));
  const top = band === 'bottom' ? clamp(y, 0, 1 - height) : clamp(y + h - height, 0, 1 - height);
  return [round4(x), round4(top), round4(w), round4(height)];
}

/** Landscape footage from 1.3:1 (a browser window, Q3 A4) up to 2.05:1 fills a 16:9 frame; other shapes stay framed. */
function canBleed(asset: StoryboardAssetInfo | undefined): boolean {
  return bleedAspect(asset) !== undefined;
}

function bleedAspect(asset: StoryboardAssetInfo | undefined): number | undefined {
  if (asset?.width === undefined || asset.height === undefined) {
    return undefined;
  }
  const aspect = asset.width / asset.height;
  return aspect >= 1.3 && aspect <= 2.05 ? aspect : undefined;
}

/** Margin kept around the key region in a full-bleed crop (share of the source). */
const CROP_MARGIN = 0.04;
/** A full-bleed crop is at least this share of the source wide (at most 1.67× over the full width). */
const MIN_CROP_WIDTH = 0.6;

/**
 * The 16:9 window a full-bleed showcase opens on (Q3 A4, founder kit 2026-10-22: footage sat small in a framed card
 * with the page's own banner under it). It holds the key region plus a margin, with the region above the caption
 * band when it fits; it is at least MIN_CROP_WIDTH wide. Among the tops that do this, it takes the one that shows
 * the least still content outside the region (`still`: a banner or sticky bar that does not change during the
 * clip), then the one nearest a natural framing (30 % of the spare height above the region). `aspect` is the
 * source's width / height; boxes are 0–1 of the source.
 */
export function cropWindow(aspect: number, box: Box, still?: (region: Box) => number): Box {
  const perWidth = (aspect * 9) / 16;
  const [bx, by, bw, bh] = box;
  const kx = Math.max(0, bx - CROP_MARGIN);
  const ky = Math.max(0, by - CROP_MARGIN);
  const kw = Math.min(1, bx + bw + CROP_MARGIN) - kx;
  const kh = Math.min(1, by + bh + CROP_MARGIN) - ky;
  const width = Math.min(
    1,
    1 / perWidth,
    Math.max(kw, kh / (1 - CAPTION_BAND) / perWidth, MIN_CROP_WIDTH),
  );
  const height = width * perWidth;
  const left = clamp(kx + kw / 2 - width / 2, 0, 1 - width);
  const clearTop = clamp(ky + kh - (1 - CAPTION_BAND) * height, 0, 1 - height);
  const regionTop = clamp(ky, 0, 1 - height);
  const lo = Math.min(clearTop, regionTop);
  const hi = Math.max(clearTop, regionTop);
  const natural = clamp(ky - 0.3 * Math.max(0, (1 - CAPTION_BAND) * height - kh), lo, hi);
  const outside = (top: number): number => {
    if (still === undefined) {
      return 0;
    }
    const above: Box = [left, top, width, Math.max(0, ky - top)];
    const below: Box = [left, ky + kh, width, Math.max(0, top + height - ky - kh)];
    return (
      (above[3] > 0 ? still(above) * above[3] : 0) + (below[3] > 0 ? still(below) * below[3] : 0)
    );
  };
  const candidates = Array.from({ length: 11 }, (_, i) => lo + ((hi - lo) * i) / 10);
  const top = candidates.reduce((best, candidate) => {
    const a = Math.round(outside(candidate) * 100);
    const b = Math.round(outside(best) * 100);
    return a < b || (a === b && Math.abs(candidate - natural) < Math.abs(best - natural))
      ? candidate
      : best;
  }, natural);
  return [round4(left), round4(top), round4(width), round4(height)];
}

export interface ShowcasePlan {
  readonly id: string;
  readonly moment: KeyMoment;
  readonly asset: StoryboardAssetInfo;
  frames: number;
  readonly captions: Partial<Record<Locale, string>>;
}

/** Showcases grouped by asset (in order of first appearance) and, within one recording, in time order. */
function chronological<T extends ShowcasePlan>(plans: readonly T[]): T[] {
  const order = [...new Set(plans.map((plan) => plan.moment.assetId))];
  return [...plans].sort(
    (a, b) =>
      order.indexOf(a.moment.assetId) - order.indexOf(b.moment.assetId) ||
      a.moment.atMs - b.moment.atMs,
  );
}

/** Drops a first keyframe that equals the second (a continued clip already on its target). */
function dedupeKeyframes(keyframes: { atMs: number; box: Box }[]): { atMs: number; box: Box }[] {
  const [first, second, ...rest] = keyframes;
  if (second !== undefined && first?.box.join() === second.box.join()) {
    return [{ atMs: 0, box: second.box }, ...rest];
  }
  return keyframes;
}

/** A showcase plan with its scene id, in play order. */
interface PlacedShowcase extends ShowcasePlan {
  readonly id: string;
}

/**
 * Clips, zoom keyframes and stills of showcases in play order: footage of one recording plays forward and never
 * replays, a clip that continues the previous one keeps its camera, and a moment that ends early pulls back.
 */
export function showcaseScenes(
  showcases: readonly PlacedShowcase[],
  input: StoryboardInput,
): Scene[] {
  const out: Scene[] = [];
  /** Where the previous clip of each recording ended, and the box its camera ended on. */
  const previous = new Map<string, { endMs: number; box: Box }>();
  for (const [index, showcase] of showcases.entries()) {
    const { moment, asset, frames } = showcase;
    const timeline = input.timelines?.[moment.assetId];
    const masks = input.masks?.[moment.assetId] ?? [];
    const target = zoomBoxFor(moment.box);
    let source: Scene['source'];
    let still = moment.atMs;
    let startBox: Box = FULL;
    let zoomAt = 1200;
    let holdEndMs: number | undefined;
    if (asset.kind === 'recording') {
      const clipMs = Math.min(msFor(frames), asset.durationMs);
      const before = previous.get(moment.assetId);
      const lo = before?.endMs ?? 0;
      const nominal = Math.max(lo, moment.atMs - CLIP_PREROLL_MS);
      // A clip that continues the previous one keeps the camera where it was (no zoom reset on the same screen).
      const continues = before !== undefined && nominal - lo <= CONTINUOUS_GAP_MS;
      let start = nominal;
      if (!continues && timeline !== undefined) {
        // Never open a clip on a frame that is still moving or loading: nudge to the first settled frame.
        const pick = settledFrameAt(
          timeline,
          nominal,
          Math.min(nominal + CLIP_START_NUDGE_MS, moment.atMs),
        );
        if (pick.settled) {
          start = pick.atMs;
        }
      }
      const end = Math.min(asset.durationMs, start + clipMs);
      start = Math.max(lo, Math.min(start, end - clipMs));
      source = { assetId: moment.assetId, startMs: start, endMs: end };
      if (before !== undefined && continues) {
        startBox = before.box;
      }
      zoomAt = Math.max(continues ? 600 : 300, Math.min(1500, moment.atMs - start - ZOOM_LEAD_MS));
      if (timeline !== undefined) {
        // The key still (BACKLOG B1, UX1 Step 5): see `keyStillAt`.
        still = keyStillAt(
          timeline,
          moment.atMs,
          showcases
            .slice(index + 1)
            .filter((later) => later.moment.assetId === moment.assetId)
            .map((later) => later.moment.atMs),
        );
        // When the screen changes well before the clip ends, the key moment is over: pull back.
        const hold = holdUntilMs(timeline, Math.max(moment.atMs, start + zoomAt));
        if (hold < end - PULL_BACK_MS - 300 && hold - start > zoomAt + 500) {
          holdEndMs = hold - start;
        }
      }
      previous.set(moment.assetId, { endMs: end, box: holdEndMs === undefined ? target : FULL });
    } else {
      source = { assetId: moment.assetId, startMs: 0, endMs: 0 };
      still = 0;
    }
    const keyframes: { atMs: number; box: Box }[] = [
      { atMs: 0, box: startBox },
      { atMs: zoomAt, box: target },
    ];
    if (holdEndMs !== undefined) {
      keyframes.push(
        { atMs: holdEndMs, box: target },
        { atMs: holdEndMs + PULL_BACK_MS, box: FULL },
      );
    }
    out.push({
      id: showcase.id,
      kind: 'showcase',
      durationFrames: frames,
      source,
      zoom: { keyframes: dedupeKeyframes(keyframes) },
      ...(masks.length > 0 ? { masks: [...masks] } : {}),
      captions: showcase.captions,
      still: { atMs: Math.max(0, Math.round(still)) },
    });
  }
  return out;
}

/** A scene of the text before its limits are set. */
export type PlannedScene = Omit<SceneTextScene, 'limits'>;

/**
 * The frozen scene text (T16): the planned scenes with the character limit of each editable field in each locale, the
 * frozen length at the A09 reading speed (`readingLimit`). `editable` names the fields a user may change.
 */
export function withLimits(
  scenes: readonly PlannedScene[],
  locales: readonly Locale[],
  editable: (scene: PlannedScene, field: 'captions' | 'subtitle' | 'eyebrow') => boolean,
): SceneTextScene[] {
  const perLocale = (frames: number): Partial<Record<Locale, number>> =>
    Object.fromEntries(locales.map((locale) => [locale, readingLimit(frames, locale)]));
  return scenes.map((scene) => {
    const fields = (['captions', 'subtitle', 'eyebrow'] as const).filter(
      (field) => scene[field] !== undefined && editable(scene, field),
    );
    return {
      ...scene,
      limits: Object.fromEntries(fields.map((field) => [field, perLocale(scene.durationFrames)])),
    };
  });
}

const SCENE_TEXT_FIELDS: readonly SceneTextField[] = ['captions', 'subtitle', 'eyebrow'];

/** Every line of the scenes that has a limit, with its text, in scene and field order. */
function limitedLines(
  scenes: readonly SceneTextScene[],
): { scene: SceneTextScene; field: SceneTextField; locale: Locale; text: string }[] {
  return scenes.flatMap((scene) =>
    SCENE_TEXT_FIELDS.flatMap((field) =>
      (Object.keys(scene.limits[field] ?? {}) as Locale[]).flatMap((locale) => {
        const text = scene[field]?.[locale];
        return text === undefined ? [] : [{ scene, field, locale, text }];
      }),
    ),
  );
}

/**
 * The share of a line's limit the cheap model is asked for. It counts characters loosely: asked for the exact limit,
 * 7 of the 20 over-limit lines of the recorded storyboard fixtures were still 1–2 characters over after 2 passes
 * (S7-W1.2). The re-check still measures against the limit itself.
 */
const SHORTEN_TARGET_SHARE = 0.85;

/** The primary locale's claim and CTA lines are the brief's own (the brief wins; PRD F-4 limits the claim). */
const briefsOwn = (
  scene: SceneTextScene,
  field: SceneTextField,
  locale: Locale,
  primary: Locale,
): boolean =>
  field === 'captions' && locale === primary && (scene.kind === 'claim' || scene.kind === 'cta');

/**
 * Guardrail 3 on scene text (S7-W1.2; ARCHITECTURE §9 rule 3, as for posts): a generated line over the limit of its
 * frozen scene (`measureReading`, the preview's and EVALS A09's check) goes to LLM_MODEL_CHEAP to shorten and is
 * measured again, at most twice. The brief's own claim and CTA lines are left as they are. A line still over its
 * limit stays as written and gets a `length` flag (`sceneLengthFlags`).
 */
export async function fitSceneLines(
  scenes: readonly SceneTextScene[],
  client: LlmClient,
  primary: Locale,
): Promise<{ scenes: SceneTextScene[]; calls: LlmCall[] }> {
  const calls: LlmCall[] = [];
  const fitted = new Map<string, string>();
  // Every over-limit line is shortened pass by pass (T42): handoff mode asks all of a pass's lines in one round.
  const lines = limitedLines(scenes).flatMap(({ scene, field, locale, text }) => {
    const measureOf = (current: string): LengthMeasure => {
      const reading = measureReading(current, scene.durationFrames, locale);
      return { count: reading.length, limit: reading.limit, unit: 'characters', ok: reading.ok };
    };
    if (measureOf(text).ok || briefsOwn(scene, field, locale, primary)) {
      return [];
    }
    const shorten = shortener(client, calls, locale, {
      note: (measure) => `currently ${String(measure.count)}; spaces are not counted`,
      line: 'scene-line',
    });
    return [
      {
        key: sceneLineField(scene.id, field, locale),
        text,
        measureOf,
        shorten: async (current: string, measure: LengthMeasure) => {
          const target = Math.max(1, Math.floor(measure.limit * SHORTEN_TARGET_SHARE));
          const shorter = await shorten(current, measure, target);
          return shorter === '' ? current : shorter;
        },
      },
    ];
  });
  const results = await enforceAll(lines);
  lines.forEach((line, index) => {
    const result = results[index];
    if (result !== undefined && result.text !== line.text) {
      fitted.set(line.key, result.text);
    }
  });
  if (fitted.size === 0) {
    return { scenes: [...scenes], calls };
  }
  const out = scenes.map((scene) => {
    const next: SceneTextScene = { ...scene };
    for (const field of SCENE_TEXT_FIELDS) {
      const texts = scene[field];
      if (texts === undefined) continue;
      const lines = Object.fromEntries(
        (Object.entries(texts) as [Locale, string][]).map(([locale, text]) => [
          locale,
          fitted.get(sceneLineField(scene.id, field, locale)) ?? text,
        ]),
      );
      if (field === 'captions') {
        next.captions = lines;
      } else {
        next[field] = lines;
      }
    }
    return next;
  });
  return { scenes: out, calls };
}

/** A `length` flag (guardrail 3) for every line still over its limit after `fitSceneLines` and the guardrails. */
export function sceneLengthFlags(scenes: readonly SceneTextScene[]): OutputFlag[] {
  return limitedLines(scenes).flatMap(({ scene, field, locale, text }) => {
    const reading = measureReading(text, scene.durationFrames, locale);
    return reading.ok
      ? []
      : [
          {
            output: 'storyboard',
            field: sceneLineField(scene.id, field, locale),
            text: `${String(reading.length)} > ${String(reading.limit)}`,
            reason: 'length' as const,
          },
        ];
  });
}

/**
 * Scene lengths from the generated text (T16 `sceneLimits`), frozen with their limits: durations fit A07–A09, the
 * total is clamped to 450–900, showcases play in recording order. Later edits never change the scenes.
 */
export function sceneLimits(draft: Draft, input: StoryboardInput): SceneTextScene[] {
  const moments = input.understanding.keyMoments;
  const hookFrames = clamp(
    Math.max(MIN_FRAMES.hook, needed(draft.hook)),
    MIN_FRAMES.hook,
    MAX_FRAMES.hook,
  );
  const plans = draft.showcases.map((entry) => {
    const moment = moments[entry.momentIndex];
    if (moment === undefined) {
      throw new StoryboardError(`unknown key moment ${String(entry.momentIndex)}`);
    }
    const asset = input.assets[moment.assetId];
    if (asset === undefined) {
      throw new StoryboardError(`key moment asset "${moment.assetId}" is not among the kit assets`);
    }
    const frames = clamp(
      Math.max(MIN_FRAMES.showcase, needed(entry.captions)),
      MIN_FRAMES.showcase,
      MAX_FRAMES.showcase,
    );
    return {
      id: '',
      moment,
      asset,
      frames,
      captions: entry.captions,
      momentIndex: entry.momentIndex,
    };
  });
  // Footage of one recording plays forward in time order, so no clip replays another (ARCHITECTURE §8 v1.6).
  const showcases = chronological(plans).map((plan, index) => ({
    ...plan,
    id: `showcase-${String(index + 1)}`,
  }));
  let claimFrames = clamp(
    Math.max(MIN_FRAMES.claim, needed(draft.claim)),
    MIN_FRAMES.claim,
    MAX_FRAMES.claim,
  );
  let ctaFrames = clamp(
    Math.max(MIN_FRAMES.cta, needed(draft.cta)),
    MIN_FRAMES.cta,
    MAX_FRAMES.cta,
  );

  // Fit the total into 450–900 frames: extend or trim showcases first, then the claim and CTA holds.
  const total = (): number =>
    hookFrames + claimFrames + ctaFrames + showcases.reduce((sum, s) => sum + s.frames, 0);
  for (let guard = 0; total() < VIDEO_MIN_FRAMES && guard < 100; guard += 1) {
    const shortest = [...showcases].sort((a, b) => a.frames - b.frames)[0];
    if (shortest !== undefined && shortest.frames < 300) {
      shortest.frames = Math.min(300, shortest.frames + (VIDEO_MIN_FRAMES - total()));
    } else if (claimFrames < 150) {
      claimFrames = Math.min(150, claimFrames + (VIDEO_MIN_FRAMES - total()));
    } else {
      ctaFrames += VIDEO_MIN_FRAMES - total();
    }
  }
  while (total() > VIDEO_MAX_FRAMES && showcases.length > 1) {
    showcases.pop();
  }
  if (total() > VIDEO_MAX_FRAMES) {
    throw new StoryboardError(
      `storyboard needs ${String(total())} frames; the maximum is ${String(VIDEO_MAX_FRAMES)}`,
    );
  }

  const scenes: PlannedScene[] = [
    { id: 'hook', kind: 'hook', durationFrames: hookFrames, captions: draft.hook },
    ...showcases.map((showcase): PlannedScene => ({
      id: showcase.id,
      kind: 'showcase',
      durationFrames: showcase.frames,
      momentIndex: showcase.momentIndex,
      captions: showcase.captions,
    })),
    { id: 'claim', kind: 'claim', durationFrames: claimFrames, captions: draft.claim },
    { id: 'cta', kind: 'cta', durationFrames: ctaFrames, captions: draft.cta },
  ];
  return withLimits(scenes, input.locales, () => true);
}

/**
 * The storyboard scenes of a scene text, in code (T16): every scene keeps its id, kind, order and frozen length; the
 * footage scenes get their clips, zooms and stills (`showcaseScenes`). The claim and CTA scenes show the brief's own
 * claim and CTA label in the primary locale (the brief wins, as when the text was written).
 */
export function scenesFromText(scenes: readonly SceneTextScene[], input: StoryboardInput): Scene[] {
  const moments = input.understanding.keyMoments;
  const footage = scenes.flatMap((scene) => {
    if (scene.momentIndex === undefined) {
      return [];
    }
    const moment = moments[scene.momentIndex];
    const asset = moment === undefined ? undefined : input.assets[moment.assetId];
    if (moment === undefined || asset === undefined) {
      throw new StoryboardError(`unknown key moment ${String(scene.momentIndex)}`);
    }
    return [
      { id: scene.id, moment, asset, frames: scene.durationFrames, captions: scene.captions },
    ];
  });
  const clips = new Map(showcaseScenes(footage, input).map((scene) => [scene.id, scene]));
  const primary = input.locales[0];
  const own = (scene: SceneTextScene): Partial<Record<Locale, string>> => {
    const brief =
      scene.kind === 'claim'
        ? input.brief.claim
        : scene.kind === 'cta'
          ? input.brief.cta.label
          : undefined;
    return brief === undefined || primary === undefined || scene.captions[primary] === undefined
      ? scene.captions
      : { ...scene.captions, [primary]: brief };
  };
  return scenes.map((scene): Scene => {
    const extra = {
      ...(scene.chapter === undefined ? {} : { chapter: scene.chapter }),
      ...(scene.eyebrow === undefined ? {} : { eyebrow: scene.eyebrow }),
    };
    const clip = clips.get(scene.id);
    if (clip !== undefined) {
      return { ...clip, ...extra };
    }
    return {
      id: scene.id,
      kind: scene.kind,
      durationFrames: scene.durationFrames,
      captions: own(scene),
      ...(scene.subtitle === undefined ? {} : { subtitle: scene.subtitle }),
      ...(scene.subtitleSource === undefined ? {} : { subtitleSource: scene.subtitleSource }),
      ...extra,
    };
  });
}

/**
 * The key still of a moment (BACKLOG B1): the first settled frame within `searchMs` (3 s) after the moment, even
 * past the next moment; else the first settled frame in the long window (`stillSearchMs`, 8 s) up to the next
 * moment; else, when the whole short window is still loading, the next moment's own still (two pages may share a
 * frame); else the moment itself. Exported for the Vela regression test.
 */
export function keyStillAt(
  timeline: FootageTimeline,
  atMs: number,
  laterMomentsMs: readonly number[],
): number {
  const next = laterMomentsMs.filter((later) => later > atMs).sort((a, b) => a - b);
  const short = settledFrameAt(timeline, atMs, atMs + STABLE_FRAME.searchMs);
  if (short.settled) {
    return short.atMs;
  }
  const long = settledFrameAt(
    timeline,
    atMs,
    Math.min(atMs + STABLE_FRAME.stillSearchMs, next[0] ?? Number.POSITIVE_INFINITY),
  );
  if (long.settled) {
    return long.atMs;
  }
  const step = timeline.stepMs;
  const from = Math.ceil(atMs / step);
  const to = Math.min(
    timeline.skeleton.length - 1,
    Math.floor((atMs + STABLE_FRAME.searchMs) / step),
  );
  let loading = to >= from;
  for (let index = from; index <= to; index += 1) {
    if ((timeline.skeleton[index] ?? 0) < STABLE_FRAME.maxSkeleton) {
      loading = false;
      break;
    }
  }
  const [following, ...rest] = next;
  if (loading && following !== undefined) {
    return keyStillAt(timeline, following, rest);
  }
  return long.atMs;
}

/**
 * Adds the shot library picks (seeded by kitId + templateId). Every showcase of landscape footage (1.3–2.05:1) goes
 * full-bleed at 16:9 (Q3 A4): it opens on its `cropWindow` instead of the whole frame and lands on the key region
 * with room for the bottom caption, which sits on a gradient scrim. Other footage stays framed.
 */
export function applyShots(
  scenes: readonly Scene[],
  input: StoryboardInput,
  random: () => number,
): Scene[] {
  const assetOf = (scene: Scene): StoryboardAssetInfo | undefined =>
    scene.source === undefined ? undefined : input.assets[scene.source.assetId];
  const planned = planShots(
    scenes.map((scene) => {
      const asset = assetOf(scene);
      return { kind: scene.kind, ...(asset === undefined ? {} : { footage: asset.kind }) };
    }),
    random,
    {
      mode: input.mode ?? 'close',
      bleedAllowed: scenes.map((scene) => scene.kind === 'showcase' && canBleed(assetOf(scene))),
    },
  );
  // A clip that continues the previous one opens on the view that one ended on (no jump between scenes).
  const views = new Map<string, Box>();
  return scenes.map((scene, index) => {
    const shot = planned[index];
    if (shot === undefined) {
      return scene;
    }
    const aspect = bleedAspect(assetOf(scene));
    const source = scene.source;
    const landing = scene.zoom?.keyframes[1] ?? scene.zoom?.keyframes[0];
    if (
      aspect === undefined ||
      source === undefined ||
      scene.zoom === undefined ||
      landing === undefined
    ) {
      return { ...scene, shot };
    }
    const timeline = input.timelines?.[source.assetId];
    const still =
      timeline === undefined
        ? undefined
        : (region: Box): number => stillShareIn(timeline, source.startMs, source.endMs, region);
    const opening = cropWindow(aspect, landing.box, still);
    const view = bleedView(landing.box, 'bottom');
    const keyframes = scene.zoom.keyframes.map((frame) =>
      frame.box.join() === landing.box.join()
        ? { ...frame, box: view }
        : frame.box.join() === FULL.join()
          ? { ...frame, box: opening }
          : { ...frame, box: views.get(frame.box.join()) ?? frame.box },
    );
    views.set(landing.box.join(), view);
    return {
      ...scene,
      zoom: { keyframes },
      shot: { ...shot, framing: 'bleed', captionBand: 'bottom' },
    };
  });
}

/**
 * Background music (PRD F-9 v1.7): a seeded choice among the tracks whose energy drop can land on the claim scene;
 * tracks that only fit from their start are the fallback. Undefined when no track is long enough.
 */
export function pickMusic(
  scenes: readonly Scene[],
  tracks: readonly MusicTrackInfo[],
  random: () => number,
): MusicTrackInfo | undefined {
  const claimStartFrames = scenes
    .slice(0, dropSceneIndex(scenes))
    .reduce((sum, scene) => sum + scene.durationFrames, 0);
  const videoMs = msFor(scenes.reduce((sum, scene) => sum + scene.durationFrames, 0));
  const claimStartMs = msFor(claimStartFrames);
  const aligned = tracks.filter((track) => alignMusic(track, claimStartMs, videoMs) !== undefined);
  const fitting = tracks.filter(
    (track) => musicPlacement(track, claimStartMs, videoMs) !== undefined,
  );
  const pool = aligned.length > 0 ? aligned : fitting;
  return pool.length === 0 ? undefined : choose(random, pool);
}

export function userContent(input: StoryboardInput): UserContent[] {
  const moments = input.understanding.keyMoments
    .map((moment, index) => {
      const proof =
        input.brief.proofMoment?.assetId === moment.assetId &&
        input.brief.proofMoment.atMs === moment.atMs
          ? ' (proof moment)'
          : '';
      return `${String(index)}. at ${(moment.atMs / 1000).toFixed(1)} s${proof}: ${moment.reason}`;
    })
    .join('\n');
  // D35: a hook with a rule 1 or 2 flag is never used, not even for tone.
  const hooks = (Object.keys(input.brief.hooks) as HookPlatform[])
    .flatMap((platform) => {
      const index = chosenHookIndex(input.brief, platform);
      const option = index === undefined ? undefined : input.brief.hooks[platform]?.options[index];
      return option === undefined ? [] : [`${platform}: ${option}`];
    })
    .join('\n');
  return [
    { type: 'text', text: `Update text:\n"""\n${input.updateText}\n"""` },
    {
      type: 'text',
      text: `Confirmed brief:\nAudience: ${input.brief.audience}${input.brief.audienceNote === undefined ? '' : ` (${input.brief.audienceNote})`}\nClaim: ${input.brief.claim}\nCTA: ${input.brief.cta.label}\nChosen social hooks (for tone only):\n${hooks || '(none)'}`,
    },
    { type: 'text', text: `Key moments of the recording:\n${moments}` },
  ];
}

/** The guardrail context of scene text (ARCHITECTURE §9 rules 1, 2, 4, 5, 7). */
export function sceneGuardContext(input: StoryboardInput) {
  return {
    facts: input.brief.userProvidedFacts,
    competitorTerms: competitorTerms(input.competitorUrls ?? []),
    ...(input.referenceText === undefined ? {} : { referenceText: input.referenceText }),
    bannedWords: input.bannedWords ?? [],
  };
}

/** The writer call that picks the key moments and writes the scene text (prompt storyboard/v1). */
async function featureDropSceneText(
  input: StoryboardInput,
  config: StepConfig,
  primary: Locale,
): Promise<StepResult<SceneText>> {
  const system = renderPrompt(await loadPrompt('storyboard', STORYBOARD_PROMPT_VERSION), {
    facts:
      input.brief.userProvidedFacts.length === 0
        ? '(none: no quantitative or comparative statements are allowed)'
        : input.brief.userProvidedFacts.map((fact) => `- ${fact}`).join('\n'),
    locales: input.locales.map((locale) => `${locale} (${LANGUAGE_NAMES[locale]})`).join(', '),
    primaryLocale: primary,
    claim: input.brief.claim,
    ctaLabel: input.brief.cta.label,
    template: input.templateId,
    tone:
      (input.mode ?? 'close') === 'close'
        ? 'conservative and factual, no hype.'
        : 'bolder, still factual.',
  });
  const result = await config.client.complete({
    task: 'storyboard',
    promptVersion: STORYBOARD_PROMPT_VERSION,
    role: 'writer',
    system,
    user: userContent(input),
    schema: storyboardResponseSchema(input),
    ...(input.strictFacts === true && input.flagAfterRetries === true
      ? { fallback: storyboardResponseSchema({ ...input, strictFacts: false }) }
      : {}),
    schemaName: 'storyboard_text',
    maxTokens: 4000,
    fingerprint: {
      brief: { ...input.brief, flags: [] },
      understanding: input.understanding,
      updateText: input.updateText,
      templateId: input.templateId,
      locales: input.locales,
      mode: input.mode ?? 'close',
    },
  });
  const context = sceneGuardContext(input);
  const flags: OutputFlag[] = [];
  const fitted = await fitSceneLines(sceneLimits(result.data, input), config.client, primary);
  const scenes = fitted.scenes.map((scene) => {
    const captions: Partial<Record<Locale, string>> = {};
    for (const [locale, text] of Object.entries(scene.captions) as [Locale, string][]) {
      const checked = applyTextGuardrails(`scenes.${scene.id}.captions.${locale}`, text, {
        ...context,
        locale,
      });
      captions[locale] = checked.text;
      flags.push(...checked.flags.map((flag) => ({ output: 'storyboard', ...flag })));
    }
    return { ...scene, captions };
  });
  return {
    data: {
      templateId: input.templateId,
      promptVersion: `storyboard/${STORYBOARD_PROMPT_VERSION}`,
      variant: input.mode ?? 'close',
      locales: [...input.locales],
      scenes,
      flags: [...flags, ...sceneLengthFlags(scenes)],
    },
    calls: [result.call, ...fitted.calls],
  };
}

/**
 * The scene text of a storyboard (T16, the brief phase): the writer picks key moments and writes every scene's text;
 * code checks it, freezes the scene lengths with their character limits and runs the guardrails.
 */
export async function sceneText(
  input: StoryboardInput,
  config: StepConfig,
): Promise<StepResult<SceneText>> {
  const primary = input.locales[0];
  if (primary === undefined) {
    throw new StoryboardError('at least one locale is required');
  }
  if (input.understanding.keyMoments.length === 0) {
    throw new StoryboardError(
      'a storyboard needs product footage; text-only (L0) kits skip this step',
    );
  }
  return input.templateId === 'changelog'
    ? changelogSceneText(input, config, primary)
    : featureDropSceneText(input, config, primary);
}

/**
 * The storyboard of a scene text, in code only (T16 `storyboarding`): clips, zooms and stills from the footage
 * timeline, shots and music seeded by kitId + templateId. Scene count, order and lengths are the text's own.
 */
export function storyboardFromText(text: SceneText, input: StoryboardInput): StoryboardResult {
  if (text.templateId !== input.templateId) {
    throw new StoryboardError(
      `the scene text was written for the ${text.templateId} template, not ${input.templateId}`,
    );
  }
  if (text.locales.join() !== input.locales.join()) {
    throw new StoryboardError(
      `the scene text has locales ${text.locales.join(', ')}, not ${input.locales.join(', ')}`,
    );
  }
  if (input.templateId === 'changelog') {
    return changelogFromText(text, input);
  }
  // One generator per kit and template: the same kit always gets the same shots and track (ADR 21).
  const random = seededRandom(`${input.kitId}:${input.templateId}`);
  const scenes = applyShots(scenesFromText(text.scenes, input), input, random);
  const track = input.music === undefined ? undefined : pickMusic(scenes, input.music, random);
  const board = StoryboardSchema.parse({
    kitId: input.kitId,
    version: input.version ?? 1,
    templateId: input.templateId,
    templateVersion: input.templateVersion,
    variant: input.mode ?? 'close',
    ...(input.style === undefined ? {} : { style: input.style }),
    brandKitId: input.brandKitId,
    scenes,
    ...(track === undefined ? {} : { audio: { musicTrackId: track.id, sfx: true } }),
  });
  return { storyboard: board, flags: text.flags };
}

/** `sceneText` then `storyboardFromText`: the whole step in one call (evals, tests, kits without a preview). */
export async function storyboard(
  input: StoryboardInput,
  config: StepConfig,
): Promise<StepResult<StoryboardResult>> {
  const text = await sceneText(input, config);
  return { data: storyboardFromText(text.data, input), calls: text.calls };
}
