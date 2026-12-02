import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { CopyInput, LlmClient } from '@shipreel/ai';
import {
  analyze,
  askAlongside,
  brief as briefStep,
  copy as copyStep,
  editDistance,
  embeddedGif,
  embedGif,
  factsFromText,
  guardBrief,
  guardSceneText,
  guardStoryboardText,
  intent as intentStep,
  pickMusic,
  sceneText as sceneTextStep,
  seededRandom,
  storyboardFromText,
} from '@shipreel/ai';
import type { BriefInput, SceneGuardInput, StoryboardInput } from '@shipreel/ai';
import type { MusicTrack } from '@shipreel/audio';
import { musicTracks, resolveMusicTrack, sfxFor, stepMusicTrack } from '@shipreel/audio';
import { pickTagline } from '@shipreel/capture';
import type {
  KitAsset,
  RenderKitDeps,
  RenderKitInput,
  SceneTime,
  TemplateName,
} from '@shipreel/compositions';
import {
  gifFileName,
  planMotion,
  renderKit,
  renderKitPreview,
  TEMPLATE_VERSIONS,
  templateName,
  transitionsOf,
  videoSceneTimes,
  withTransitions,
} from '@shipreel/compositions';
import type { BrandAnalysis, IngestedAsset, MediaTools } from '@shipreel/media';
import { contactSheet, ingestUploads, prepareLogo } from '@shipreel/media';
import type {
  AssetMasks,
  Box,
  Brief,
  BriefFlag,
  BriefStep,
  BriefVersionSource,
  BrandKit,
  CopyPlatform,
  FootageTimeline,
  Frame,
  HookPlatform,
  ImageCardRatio,
  Intent,
  LlmCall,
  Locale,
  MusicMood,
  OutputFlag,
  OutputSelection,
  ProductUnderstanding,
  Ratio,
  ReferenceCapture,
  RenderedFile,
  RenderRun,
  SceneText,
  SkippedPost,
  StepName,
  Storyboard,
  StyleMode,
  StyleParams,
  TextEdits,
  TextOutput,
  TransitionLevel,
  UrlCapture,
} from '@shipreel/schema';
import {
  AssetMasksSchema,
  BoxSchema,
  briefOf,
  CopyStepSchema,
  dropSceneIndex,
  HookPlatformSchema,
  hasTextOutputs,
  IngestStepSchema,
  inputLevel,
  IntentSchema,
  isTextOnlySelection,
  musicPlacement,
  OutputFlagSchema,
  ownSiteText,
  parseBriefStep,
  ProductUnderstandingSchema,
  RED_FLAG_REASONS,
  RenderedFileSchema,
  settledFrameAt,
  SHARP_RECORDING_WIDTH,
  stepOutputSchema,
  StoryboardSchema,
  textOutputKey,
  toStepOutput,
  VIDEO_FPS,
  withBriefVersion,
} from '@shipreel/schema';
import { z } from 'zod';

import type { KitOptions, ResumeStep } from './args.js';
import type { KitCost, StepTiming } from './cost.js';
import { buildCost } from './cost.js';
import { briefLines, flagLines, renderAudioLines, storyboardLines } from './print.js';
import { generatedVersion } from './text-edits.js';

// `pnpm cli kit` (PRD §10 Phase 0; ARCHITECTURE §4, ADR 20): runs the pure pipeline steps in order on the
// founder's machine — (intent) → ingest.upload → analyze → brief → (confirm) → storyboard → (confirm) → render +
// media.derive → copy — and writes the selected files, one step JSON per step and cost.json. With `autopilot`
// (PRD v1.8 principle 3: render directly) there are no confirmation stops and no preview stills; the brief is
// returned with the result for the UI to show and edit.
// T16 (ARCHITECTURE §5 20 秒預覽): the brief phase writes the brief and the scene text (`sceneText`, one storyboard
// call); a UI's `preview` hook is the 20 s `previewing` gate; `storyboard` then builds the storyboard in code from the
// latest text version. The CLI and autopilot runs have no preview hook and skip the countdown (P2).

/** Stops the run on purpose (declined confirmation, red flags under --yes) with a message and an exit code. */
export class KitStop extends Error {
  override readonly name = 'KitStop';
  readonly exitCode: number;
  /** The red flags that stopped the run (exit 3 under --yes, exit 1 on a resumed autopilot run), for `--json`. */
  readonly flags: readonly (BriefFlag | OutputFlag)[];

  constructor(message: string, exitCode: number, flags: readonly (BriefFlag | OutputFlag)[] = []) {
    super(message);
    this.exitCode = exitCode;
    this.flags = flags;
  }
}

export interface KitDeps {
  readonly client: LlmClient;
  readonly mockLlm: boolean;
  /** Who answers the AI steps (D48): OpenRouter (default) or the user's agent through handoff files (cost.json). */
  readonly brain?: 'openrouter' | 'agent';
  readonly render: RenderKitDeps;
  readonly tools: MediaTools;
  readonly confirm: (question: string) => Promise<boolean>;
  readonly log: (line: string) => void;
  readonly now: () => Date;
  /** Product URL capture (ingest.url); absent when the config has no capture user agent. */
  readonly capture?: (url: string, outDir: string) => Promise<UrlCapture>;
  /** Reference URL capture (ingest.reference); absent when the config has no capture user agent. */
  readonly captureReference?: (url: string, outDir: string) => Promise<ReferenceCapture>;
  /** Step progress for UIs (the CLI prints `▶ step` lines through `log`). */
  readonly onStep?: (step: StepName | 'preview' | 'previewing', state: 'start' | 'done') => void;
  /**
   * The 20 s preview (T16, ARCHITECTURE §5 `previewing`): called once after a fresh brief phase with the kit's text;
   * resolves when rendering may start (Render now, or the countdown ran out). Edits made meanwhile are saved to
   * steps/brief.json (`editKitText`) and the run goes on from the latest version; `calls` are the LLM calls those
   * edits made (P3). Absent for the CLI and autopilot runs, which skip the countdown (P2).
   */
  readonly preview?: (text: BriefStep) => Promise<{ readonly calls: readonly LlmCall[] }>;
  /**
   * Brief review for UIs (PRD F-4): shows the brief, returns the edited one (claim, CTA, chosen hook…) or undefined
   * to stop. Edits are re-checked by the guardrails; red flags send the brief back until they are resolved.
   * Replaces `confirm` for the brief; `--yes` does not apply.
   */
  readonly reviewBrief?: (brief: Brief) => Promise<Brief | undefined>;
  /** Storyboard review for UIs (PRD F-5): the storyboard with its 4 key stills; false stops. Replaces `confirm`. */
  readonly reviewStoryboard?: (
    storyboard: Storyboard,
    stills: readonly PreviewStill[],
  ) => Promise<boolean>;
}

export interface PreviewStill {
  readonly sceneId: string;
  readonly frame: number;
  /** Absolute path under `<out>/preview/`. */
  readonly path: string;
}

/** A deliverable with what it is (T42 `--json`). */
export interface KitFile {
  /** Absolute path. */
  readonly path: string;
  readonly kind: RenderedFile['kind'] | TextOutput['kind'] | 'newsletter_html';
  /** Videos, covers, carousel pages and image cards; a GIF keeps the source aspect. */
  readonly ratio?: Ratio;
  readonly locale: Locale;
  /** Posts only. */
  readonly platform?: CopyPlatform;
}

/** One key still cut from a rendered video (T42 `--stills`): a settled frame late in each scene, lines fully shown. */
export interface KeyStill {
  /** Absolute path under `<out>/stills/`. */
  readonly path: string;
  readonly ratio: Ratio;
  readonly locale: Locale;
  readonly sceneId: string;
  /** The frame in the rendered video (30 fps). */
  readonly frame: number;
}

export interface KitReport {
  readonly outDir: string;
  /** Deliverables, relative to `outDir`. */
  readonly files: readonly string[];
  /** The same deliverables with their kind, ratio, locale and platform (T42). */
  readonly deliverables: readonly KitFile[];
  /** Key stills of the rendered videos and their contact sheet, with `--stills` (T42). */
  readonly keyStills: readonly KeyStill[];
  readonly contactSheet?: string;
  readonly flags: readonly OutputFlag[];
  readonly cost: KitCost;
  /** The 4 key stills rendered before the storyboard confirmation, when they were (PRD F-5). */
  readonly stills: readonly PreviewStill[];
  /** What the kit says (PRD v1.8 F-4: shown with the result, editable). */
  readonly brief: Brief;
  /** The scene text of the current brief version (T16), absent for text-only kits. */
  readonly sceneText?: SceneText;
  /** The current brief version and its edit distance from the generated text (P1, P4). */
  readonly briefVersion: number;
  readonly editDistance: number;
  /** Posts not written: every hook of the platform has a rule 1 or 2 flag (D35). */
  readonly skipped: readonly SkippedPost[];
  readonly understanding: ProductUnderstanding;
  /** Absent for text-only kits. */
  readonly storyboard?: Storyboard;
  /** The parsed request, when the run started with `intent`. */
  readonly intent?: Intent;
  readonly brandKit: BrandKit;
  /** The selection, template and mode the run actually used (after `intent`). */
  readonly selection: OutputSelection;
  readonly template: TemplateName;
  readonly mode: StyleMode;
  /** The saved storyboard's transition level (default for text-only kits). */
  readonly transitions: TransitionLevel;
  /** Length of the rendered videos in frames (varied transitions re-time them), when the kit has a storyboard. */
  readonly videoFrames?: number;
  /**
   * Per selected video ratio, where each scene sits in the video as rendered and the frame its lines are fully shown
   * (S7-W5 C5: the results page shows the ranges and seeks there). From the same plan the videos render.
   */
  readonly sceneTimes?: Partial<Record<Ratio, readonly SceneTime[]>>;
}

/** An edit of a finished kit (result page or a thread follow-up, UX3). */
export interface KitEdits {
  /**
   * The results page's text edit (T16, PRD F-5): applied by `editKitText` as a new brief version, then the storyboard
   * is rebuilt in code and re-rendered (phases `text`, `videos`); no LLM call except the P3 translation.
   */
  readonly text?: TextEdits;
  /** The Posts tab's hook switch per platform (PRD F-4): one `copy` call for those platforms (phase `copy`). */
  readonly hooks?: Partial<Record<HookPlatform, number>>;
  readonly mode?: StyleMode;
  readonly template?: TemplateName;
  /**
   * Music change, relative to the kit's current track (UX3.1): `calm` = one step calmer, `upbeat` = one step
   * livelier, `none` = silent. Re-renders the videos only; stills keep their files.
   */
  readonly music?: MusicMood;
  /** Render only these ratios (a follow-up "Also make 9:16"). */
  readonly videoRatios?: readonly Ratio[];
  /** Add the carousel (a follow-up "Add a carousel PDF"): rendered from the saved storyboard, nothing else re-runs. */
  readonly carousel?: boolean;
  /** Write only these posts (a follow-up "Write the X post"). */
  readonly copyPlatforms?: readonly CopyPlatform[];
  /** Whole-video transition level (Q2 "Fewer" / "Default" / "More varied transitions"): re-renders the videos only. */
  readonly transitions?: TransitionLevel;
  /** Add the GIF and its silent MP4 (results page "Add formats", S7-W2): rendered from the saved storyboard. */
  readonly gif?: boolean;
  /** Add these image cards (S7-W2): rendered from the saved storyboard. */
  readonly imageCardRatios?: readonly ImageCardRatio[];
  /** Add the changelog entry / newsletter blurb (S7-W2): one `copy` call for the added formats only. */
  readonly changelog?: boolean;
  readonly newsletter?: boolean;
  /**
   * Masks per asset (results page "Review masks", PRD F-5, S7-W2 R1): each asset given gets this set of boxes for the
   * whole recording, the others keep theirs. Saved in the kit folder (`masks.json`); the storyboard is rebuilt in code
   * with them and every output re-renders; no LLM call.
   */
  readonly masks?: AssetMasks;
}

export type RerenderPhase = 'stills' | 'text' | 'masks' | 'carousel' | 'videos' | 'copy';

/** The kit's current GIF among its files (`clip-<hash>.gif`), for a copy-only re-run to embed (S7-W2). */
export const gifOf = (files: readonly string[]): string | undefined =>
  files.find((name) => /^clip-[^/]+\.gif$/.test(name));

/**
 * Options for re-running a finished kit with edits, reusing its folder and saved steps: `stills` re-runs the
 * storyboard, carousel, cards, GIF and copy (no video); `text` and `masks` rebuild the storyboard in code from the
 * latest text version (and the kit's masks) with the current track, and render the carousel, cards and GIF (no copy,
 * no LLM call, T16, S7-W2); `carousel` renders only the stills the edit adds from the saved storyboard (the carousel,
 * image cards, the GIF); `videos` renders only the videos (or the ratios asked for) from the saved storyboard, with
 * the music change if any; `copy` writes only the posts asked for (or of the switched hooks) and the added changelog
 * entry or newsletter blurb, embedding the kit's GIF. The router is not run again: the first run's selection and facts
 * are passed explicitly.
 */
export function rerenderOptions(
  options: KitOptions,
  previous: Pick<KitReport, 'selection' | 'template' | 'mode' | 'brief' | 'intent'> &
    Partial<Pick<KitReport, 'transitions' | 'files'>>,
  edits: KitEdits,
  phase: RerenderPhase,
): KitOptions {
  const rest: KitOptions = { ...options };
  delete (rest as { intent?: unknown }).intent;
  delete (rest as { musicChange?: unknown }).musicChange;
  delete (rest as { masks?: unknown }).masks;
  delete (rest as { masksFile?: unknown }).masksFile;
  delete (rest as { keepAudio?: unknown }).keepAudio;
  delete (rest as { gifFile?: unknown }).gifFile;
  const selection = previous.selection;
  const nothingElse = {
    carousel: false,
    imageCardRatios: [] as OutputSelection['imageCardRatios'],
    gif: false,
    copyPlatforms: [] as OutputSelection['copyPlatforms'],
    changelog: false,
    newsletter: false,
  };
  const hookPlatforms =
    edits.hooks === undefined ? undefined : (Object.keys(edits.hooks) as HookPlatform[]);
  const addsText = edits.changelog === true || edits.newsletter === true;
  const rebuild = phase === 'text' || phase === 'masks';
  const phased: OutputSelection =
    phase === 'stills'
      ? { ...selection, carousel: edits.carousel ?? selection.carousel, videoRatios: [] }
      : rebuild
        ? { ...selection, copyPlatforms: [], changelog: false, newsletter: false, videoRatios: [] }
        : phase === 'carousel'
          ? {
              ...selection,
              ...nothingElse,
              carousel: edits.carousel === true,
              gif: edits.gif === true,
              imageCardRatios: [...(edits.imageCardRatios ?? [])],
              videoRatios: [],
            }
          : phase === 'videos'
            ? {
                ...selection,
                ...nothingElse,
                videoRatios: [...(edits.videoRatios ?? selection.videoRatios)],
              }
            : {
                ...selection,
                ...nothingElse,
                videoRatios: [],
                copyPlatforms: [
                  ...(edits.copyPlatforms ??
                    hookPlatforms ??
                    (addsText ? [] : selection.copyPlatforms)),
                ],
                changelog: edits.changelog === true,
                newsletter: edits.newsletter === true,
              };
  const gif = gifOf(previous.files ?? []);
  return {
    ...rest,
    selection: phased,
    template: edits.template ?? previous.template,
    mode: edits.mode ?? previous.mode,
    facts: previous.brief.userProvidedFacts,
    ...(phase === 'videos' && edits.music !== undefined ? { musicChange: edits.music } : {}),
    // The transition level rides along, so a storyboard re-run keeps it and a transition edit sets it.
    ...((edits.transitions ?? previous.transitions) === undefined
      ? {}
      : { transitions: edits.transitions ?? previous.transitions }),
    // A rebuild in code keeps the track (a Calmer edit, then Apply), and takes the edit's masks (S7-W2).
    ...(rebuild ? { keepAudio: true } : {}),
    ...(rebuild && edits.masks !== undefined ? { masks: edits.masks } : {}),
    ...(phase === 'copy' && gif !== undefined ? { gifFile: gif } : {}),
    autopilot: true,
    yes: false,
    from: phase === 'stills' || rebuild ? 'storyboard' : phase === 'copy' ? 'copy' : 'render',
  };
}

/** What a relative music edit does to a saved storyboard (UX3.1 "Calmer music"). */
export interface MusicChangePlan {
  readonly before?: MusicTrack;
  /** The track after the change; undefined = silent. Equal to `before` when nothing changes. */
  readonly after?: MusicTrack;
  /** Set when nothing changes: already the calmest (or liveliest) track that fits the video, or already silent. */
  readonly unchanged?: 'calmest' | 'liveliest' | 'silent';
}

/**
 * The music edit on a saved storyboard, deterministic: one step calmer or livelier than the current track among the
 * tracks long enough for the video, never the same track; at the end of the range the track stays. A silent kit
 * gets the pool's seeded pick; `none` silences it.
 */
export function planMusicChange(
  storyboard: Storyboard,
  change: MusicMood,
  kitId: string,
): MusicChangePlan {
  const before = resolveMusicTrack(storyboard.audio?.musicTrackId);
  if (change === 'none') {
    return before === undefined ? { unchanged: 'silent' } : { before };
  }
  if (before === undefined) {
    const picked = pickMusic(
      storyboard.scenes,
      musicTracks(change),
      seededRandom(`${kitId}:music:${change}`),
    );
    const after = resolveMusicTrack(picked?.id);
    return after === undefined ? { unchanged: 'silent' } : { after };
  }
  const times = musicTimes(storyboard);
  const after = stepMusicTrack(
    musicTracks(),
    before.id,
    change === 'calm' ? 'calmer' : 'livelier',
    (track) => musicPlacement(track, times.claimStartMs, times.videoMs) !== undefined,
  );
  return after === undefined
    ? { before, after: before, unchanged: change === 'calm' ? 'calmest' : 'liveliest' }
    : { before, after };
}

const trackName = (track: MusicTrack | undefined): string =>
  track === undefined ? 'no music' : `"${track.title}" (${track.energy})`;

/** The log line of a music edit. */
export function musicChangeLine(plan: MusicChangePlan): string {
  switch (plan.unchanged) {
    case 'calmest':
      return `  Music: ${trackName(plan.before)} is already the calmest track that fits; unchanged.`;
    case 'liveliest':
      return `  Music: ${trackName(plan.before)} is already the liveliest track that fits; unchanged.`;
    case 'silent':
      return '  Music: none; unchanged.';
    case undefined:
      return `  Music: ${trackName(plan.before)} → ${trackName(plan.after)}.`;
  }
}

/** What the run uses after the `intent` router: the options' selection, the facts of both, the router's locale. */
interface EffectiveOptions {
  readonly selection: OutputSelection;
  /** Absent: chosen after analyze (`defaultTemplate`). */
  readonly template?: TemplateName;
  readonly mode: StyleMode;
  readonly facts: readonly string[];
  readonly toneHints: readonly string[];
}

/**
 * Chips (flags) are authoritative (UX3): the selection, template and mode never come from the text. The router
 * adds the verbatim facts and, unless `--locales` was given, the locale the text asks for or is written in.
 * T27: every sentence of the update text with a number, percentage, multiplier or comparative that `--fact` and the
 * router do not already back is a fact too, word for word (`factsFromText`, no model): the user wrote it, so the
 * brief may state it and guardrail 1 backs it (by value: 100,000 = 100000 = 100k, 3x = 3×). A number the text does
 * not hold stays unbacked; a comparative is backed only as the text words it.
 */
export function resolveIntent(
  options: KitOptions,
  parsed: Intent | undefined,
  updateText = '',
): EffectiveOptions {
  const given = [...new Set([...options.facts, ...(parsed?.userProvidedFacts ?? [])])];
  const facts = [...given, ...factsFromText(updateText, given)];
  const locales =
    parsed === undefined || options.intent === undefined || options.intent.locales
      ? options.selection.locales
      : [parsed.locale];
  return {
    selection: { ...options.selection, locales },
    ...(options.template === undefined ? {} : { template: options.template }),
    mode: options.mode,
    facts,
    toneHints: options.toneHints ?? [],
  };
}

/**
 * The template when none is given (Q3, founder 2026-10-22): "changelog" when a 16:9 video is asked for and the
 * recording has at least two key moments to group into chapters; else feature-drop.
 */
export function defaultTemplate(keyMoments: number, selection: OutputSelection): TemplateName {
  return keyMoments >= 2 && selection.videoRatios.includes('16:9') ? 'changelog' : 'feature-drop';
}

/** The kit's template: the one given (`--template`, an eval case's pin), else `defaultTemplate` on the chips. */
export function templateFor(
  options: Pick<KitOptions, 'template' | 'templateSelection'>,
  keyMoments: number,
  selection: OutputSelection,
): TemplateName {
  return options.template ?? defaultTemplate(keyMoments, options.templateSelection ?? selection);
}

/**
 * The changelog storyboard's kit metadata (Q3): the product name from the captured product page title ("Name |
 * Tagline"), the release month of the kit, and (Q4) the own site's tagline (`pickTagline`: hero heading,
 * subheading, meta description or title part, never a call to action, B6) with every captured own-site text, so the storyboard
 * uses it only as a verbatim quote. Only the product URL's capture is read, never the reference site's.
 */
export function changelogInput(
  ingest: Pick<IngestData, 'capture'>,
  createdAt: string,
): {
  productName?: string;
  tagline?: string;
  ownSiteText?: string;
  release: { year: number; month: number };
} {
  const date = new Date(createdAt);
  const release = { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 };
  const pages = ingest.capture?.status === 'ok' ? ingest.capture.pages : [];
  const title = pages[0]?.title;
  if (title === undefined) {
    return { release };
  }
  const [name] = title.split(/\s+[|–—:-]\s+/).map((part) => part.trim());
  const tagline = pickTagline(pages);
  return {
    ...(name !== undefined && name.length >= 2 && name.length <= 40 ? { productName: name } : {}),
    ...(tagline === undefined ? {} : { tagline: tagline.text, ownSiteText: ownSiteText(pages) }),
    release,
  };
}

/**
 * The brand-color log lines (P0-5.2), naming where the colors actually came from: `--brand-color`, the product
 * page's CSS, its desktop screenshot or the neutral default (`ingest.url` records which in `origin`), or the
 * uploaded frames when there is no captured page. The frames' confidence shows only when the frames were used.
 */
export function brandColorLines(
  ingest: Pick<IngestData, 'brandKit' | 'brandAnalysis' | 'capture'>,
  colors: readonly string[],
  manual: boolean,
): string[] {
  const analysis = ingest.brandAnalysis;
  const fromFrames = !manual && ingest.capture?.status !== 'ok';
  const source = manual
    ? 'from --brand-color'
    : !fromFrames
      ? ingest.brandKit.origin === 'screenshot'
        ? 'from the product page screenshot, none clear in its CSS'
        : ingest.brandKit.origin === 'default'
          ? 'neutral default, no clear color on the product page'
          : 'from the product page CSS'
      : analysis === undefined
        ? 'from the uploaded frames'
        : `from the uploaded frames, ${analysis.confidence} confidence`;
  const lines = [
    `  Brand colors ${colors.join(', ')} (${source})${analysis === undefined ? '' : `; product UI is ${analysis.theme}`}.`,
  ];
  if (fromFrames && analysis?.confidence === 'low') {
    lines.push(
      `  Brand color confidence is low (${analysis.reasons.join('; ')}). Pass --brand-color <hex> to set it.`,
    );
  } else if (!manual && !fromFrames && ingest.brandKit.origin === 'default') {
    lines.push(
      '  No brand color found on the product page (PRD F-1). Pass --brand-color <hex> to set it.',
    );
  }
  return lines;
}

const STEP_ORDER = [
  'intent',
  'ingest.upload',
  'analyze',
  'brief',
  'storyboard',
  'render',
  'copy',
] as const;
type RunStep = (typeof STEP_ORDER)[number];

/** Step keys of cost.json in pipeline order, whatever order they finished in (copy runs alongside the render, T16). */
const COST_ORDER = [
  'intent',
  'ingest.upload',
  'analyze',
  'brief',
  'previewing',
  'storyboard',
  'preview',
  'render',
  'copy',
  'stills',
];

function inStepOrder<T>(record: Readonly<Record<string, T>>): Record<string, T> {
  const rank = (step: string): number => {
    const index = COST_ORDER.indexOf(step);
    return index < 0 ? COST_ORDER.length : index;
  };
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => rank(a) - rank(b)));
}

interface IngestData {
  readonly assets: readonly IngestedAsset[];
  readonly frames: readonly Frame[];
  readonly brandKit: BrandKit;
  /** Accents, light or dark UI and confidence of the frame colors (absent in step files from before Q1). */
  readonly brandAnalysis?: BrandAnalysis;
  /** 10 fps footage timelines per asset (absent in step files from before Q1). */
  readonly timelines?: Readonly<Record<string, FootageTimeline>>;
  readonly capture?: UrlCapture;
  readonly reference?: ReferenceCapture;
  readonly pageText?: string;
}

const msFor = (frames: number): number => Math.round((frames / VIDEO_FPS) * 1000);

/** `--stills` cuts each scene this many frames before its end (0.4 s), after its reveal and before the next cut. */
const STILL_TAIL_FRAMES = 12;

/** Claim start and video length in ms, for aligning the music's drop. */
function musicTimes(storyboard: Storyboard): { claimStartMs: number; videoMs: number } {
  const claim = storyboard.scenes
    .slice(0, dropSceneIndex(storyboard.scenes))
    .reduce((sum, scene) => sum + scene.durationFrames, 0);
  const total = storyboard.scenes.reduce((sum, scene) => sum + scene.durationFrames, 0);
  return { claimStartMs: msFor(claim), videoMs: msFor(total) };
}

/** Without a reference site, the template theme follows the product UI (light or dark, ARCHITECTURE §8 v1.6). */
function productUiStyle(
  brandKit: BrandKit,
  analysis: BrandAnalysis | undefined,
): StyleParams | undefined {
  if (analysis === undefined) {
    return undefined;
  }
  return {
    palette: [...brandKit.colors],
    fontClass: 'sans',
    theme: analysis.theme,
    radius: 'small',
    density: 'regular',
  };
}

interface StoryboardData {
  readonly storyboard: Storyboard;
  readonly flags: readonly OutputFlag[];
}

interface CopyData {
  readonly outputs: readonly TextOutput[];
  readonly flags: readonly OutputFlag[];
  /** Absent in copy steps saved before D35. */
  readonly skipped?: readonly SkippedPost[];
}

/**
 * The kit's text outputs after a re-run that wrote some of them (S7-W2): the new outputs replace those of the same
 * platform or format and locale, with their flags, and the skipped posts are renewed for the platforms asked for.
 */
function mergeCopy(
  saved: CopyData,
  next: CopyData,
  selection: Pick<OutputSelection, 'copyPlatforms'>,
): CopyData {
  const keys = new Set(next.outputs.map(textOutputKey));
  const asked = new Set<string>(selection.copyPlatforms);
  const replaced = (key: string): boolean =>
    keys.has(key) || [...asked].some((platform) => key.startsWith(`social:${platform}:`));
  return {
    outputs: [
      ...saved.outputs.filter((output) => !replaced(textOutputKey(output))),
      ...next.outputs,
    ].sort((a, b) => textOutputKey(a).localeCompare(textOutputKey(b))),
    flags: [...saved.flags.filter((flag) => !replaced(flag.output)), ...next.flags],
    skipped: [
      ...(saved.skipped ?? []).filter((post) => !asked.has(post.platform)),
      ...(next.skipped ?? []),
    ],
  };
}

const MaskEntrySchema = z.object({ assetFile: z.string().min(1), masks: z.array(BoxSchema) });
const MasksFileSchema = z.union([MaskEntrySchema, z.array(MaskEntrySchema)]);

/** Reads a masks file ({assetFile, masks} or an array of them) into masks per upload id. */
export async function readMasks(path: string, uploads: KitOptions['uploads']): Promise<AssetMasks> {
  const parsed = MasksFileSchema.safeParse(JSON.parse(await readFile(path, 'utf8')));
  if (!parsed.success) {
    throw new KitStop(
      `--masks ${basename(path)}: expected {"assetFile", "masks": [[x, y, w, h]]} or an array of them`,
      2,
    );
  }
  const entries = Array.isArray(parsed.data) ? parsed.data : [parsed.data];
  const masks: Record<string, Box[]> = {};
  for (const entry of entries) {
    const upload = uploads.find((candidate) => basename(candidate.path) === entry.assetFile);
    if (upload === undefined) {
      throw new KitStop(`--masks: ${entry.assetFile} is not one of the uploaded files`, 2);
    }
    masks[upload.id] = [...(masks[upload.id] ?? []), ...entry.masks];
  }
  return masks;
}

/** The kit's masks per asset (S7-W2 R1), in the kit folder: read by every run, written by `--masks` and mask edits. */
export const KIT_MASKS_FILE = 'masks.json';

/** The masks saved in a kit folder; undefined when there are none. */
export async function readKitMasks(outDir: string): Promise<AssetMasks | undefined> {
  let raw: string;
  try {
    raw = await readFile(join(outDir, KIT_MASKS_FILE), 'utf8');
  } catch {
    return undefined;
  }
  return AssetMasksSchema.parse(JSON.parse(raw));
}

async function writeKitMasks(outDir: string, masks: AssetMasks): Promise<void> {
  await writeFile(join(outDir, KIT_MASKS_FILE), `${JSON.stringify(masks, null, 2)}\n`);
}

/** The kit's masks after an edit: each asset given gets its new set, the rest keep theirs; empty sets drop out. */
export function mergeMasks(saved: AssetMasks | undefined, change: AssetMasks): AssetMasks {
  return Object.fromEntries(
    Object.entries({ ...saved, ...change }).filter(([, boxes]) => boxes.length > 0),
  );
}

/** File name of a text output in the kit folder. */
export function textFileName(output: TextOutput, extension: 'txt' | 'md' | 'html' = 'md'): string {
  switch (output.kind) {
    case 'social':
      return `copy-${output.platform}-${output.locale}.txt`;
    case 'changelog':
      return `changelog-${output.locale}.md`;
    case 'newsletter':
      return `newsletter-${output.locale}.${extension === 'html' ? 'html' : 'md'}`;
  }
}

function blocking(flags: readonly (BriefFlag | OutputFlag)[]): (BriefFlag | OutputFlag)[] {
  // Red flags (PRD F-4, ARCHITECTURE §9 rules 1 and 2): they stop a pre-confirmed run until a human fixes them.
  return flags.filter((flag) => RED_FLAG_REASONS.has(flag.reason));
}

const StepEnvelopeSchema = stepOutputSchema(z.unknown());
const StoryboardStepFlagsSchema = z.object({ flags: z.array(OutputFlagSchema).optional() });

const issueList = (error: z.ZodError): string =>
  error.issues
    .map(
      (issue) => `${issue.path.length === 0 ? '(root)' : issue.path.join('.')}: ${issue.message}`,
    )
    .join('; ');

/** A saved step's data through its schema (B9); exit code 2 names the file and the field. */
function validStep<T>(step: string, schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new KitStop(`steps/${step}.json is not valid: ${issueList(parsed.error)}`, 2);
  }
  return parsed.data;
}

/** Red flags on lines a kit uses: every red flag but a hook's (a flagged hook is never used, D35). */
function usedRed(flags: readonly (BriefFlag | OutputFlag)[]): (BriefFlag | OutputFlag)[] {
  return blocking(flags).filter((flag) => !flag.field.startsWith('hooks.'));
}

export async function runKit(options: KitOptions, deps: KitDeps): Promise<KitReport> {
  const started = performance.now();
  const createdAt = deps.now().toISOString();
  const stepsDir = join(options.outDir, 'steps');
  const workDir = join(options.outDir, 'work');
  await mkdir(stepsDir, { recursive: true });
  await mkdir(workDir, { recursive: true });

  const updateText = (await readFile(options.updateFile, 'utf8')).trim();
  // The kit's masks (S7-W2 R1): `--masks` replaces them, a mask edit changes the assets it names, else the saved set.
  let masks: AssetMasks | undefined;
  if (options.masksFile !== undefined) {
    masks = await readMasks(options.masksFile, options.uploads);
    await writeKitMasks(options.outDir, masks);
  } else if (options.masks !== undefined) {
    masks = mergeMasks(await readKitMasks(options.outDir), options.masks);
    await writeKitMasks(options.outDir, masks);
  } else {
    masks = await readKitMasks(options.outDir);
  }
  const fromIndex = options.from === undefined ? 0 : STEP_ORDER.indexOf(options.from);
  const timings: Record<string, StepTiming> = {};
  const callsByStep: Record<string, LlmCall[]> = {};
  let confirmSeconds = 0;

  const save = async (
    step: StepName,
    data: unknown,
    extra: {
      llmCalls?: readonly LlmCall[];
      renderSeconds?: number;
      render?: RenderRun;
      templateVersion?: string;
    } = {},
  ): Promise<void> => {
    const envelope = toStepOutput({ step, kitId: options.kitId, createdAt, data, ...extra });
    await writeFile(join(stepsDir, `${step}.json`), `${JSON.stringify(envelope, null, 2)}\n`);
  };
  const load = async (step: string): Promise<{ data: unknown; calls: LlmCall[] }> => {
    const path = join(stepsDir, `${step}.json`);
    let raw: string;
    try {
      raw = await readFile(path, 'utf8');
    } catch {
      throw new KitStop(
        `--from ${options.from ?? ''}: ${path} is missing; run the earlier steps first`,
        2,
      );
    }
    // B9: a saved step is checked like any input; a broken file stops the run naming the file and the field.
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch (error) {
      throw new KitStop(
        `steps/${step}.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
        2,
      );
    }
    const envelope = StepEnvelopeSchema.safeParse(json);
    if (!envelope.success) {
      throw new KitStop(
        `steps/${step}.json is not a valid step file: ${issueList(envelope.error)}`,
        2,
      );
    }
    return { data: envelope.data.data, calls: [...envelope.data.usage.llmCalls] };
  };
  /** Runs a step, or loads its saved JSON when the run resumes from a later step. */
  const step = async <T>(
    name: RunStep,
    run: () => Promise<{ data: T; calls?: readonly LlmCall[] }>,
    parse: (data: unknown) => T,
  ): Promise<T> => {
    if (STEP_ORDER.indexOf(name) < fromIndex) {
      const saved = await load(name);
      timings[name] = { seconds: 0, reused: true };
      callsByStep[name] = saved.calls;
      return parse(saved.data);
    }
    deps.log(`▶ ${name}`);
    deps.onStep?.(name, 'start');
    const t0 = performance.now();
    const result = await run();
    timings[name] = { seconds: (performance.now() - t0) / 1000, reused: false };
    callsByStep[name] = [...(result.calls ?? [])];
    deps.onStep?.(name, 'done');
    return result.data;
  };
  const ask = async (question: string): Promise<boolean> => {
    const t0 = performance.now();
    const answer = await deps.confirm(question);
    confirmSeconds += (performance.now() - t0) / 1000;
    return answer;
  };
  const gate = async (
    lines: readonly string[],
    flags: readonly (BriefFlag | OutputFlag)[],
    question: string,
    edit: string,
    resumeFrom: ResumeStep,
  ): Promise<void> => {
    for (const line of lines) {
      deps.log(line);
    }
    const red = blocking(flags);
    if (options.autopilot) {
      // Render directly (PRD v1.8 principle 3): red flags are reported with the result, never a stop.
      if (red.length > 0) {
        deps.log(`  ${String(red.length)} red flag(s) to review on the result page.`);
      }
      return;
    }
    if (options.yes) {
      if (red.length > 0) {
        throw new KitStop(
          [
            `Stopped: ${String(red.length)} red-flagged claim(s) need a human (PRD F-4). --yes never confirms them.`,
            ...flagLines(red),
            `Fix each claim in ${edit} (the guardrails check the file again on a resume), or add the fact with --fact, then re-run with --from ${resumeFrom}.`,
          ].join('\n'),
          3,
          red,
        );
      }
      return;
    }
    if (!(await ask(question))) {
      throw new KitStop(
        `Stopped. To change it, edit ${edit} and re-run with --from ${resumeFrom}.`,
        0,
      );
    }
  };

  /**
   * B9: red flags found again on a resumed step file. Autopilot fails the step, as a fresh run does on unbacked text
   * (D36; a flagged hook is never used, D35); --yes stops with exit 3; a terminal run asks, unless a gate shows them
   * next.
   */
  const resumeCheck = async (
    file: string,
    flags: readonly (BriefFlag | OutputFlag)[],
    gateFollows: boolean,
  ): Promise<void> => {
    const red = options.autopilot ? usedRed(flags) : blocking(flags);
    if (red.length === 0 || (gateFollows && !options.autopilot)) {
      return;
    }
    const lines = [
      `Stopped: ${file} has ${String(red.length)} red-flagged line(s) (PRD principle 4; the guardrails ran again on the saved file).`,
      ...flagLines(red),
      `Fix each line in ${file}, or add the fact with --fact, then re-run with --from ${options.from ?? ''}.`,
    ];
    if (options.autopilot) {
      throw new KitStop(lines.join('\n'), 1, red);
    }
    if (options.yes) {
      throw new KitStop(lines.join('\n'), 3, red);
    }
    for (const line of flagLines(red)) {
      deps.log(line);
    }
    if (!(await ask(`Continue with ${String(red.length)} red-flagged line(s) from ${file}?`))) {
      throw new KitStop(`Stopped. Fix ${file} and re-run with --from ${options.from ?? ''}.`, 0);
    }
  };

  const reusedSteps = STEP_ORDER.slice(0, fromIndex).filter(
    (name) => name !== 'intent' || options.intent !== undefined,
  );
  if (reusedSteps.length > 0) {
    deps.log(`  Reusing saved steps: ${reusedSteps.join(', ')}`);
  }

  // intent (UX3 router): locale and verbatim facts from the text; formats come from the options.
  let parsedIntent: Intent | undefined;
  if (options.intent !== undefined) {
    const level = inputLevel({
      assetIds: options.uploads.map((upload) => upload.id),
      ...(options.productUrl === undefined ? {} : { productUrl: options.productUrl }),
    });
    parsedIntent = await step<Intent>(
      'intent',
      async () => {
        const result = await intentStep(
          {
            text: updateText,
            hasPreviousKit: false,
            hasVisuals: level !== 'L0',
            ...(options.selection.locales[0] === undefined
              ? {}
              : { defaultLocale: options.selection.locales[0] }),
          },
          { client: deps.client },
        );
        await save('intent', result.data, { llmCalls: result.calls });
        return result;
      },
      (data) => validStep('intent', IntentSchema, data),
    );
    if (parsedIntent.kind !== 'create') {
      deps.log(
        `  The router read this text as "${parsedIntent.kind}"; the CLI makes a kit anyway.`,
      );
    }
  }
  const effective = resolveIntent(options, parsedIntent, updateText);
  const { selection, mode } = effective;
  const [primary] = selection.locales;
  if (primary === undefined) {
    throw new KitStop('at least one locale is required', 2);
  }
  if (parsedIntent !== undefined) {
    deps.log(
      `  Router: ${parsedIntent.kind}, ${primary}, ${String(effective.facts.length)} fact(s), ${String(parsedIntent.routerLatencyMs)} ms (confidence ${parsedIntent.confidence.toFixed(2)}).`,
    );
  } else if (fromIndex <= STEP_ORDER.indexOf('brief') && effective.facts.length > 0) {
    deps.log(
      `  Facts the kit may state: ${String(effective.facts.length)} (the notes' sentences with a number or comparison, and --fact).`,
    );
  }

  // ingest.upload (+ ingest.url when a product URL is given)
  const ingest = await step<IngestData>(
    'ingest.upload',
    async () => {
      let capture: UrlCapture | undefined;
      const captured: { id: string; path: string }[] = [];
      if (options.productUrl !== undefined) {
        if (deps.capture === undefined) {
          throw new KitStop(
            '--url needs CAPTURE_USER_AGENT in .env (an identifiable user agent with a contact URL)',
            2,
          );
        }
        capture = await deps.capture(options.productUrl, join(workDir, 'capture'));
        if (capture.status === 'blocked') {
          deps.log(
            `  Product URL blocked (${capture.reason}); continuing without captured pages (PRD F-2).`,
          );
        } else if (options.uploads.length === 0) {
          capture.pages.forEach((page, i) =>
            captured.push({ id: `page-${String(i + 1)}`, path: page.screenshots.desktop }),
          );
        }
      }
      let reference: ReferenceCapture | undefined;
      if (options.referenceUrl !== undefined) {
        if (deps.captureReference === undefined) {
          throw new KitStop(
            '--reference needs CAPTURE_USER_AGENT in .env (an identifiable user agent with a contact URL)',
            2,
          );
        }
        reference = await deps.captureReference(options.referenceUrl, join(workDir, 'reference'));
        if (reference.status === 'blocked') {
          deps.log(
            `  Reference URL blocked (${reference.reason}); continuing with the product's own style (PRD F-2).`,
          );
        }
      }
      const uploads = [...options.uploads.map(({ id, path }) => ({ id, path })), ...captured];
      const result = await ingestUploads(uploads, workDir, deps.tools);
      const candidate = capture?.status === 'ok' ? capture.brand : result.brand;
      const pageText =
        capture?.status === 'ok' ? capture.pages.map((page) => page.text).join('\n\n') : undefined;
      const data: IngestData = {
        assets: result.assets,
        frames: result.frames,
        brandKit: { id: `brand-${options.kitId}`, ...candidate },
        brandAnalysis: result.brandAnalysis,
        timelines: result.timelines,
        ...(capture === undefined ? {} : { capture }),
        ...(reference === undefined ? {} : { reference }),
        ...(pageText === undefined || pageText === '' ? {} : { pageText }),
      };
      await save('ingest.upload', data);
      return { data };
    },
    (data) => validStep('ingest.upload', IngestStepSchema, data),
  );

  let brandKit: BrandKit =
    options.brandColors === undefined
      ? ingest.brandKit
      : { ...ingest.brandKit, colors: [...options.brandColors], origin: 'manual' };
  if (options.logoFile !== undefined) {
    // An uploaded logo overrides the captured one (PRD v1.8 F-1). It lives under the asset root so the renderer
    // can serve it; the file name keeps its extension (png or svg).
    const logoPath = join(
      workDir,
      `logo-manual${options.logoFile.toLowerCase().endsWith('.svg') ? '.svg' : '.png'}`,
    );
    await copyFile(options.logoFile, logoPath);
    brandKit = { ...brandKit, logoUrl: pathToFileURL(logoPath).toString(), origin: 'manual' };
    deps.log(`  Logo from --logo (${basename(options.logoFile)}); it replaces any captured logo.`);
  } else if (brandKit.logoUrl !== undefined) {
    deps.log('  Logo captured from the product URL.');
  }
  if (brandKit.logoUrl?.startsWith('file:') === true) {
    // Q3 A3 (closes I2): cut a flat header background out of the logo, or keep it for a plate, and record its tone.
    const logo = await prepareLogo(
      fileURLToPath(brandKit.logoUrl),
      join(workDir, 'logo-prepared.png'),
    );
    brandKit = { ...brandKit, logoUrl: pathToFileURL(logo.path).toString(), logoStyle: logo.style };
    deps.log(
      `  Logo: ${logo.treatment === 'cut-out' ? 'flat background cut out' : logo.treatment === 'plate' ? 'kept on its background (drawn on a plate)' : 'transparent'}, reads ${logo.style.tone}.`,
    );
  }
  for (const line of brandColorLines(ingest, brandKit.colors, options.brandColors !== undefined)) {
    deps.log(line);
  }
  for (const asset of ingest.assets) {
    if (asset.kind === 'recording' && asset.width < SHARP_RECORDING_WIDTH) {
      deps.log(
        `  ${asset.id} is ${String(asset.width)} px wide (< ${String(SHARP_RECORDING_WIDTH)}): 1080p videos upscale it, so zoomed and full-bleed shots look softer. Record at ${String(SHARP_RECORDING_WIDTH)} px or wider for sharp output.`,
      );
    }
  }

  // analyze
  const understanding = await step<ProductUnderstanding>(
    'analyze',
    async () => {
      const result = await analyze(
        {
          updateText,
          frames: ingest.frames,
          locale: primary,
          ...(ingest.pageText === undefined ? {} : { pageText: ingest.pageText }),
        },
        { client: deps.client },
      );
      await save('analyze', result.data, { llmCalls: result.calls });
      return result;
    },
    (data) => validStep('analyze', ProductUnderstandingSchema, data),
  );

  // A reused storyboard replaces both with its own (B5, see below).
  let template = templateFor(options, understanding.keyMoments.length, selection);
  let templateVersion = TEMPLATE_VERSIONS[template];
  const textOnly = isTextOnlySelection(selection) || understanding.keyMoments.length === 0;
  if (textOnly && !isTextOnlySelection(selection)) {
    deps.log('  No product footage was found, so only the text formats are written (L0, PRD §5).');
  }
  // The 20 s preview runs for a UI's freshly written text, never for text-only kits (D37). On its path the brief
  // and scene text keep a line still unbacked after the strict-facts retries, flagged, for the preview to pause on;
  // autopilot and the CLI fail the step instead (D36).
  const previewing =
    deps.preview !== undefined && !textOnly && fromIndex <= STEP_ORDER.indexOf('brief');
  const strict = options.autopilot
    ? { strictFacts: true, ...(previewing ? { flagAfterRetries: true } : {}) }
    : {};

  // brief
  const hookPlatforms = selection.copyPlatforms.filter(
    (platform): platform is HookPlatform => HookPlatformSchema.safeParse(platform).success,
  );
  const ctaUrl = options.ctaUrl ?? options.productUrl;
  const referenceText = ingest.reference?.status === 'ok' ? ingest.reference.text : undefined;
  const briefInput: BriefInput = {
    understanding,
    updateText,
    hookPlatforms,
    locale: primary,
    userProvidedFacts: effective.facts,
    mode,
    ...(effective.toneHints.length === 0 ? {} : { toneHints: effective.toneHints }),
    ...(options.angle === undefined ? {} : { angle: options.angle }),
    ...strict,
    // B12: a changelog storyboard ends on the proof moment, so the brief's answer must pick one it can end on.
    ...(template === 'changelog' && !textOnly ? { changelogProof: true } : {}),
    ...(options.competitorUrls.length === 0 ? {} : { competitorUrls: options.competitorUrls }),
    ...(ctaUrl === undefined ? {} : { ctaUrl }),
    ...(referenceText === undefined ? {} : { referenceText }),
  };
  // A reference site lends its font class, theme, radius and density; the palette stays the brand's own unless the
  // kit has no brand (PRD F-15 "只借風格，不借品牌").
  const style: StyleParams | undefined =
    ingest.reference?.status === 'ok'
      ? { ...ingest.reference.style, palette: [...brandKit.colors] }
      : productUiStyle(brandKit, ingest.brandAnalysis);
  /**
   * The storyboard's input on a brief: the scene text is written from it, and the storyboard built. Only the brief
   * phase's call keeps unbacked text for the preview (D36); a rewrite in the storyboard step fails as autopilot does.
   */
  const storyboardInput = (current: Brief, briefPhase = false): StoryboardInput => ({
    kitId: options.kitId,
    brandKitId: brandKit.id,
    brief: current,
    understanding,
    updateText,
    templateId: template,
    templateVersion,
    locales: selection.locales,
    ...(template === 'changelog' ? changelogInput(ingest, createdAt) : {}),
    assets: Object.fromEntries(
      ingest.assets.map((asset) => [
        asset.id,
        {
          kind: asset.kind,
          durationMs: asset.durationMs,
          width: asset.width,
          height: asset.height,
        },
      ]),
    ),
    mode,
    ...(ingest.timelines === undefined ? {} : { timelines: ingest.timelines }),
    music: options.musicMood === 'none' ? [] : musicTracks(options.musicMood),
    ...(style === undefined ? {} : { style }),
    ...(masks === undefined ? {} : { masks }),
    ...(referenceText === undefined ? {} : { referenceText }),
    ...(options.competitorUrls.length === 0 ? {} : { competitorUrls: options.competitorUrls }),
    ...(options.autopilot ? { strictFacts: true } : {}),
    ...(options.autopilot && briefPhase && previewing ? { flagAfterRetries: true } : {}),
  });
  /** The copy step's input; the GIF's name only changes what is embedded after the call, never the question. */
  const copyInput = (current: Brief, gifPath?: string): CopyInput => ({
    kitId: options.kitId,
    brief: current,
    updateText,
    platforms: selection.copyPlatforms,
    changelog: selection.changelog,
    newsletter: selection.newsletter,
    locales: selection.locales,
    mode,
    ...(effective.toneHints.length === 0 ? {} : { toneHints: effective.toneHints }),
    ...(options.angle === undefined ? {} : { angle: options.angle }),
    ...(ctaUrl === undefined ? {} : { ctaUrl }),
    ...(referenceText === undefined ? {} : { referenceText }),
    ...(gifPath === undefined ? {} : { gifPath }),
    ...(options.competitorUrls.length === 0 ? {} : { competitorUrls: options.competitorUrls }),
  });
  /**
   * Handoff mode (T42): the posts need only the brief, so their questions (and their shortens) are written in the same
   * round as the scene text's, not after the render. Only where nothing can change the brief in between (no UI hooks).
   */
  const askCopyEarly =
    deps.brain === 'agent' &&
    hasTextOutputs(selection) &&
    deps.preview === undefined &&
    deps.reviewBrief === undefined;
  const withCopyAsked = <T>(current: Brief, main: () => Promise<T>): Promise<T> =>
    askCopyEarly
      ? askAlongside(main, () => copyStep(copyInput(current), { client: deps.client }))
      : main();
  // B9: a resumed kit's text is checked again, never trusted: the brief with its guardrails (the saved facts include
  // the numbers a user typed in, D36) and the scene lines with theirs, own-site tagline rule included.
  const ownSite = changelogInput(ingest, createdAt).ownSiteText;
  const sceneGuardInput = (current: Brief): SceneGuardInput => ({
    brief: current,
    ...(options.competitorUrls.length === 0 ? {} : { competitorUrls: options.competitorUrls }),
    ...(referenceText === undefined ? {} : { referenceText }),
    ...(ownSite === undefined ? {} : { ownSiteText: ownSite }),
  });
  const recheckText = (saved: BriefStep): BriefStep => {
    const guarded = guardBrief(
      { ...briefOf(saved), flags: [] },
      {
        ...briefInput,
        userProvidedFacts: [...new Set([...effective.facts, ...saved.userProvidedFacts])],
      },
    );
    const text =
      saved.sceneText === undefined
        ? undefined
        : guardSceneText(saved.sceneText, sceneGuardInput(guarded));
    return { ...saved, ...guarded, ...(text === undefined ? {} : { sceneText: text }) };
  };
  // The brief phase writes the brief and, for a kit with footage, the scene text (T16): the 20 s preview shows both.
  let kitText = await step<BriefStep>(
    'brief',
    async () => {
      const result = await briefStep(briefInput, { client: deps.client });
      const calls = [...result.calls];
      let text: SceneText | undefined;
      if (!textOnly) {
        const written = await withCopyAsked(result.data, () =>
          sceneTextStep(storyboardInput(result.data, true), { client: deps.client }),
        );
        text = written.data;
        calls.push(...written.calls);
      }
      const data = withBriefVersion(undefined, {
        version: 1,
        source: 'generated',
        createdAt,
        brief: result.data,
        ...(text === undefined ? {} : { sceneText: text }),
        editDistance: 0,
        ...(result.angle === undefined ? {} : { angle: result.angle }),
      });
      await save('brief', data, { llmCalls: calls });
      return { data, calls };
    },
    (data) => {
      let saved: BriefStep;
      try {
        saved = parseBriefStep(data, createdAt);
      } catch (error) {
        const issues =
          error instanceof z.ZodError
            ? error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')
            : String(error);
        throw new KitStop(`steps/brief.json is not a valid brief: ${issues}`, 2);
      }
      return recheckText(saved);
    },
  );
  let brief = briefOf(kitText);
  const briefResumed = fromIndex > STEP_ORDER.indexOf('brief');
  if (briefResumed && options.from !== 'storyboard') {
    // The posts use the claim and CTA (the storyboard, when reused, is checked on its own below).
    await resumeCheck(join('steps', 'brief.json'), brief.flags, false);
  }
  /** Saves a new version of the kit's text (P1), keeping the brief step's calls (B3). */
  const saveText = async (next: {
    readonly brief: Brief;
    readonly sceneText?: SceneText;
    readonly source: BriefVersionSource;
  }): Promise<void> => {
    const original = generatedVersion(kitText);
    kitText = withBriefVersion(kitText, {
      version: kitText.version + 1,
      source: next.source,
      createdAt: deps.now().toISOString(),
      brief: next.brief,
      ...(next.sceneText === undefined ? {} : { sceneText: next.sceneText }),
      editDistance:
        next.source === 'generated' || original === undefined
          ? 0
          : editDistance(
              original,
              {
                brief: next.brief,
                ...(next.sceneText === undefined ? {} : { sceneText: next.sceneText }),
              },
              primary,
            ),
    });
    brief = briefOf(kitText);
    await save('brief', kitText, { llmCalls: callsByStep.brief ?? [] });
  };

  // previewing (T16, ARCHITECTURE §5): a UI's 20 s countdown on a freshly written text; edits land in brief.json.
  if (previewing) {
    deps.log('▶ previewing');
    deps.onStep?.('previewing', 'start');
    const t0 = performance.now();
    const { calls } = await deps.preview(kitText);
    const seconds = (performance.now() - t0) / 1000;
    // The countdown waits on a person: like a confirmation, it is not pipeline time.
    confirmSeconds += seconds;
    timings.previewing = { seconds, reused: false };
    callsByStep.brief = [...(callsByStep.brief ?? []), ...calls];
    kitText = parseBriefStep((await load('brief')).data, createdAt);
    brief = briefOf(kitText);
    deps.onStep?.('previewing', 'done');
  }

  const briefPath = join('steps', 'brief.json');
  if (options.autopilot && fromIndex <= STEP_ORDER.indexOf('storyboard')) {
    // No stop. A UI may still hand in an edited brief once (result-page "Apply"); it is re-checked, not bounced.
    if (deps.reviewBrief !== undefined) {
      const edited = await deps.reviewBrief(brief);
      if (edited === undefined) {
        throw new KitStop('Stopped at the brief.', 0);
      }
      await saveText({
        brief: guardBrief({ ...edited, flags: [] }, briefInput),
        ...(kitText.sceneText === undefined ? {} : { sceneText: kitText.sceneText }),
        source: 'results',
      });
    }
    if (briefResumed) {
      // After a UI's edit (above), the text the storyboard will be built from.
      await resumeCheck(briefPath, [...brief.flags, ...(kitText.sceneText?.flags ?? [])], false);
    }
    await gate(briefLines(brief), brief.flags, '', briefPath, textOnly ? 'copy' : 'storyboard');
  } else if (deps.reviewBrief !== undefined && fromIndex <= STEP_ORDER.indexOf('storyboard')) {
    // UI review: edits are re-checked by the guardrails (PRD F-4); red flags send the brief back.
    const t0 = performance.now();
    for (;;) {
      const edited = await deps.reviewBrief(brief);
      if (edited === undefined) {
        throw new KitStop('Stopped at the brief.', 0);
      }
      await saveText({
        brief: guardBrief({ ...edited, flags: [] }, briefInput),
        ...(kitText.sceneText === undefined ? {} : { sceneText: kitText.sceneText }),
        source: 'preview',
      });
      if (blocking(brief.flags).length === 0) {
        break;
      }
      deps.log(`  ${String(blocking(brief.flags).length)} red flag(s) remain; review again.`);
    }
    confirmSeconds += (performance.now() - t0) / 1000;
  } else if (fromIndex <= STEP_ORDER.indexOf('storyboard')) {
    await gate(
      briefLines(brief),
      brief.flags,
      textOnly
        ? 'Confirm the brief and write the copy?'
        : 'Confirm the brief and build the storyboard?',
      briefPath,
      textOnly ? 'copy' : 'storyboard',
    );
  }

  const rendered: RenderedFile[] = [];
  const flags: OutputFlag[] = [];
  const stills: PreviewStill[] = [];
  let gifName: string | undefined;
  /** Starts the render step; set when the kit renders (T16: copy runs alongside it). */
  let runRender: (() => Promise<null>) | undefined;
  let storyboardOut: Storyboard | undefined;
  let videoFrames: number | undefined;
  let sceneTimes: Partial<Record<Ratio, readonly SceneTime[]>> | undefined;
  const kitAssets = (): Record<string, KitAsset> =>
    Object.fromEntries(
      ingest.assets.map((asset) => [
        asset.id,
        {
          path: asset.path,
          kind: asset.kind,
          width: asset.width,
          height: asset.height,
          durationMs: asset.durationMs,
        },
      ]),
    );
  if (!textOnly) {
    // storyboard (code only, T16): built from the latest text version. Text written for another template, mode or
    // locales (CLI --template / --creative, a kit saved before T16) is written again first, with one storyboard call.
    let board = await step<StoryboardData>(
      'storyboard',
      async () => {
        const calls: LlmCall[] = [];
        let text = kitText.sceneText;
        const fits =
          text?.templateId === template &&
          text.variant === mode &&
          text.locales.join() === selection.locales.join();
        if (text === undefined || !fits) {
          const written = await withCopyAsked(brief, () =>
            sceneTextStep(storyboardInput(brief), { client: deps.client }),
          );
          text = written.data;
          calls.push(...written.calls);
          await saveText({ brief, sceneText: text, source: 'generated' });
        }
        let data = storyboardFromText(text, storyboardInput(brief));
        if (options.keepAudio === true) {
          // A rebuild in code (results-page Apply, a mask edit) keeps the saved track and sound effects: the scene
          // lengths are frozen, so the track still fits (S7-W2; a Calmer edit is not undone).
          const saved = await load('storyboard').then(
            (envelope) =>
              StoryboardSchema.safeParse((envelope.data as { storyboard?: unknown }).storyboard),
            () => undefined,
          );
          if (saved?.success === true) {
            const kept: Storyboard = { ...data.storyboard };
            delete (kept as { audio?: unknown }).audio;
            data = {
              ...data,
              storyboard:
                saved.data.audio === undefined ? kept : { ...kept, audio: saved.data.audio },
            };
          }
        }
        await save('storyboard', data, { llmCalls: calls, templateVersion });
        return { data, calls };
      },
      (data) => {
        const saved = validStep('storyboard', StoryboardStepFlagsSchema, data);
        const parsed = StoryboardSchema.safeParse((data as { storyboard?: unknown }).storyboard);
        if (!parsed.success) {
          throw new KitStop(
            `steps/storyboard.json is not a valid storyboard: ${parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`,
            2,
          );
        }
        // A storyboard saved by an older build of the same template major version has the same format: it
        // renders with this build (Q3: 2.0.0 → 2.1.0 changed pixels only).
        const major = (version: string): string => version.split('.')[0] ?? version;
        const current = TEMPLATE_VERSIONS[templateName(parsed.data.templateId)];
        const storyboard =
          parsed.data.templateVersion !== current &&
          major(parsed.data.templateVersion) === major(current)
            ? { ...parsed.data, templateVersion: current }
            : parsed.data;
        // B9: the saved lines are checked again; only their `length` flags are carried over.
        return guardStoryboardText(storyboard, saved.flags ?? [], sceneGuardInput(brief));
      },
    );
    if (fromIndex > STEP_ORDER.indexOf('storyboard')) {
      await resumeCheck(join('steps', 'storyboard.json'), board.flags, options.from === 'render');
    }
    // The storyboard's own template from here on (B5): `templateFor` on a narrower re-render selection (a 9:16-only
    // `--from render`) names another one, while the videos render the saved storyboard's.
    template = templateName(board.storyboard.templateId);
    templateVersion = board.storyboard.templateVersion;
    if (options.musicChange !== undefined && fromIndex > STEP_ORDER.indexOf('storyboard')) {
      // A music edit on a saved storyboard (UX3.1 "Calmer music"): one step from the current track, never the same.
      const plan = planMusicChange(board.storyboard, options.musicChange, options.kitId);
      if (plan.unchanged === undefined) {
        board = {
          ...board,
          storyboard: {
            ...board.storyboard,
            audio: {
              sfx: board.storyboard.audio?.sfx ?? true,
              ...(plan.after === undefined ? {} : { musicTrackId: plan.after.id }),
            },
          },
        };
        await save('storyboard', board, {
          llmCalls: callsByStep.storyboard ?? [],
          templateVersion,
        });
      }
      deps.log(musicChangeLine(plan));
    }
    if (options.transitions !== undefined) {
      // The transition level (Q2): saved on the storyboard; default leaves the field out.
      const next = withTransitions(board.storyboard, options.transitions);
      if (next !== board.storyboard) {
        board = { ...board, storyboard: next };
        // Keep the storyboard's call: the eval report and resumed cost.json read it from this file (BACKLOG B3).
        await save('storyboard', board, {
          llmCalls: callsByStep.storyboard ?? [],
          templateVersion,
        });
        deps.log(`  Transitions: ${options.transitions}.`);
      }
    }
    flags.push(...board.flags);
    storyboardOut = board.storyboard;
    const videoPlan = planMotion(board.storyboard, {
      track: resolveMusicTrack(board.storyboard.audio?.musicTrackId),
      ...(brief.proofMoment === undefined ? {} : { proof: brief.proofMoment }),
    });
    videoFrames = videoPlan.storyboard.scenes.reduce((sum, scene) => sum + scene.durationFrames, 0);
    sceneTimes = videoSceneTimes(videoPlan.storyboard, selection.videoRatios);
    if (fromIndex <= STEP_ORDER.indexOf('render')) {
      // The 4 key stills before render (PRD F-5 v1.7): for review UIs always; for the terminal unless --yes;
      // never on autopilot (the result page shows the real outputs instead).
      if (!options.autopilot && (deps.reviewStoryboard !== undefined || !options.yes)) {
        deps.log('▶ preview');
        deps.onStep?.('preview', 'start');
        const t0 = performance.now();
        const preview = await renderKitPreview(
          {
            storyboard: board.storyboard,
            brandKit,
            selection,
            plan: options.plan,
            assets: kitAssets(),
            assetRoot: workDir,
            ...(brief.proofMoment === undefined ? {} : { proof: brief.proofMoment }),
            outDir: join(options.outDir, 'preview'),
          },
          deps.render,
        );
        stills.push(...preview.stills);
        timings.preview = { seconds: (performance.now() - t0) / 1000, reused: false };
        deps.onStep?.('preview', 'done');
        for (const still of preview.stills) {
          deps.log(`  Still ${still.sceneId} (frame ${String(still.frame)}): ${still.path}`);
        }
      }
      if (options.autopilot) {
        for (const line of storyboardLines(board.storyboard, selection.locales)) {
          deps.log(line);
        }
      } else if (deps.reviewStoryboard !== undefined) {
        const t0 = performance.now();
        const ok = await deps.reviewStoryboard(board.storyboard, stills);
        confirmSeconds += (performance.now() - t0) / 1000;
        if (!ok) {
          throw new KitStop('Stopped at the storyboard.', 0);
        }
      } else {
        await gate(
          storyboardLines(board.storyboard, selection.locales),
          board.flags,
          'Confirm the storyboard and render?',
          join('steps', 'storyboard.json'),
          'render',
        );
      }
    }

    // render + media.derive. The render input is planned first (T16): its GIF name is known before it renders, so
    // copy runs alongside the render (below) and embeds it.
    const track = resolveMusicTrack(board.storyboard.audio?.musicTrackId);
    // Videos render the transition plan (varied re-times the cuts), so the music aligns to its timing.
    const times = musicTimes(videoPlan.storyboard);
    const placement =
      track === undefined ? undefined : musicPlacement(track, times.claimStartMs, times.videoMs);
    const click = board.storyboard.audio?.sfx === true ? sfxFor('click') : undefined;
    // Changelog chapter cards get a soft whoosh (Q3).
    const whoosh =
      board.storyboard.audio?.sfx === true && template === 'changelog'
        ? sfxFor('whoosh')
        : undefined;
    const proof = brief.proofMoment;
    // The GIF opens on a settled frame between 1 s before the proof moment and the moment itself.
    const proofTimeline = proof === undefined ? undefined : ingest.timelines?.[proof.assetId];
    const gifStart =
      proof === undefined || proofTimeline === undefined
        ? undefined
        : settledFrameAt(proofTimeline, Math.max(0, proof.atMs - 1000), proof.atMs);
    const renderInput: RenderKitInput = {
      storyboard: board.storyboard,
      ...(videoPlan.storyboard === board.storyboard
        ? {}
        : { videoStoryboard: videoPlan.storyboard }),
      brandKit,
      selection,
      plan: options.plan,
      assets: kitAssets(),
      assetRoot: workDir,
      ...(proof === undefined
        ? {}
        : {
            proof: {
              assetId: proof.assetId,
              atMs: proof.atMs,
              box: proof.box,
              ...(gifStart?.settled === true ? { startMs: gifStart.atMs } : {}),
            },
          }),
      ...(track === undefined && click === undefined
        ? {}
        : {
            audio: {
              ...(track === undefined || placement === undefined
                ? {}
                : { music: { path: track.src, offsetMs: placement.offsetMs } }),
              ...(click === undefined ? {} : { click: click.src }),
              ...(whoosh === undefined ? {} : { whoosh: whoosh.src }),
            },
          }),
      outDir: options.outDir,
      workDir: join(workDir, 'render'),
    };
    const level = transitionsOf(board.storyboard);
    runRender = () =>
      step<null>(
        'render',
        async () => {
          if (level === 'varied') {
            deps.log(
              `  Transitions: varied${videoPlan.beat === undefined ? ', no beat grid (no track tempo)' : `, cuts on the ${String(videoPlan.beat.bpm)} BPM beat (anchored at the ${videoPlan.beat.anchor === 'claim' ? 'claim' : 'video start'})`}; the cover scene keeps its shot.`,
            );
          } else if (level === 'fewer') {
            deps.log('  Transitions: fewer (cuts and short crossfades, gentle camera moves).');
          }
          for (const line of renderAudioLines(track, placement, times, click?.id)) {
            deps.log(line);
          }
          if (gifStart !== undefined) {
            deps.log(
              `  GIF starts at ${(gifStart.atMs / 1000).toFixed(1)} s (${gifStart.settled ? 'settled frame' : 'no settled frame nearby, 1 s before the proof moment'}).`,
            );
          }
          const result = await renderKit(renderInput, deps.render);
          rendered.push(...result.files);
          const derived = result.files.filter(
            (file) => file.kind === 'gif' || file.kind === 'silent_mp4',
          );
          const videos = result.files.filter((file) => !derived.includes(file));
          const sum = (files: readonly RenderedFile[]): number =>
            Math.round(files.reduce((total, file) => total + file.seconds, 0) * 100) / 100;
          await save('render', videos, {
            renderSeconds: sum(videos),
            render: result.run,
            templateVersion,
          });
          await save('media.derive', derived, { renderSeconds: sum(derived) });
          return { data: null };
        },
        () => null,
      );
    if (fromIndex > STEP_ORDER.indexOf('render')) {
      await runRender();
      runRender = undefined;
      const [videos, derived] = await Promise.all([load('render'), load('media.derive')]);
      rendered.push(
        ...validStep('render', z.array(RenderedFileSchema), videos.data),
        ...validStep('media.derive', z.array(RenderedFileSchema), derived.data),
      );
      const gif = rendered.find((file) => file.kind === 'gif');
      gifName = gif === undefined ? undefined : basename(gif.path);
    } else {
      gifName = gifFileName(renderInput);
    }
  }

  // copy, alongside the render (T16, ARCHITECTURE §5 提早顯示): it needs only the brief and the GIF's name. Copy
  // starts first, so a UI's current step is the render, the long one. The text files are written once both are done.
  // A copy-only re-run (a hook switch, an added format) embeds the kit's current GIF (S7-W2).
  gifName ??= options.gifFile;
  const gifRendered =
    !textOnly && fromIndex <= STEP_ORDER.indexOf('render') && gifName !== undefined;
  // A re-run of a finished kit keeps the posts it does not write: steps/copy.json holds the kit's text outputs.
  const resumed = fromIndex > STEP_ORDER.indexOf('brief');
  const savedCopy = async (): Promise<{ data: CopyData; calls: LlmCall[] } | undefined> => {
    if (!resumed) {
      return undefined;
    }
    try {
      await readFile(join(stepsDir, 'copy.json'));
    } catch {
      return undefined;
    }
    const saved = await load('copy');
    return { data: validStep('copy', CopyStepSchema, saved.data), calls: saved.calls };
  };
  let textBytes = 0;
  const textFiles: string[] = [];
  let copyCalls: readonly LlmCall[] = [];
  let fresh: readonly TextOutput[] = [];
  const copying = hasTextOutputs(selection)
    ? step<CopyData>(
        'copy',
        async () => {
          const result = await copyStep(copyInput(brief, gifName), { client: deps.client });
          fresh = result.data.outputs;
          copyCalls = result.calls;
          const before = await savedCopy();
          const data =
            before === undefined ? result.data : mergeCopy(before.data, result.data, selection);
          await save('copy', data, { llmCalls: result.calls });
          return { data, calls: result.calls };
        },
        (data) => validStep('copy', CopyStepSchema, data),
      )
    : Promise.resolve(undefined);
  const rendering = runRender?.() ?? Promise.resolve(null);
  const [renderDone, copyDone] = await Promise.allSettled([rendering, copying]);
  if (renderDone.status === 'rejected') {
    throw renderDone.reason;
  }
  if (copyDone.status === 'rejected') {
    throw copyDone.reason;
  }
  let kitCopy = copyDone.value;
  if (kitCopy === undefined && resumed) {
    // Copy did not run: the kit's text outputs as saved, for the posts' skipped list and the GIF embed below.
    const before = await savedCopy();
    kitCopy = before?.data;
    copyCalls = before?.calls ?? [];
  }
  // A GIF rendered after the changelog entry or newsletter blurb was written (added later, or renamed by a text or
  // mask edit) is embedded by code, with no LLM call (S7-W2 R3).
  const toWrite = [...fresh];
  if (kitCopy !== undefined && gifRendered && gifName !== undefined) {
    const gif = gifName;
    const outputs = kitCopy.outputs.map((output) =>
      output.kind === 'social' || embeddedGif(output) === gif
        ? output
        : embedGif(output, gif, brief.claim),
    );
    const changed = outputs.filter((output, index) => output !== kitCopy?.outputs[index]);
    if (changed.length > 0) {
      kitCopy = { ...kitCopy, outputs };
      await save('copy', kitCopy, { llmCalls: copyCalls });
      for (const output of changed) {
        const at = toWrite.findIndex(
          (candidate) => textOutputKey(candidate) === textOutputKey(output),
        );
        if (at >= 0) {
          toWrite[at] = output;
        } else {
          toWrite.push(output);
        }
      }
      deps.log(`  GIF ${gif} embedded in ${String(changed.length)} text output(s), no LLM call.`);
    }
  }
  if (copyDone.value !== undefined && kitCopy !== undefined) {
    flags.push(...kitCopy.flags);
  }
  const skipped: readonly SkippedPost[] = kitCopy?.skipped ?? [];
  const textDeliverables: KitFile[] = [];
  for (const output of toWrite) {
    const files: [string, string, KitFile['kind']][] =
      output.kind === 'social'
        ? [[textFileName(output), `${output.text}\n`, 'social']]
        : output.kind === 'changelog'
          ? [[textFileName(output), `${output.markdown}\n`, 'changelog']]
          : [
              [textFileName(output), `${output.markdown}\n`, 'newsletter'],
              [textFileName(output, 'html'), `${output.html}\n`, 'newsletter_html'],
            ];
    for (const [name, content, kind] of files) {
      await writeFile(join(options.outDir, name), content);
      textBytes += Buffer.byteLength(content);
      textFiles.push(name);
      textDeliverables.push({
        path: join(options.outDir, name),
        kind,
        locale: output.locale,
        ...(output.kind === 'social' ? { platform: output.platform } : {}),
      });
    }
  }

  // Key stills (T42 `--stills`): cut from each rendered video where every scene's lines are fully shown, plus one
  // contact sheet, so an agent can look at the kit without a terminal or a player. Render-time files, no LLM call.
  const keyStills: KeyStill[] = [];
  let sheet: string | undefined;
  if (options.stills === true) {
    const videos = rendered.filter((file) => file.kind === 'video');
    if (videos.length === 0) {
      deps.log('  --stills: this run has no video, so no key stills.');
    } else {
      deps.log('▶ stills');
      const t0 = performance.now();
      const stillsDir = join(options.outDir, 'stills');
      await rm(stillsDir, { recursive: true, force: true });
      await mkdir(stillsDir, { recursive: true });
      for (const video of videos) {
        const { ratio, locale } = video.spec;
        const times = ratio === undefined ? undefined : sceneTimes?.[ratio];
        if (ratio === undefined || times === undefined) {
          continue;
        }
        for (const [index, scene] of times.entries()) {
          // Late in the scene: `shownFrame` can come before a slow text reveal (read-along) or a crossfade ends (the
          // T42 live check); the scene's last frames, before the next transition, show it settled.
          const frame = Math.max(
            scene.shownFrame,
            scene.from + scene.durationInFrames - STILL_TAIL_FRAMES,
          );
          const path = join(
            stillsDir,
            `${ratio.replace(':', 'x')}-${locale}-${String(index + 1).padStart(2, '0')}-${scene.sceneId}.png`,
          );
          await deps.render.extractStill(
            join(options.outDir, basename(video.path)),
            msFor(frame),
            path,
          );
          keyStills.push({ path, ratio, locale, sceneId: scene.sceneId, frame });
        }
      }
      if (keyStills.length > 0) {
        const tallest = Math.max(
          ...keyStills.map((still) => {
            const [w = 16, h = 9] = still.ratio.split(':').map(Number);
            return h / w;
          }),
        );
        sheet = await contactSheet(
          keyStills.map((still) => still.path),
          join(stillsDir, 'contact-sheet.png'),
          { cellAspect: tallest, cellWidth: tallest > 1 ? 270 : 480 },
          deps.tools,
        );
        deps.log(`  ${String(keyStills.length)} key stills and a contact sheet: ${sheet}`);
      }
      timings.stills = { seconds: (performance.now() - t0) / 1000, reused: false };
    }
  }

  const cost = buildCost({
    kitId: options.kitId,
    createdAt,
    mockLlm: deps.mockLlm,
    brain: deps.brain ?? 'openrouter',
    template: `${template}@${templateVersion}`,
    plan: options.plan,
    selection,
    wallSeconds: (performance.now() - started) / 1000,
    confirmSeconds,
    steps: inStepOrder(timings),
    callsByStep: inStepOrder(callsByStep),
    rendered,
    textBytes,
  });
  await writeFile(join(options.outDir, 'cost.json'), `${JSON.stringify(cost, null, 2)}\n`);
  return {
    outDir: options.outDir,
    files: [...rendered.map((file) => basename(file.path)), ...textFiles],
    deliverables: [
      ...rendered.map((file): KitFile => ({
        path: join(options.outDir, basename(file.path)),
        kind: file.kind,
        locale: file.spec.locale,
        ...(file.spec.ratio === undefined ? {} : { ratio: file.spec.ratio }),
      })),
      ...textDeliverables,
    ],
    keyStills,
    ...(sheet === undefined ? {} : { contactSheet: sheet }),
    flags,
    cost,
    stills,
    brief,
    ...(kitText.sceneText === undefined ? {} : { sceneText: kitText.sceneText }),
    briefVersion: kitText.version,
    editDistance: kitText.editDistance,
    skipped,
    understanding,
    ...(storyboardOut === undefined ? {} : { storyboard: storyboardOut }),
    ...(parsedIntent === undefined ? {} : { intent: parsedIntent }),
    brandKit,
    selection,
    template,
    mode,
    transitions: storyboardOut === undefined ? 'default' : transitionsOf(storyboardOut),
    ...(videoFrames === undefined ? {} : { videoFrames }),
    ...(sceneTimes === undefined ? {} : { sceneTimes }),
  };
}
