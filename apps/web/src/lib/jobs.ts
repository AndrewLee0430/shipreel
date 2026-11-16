import type { RejectedEdit } from '@shipreel/ai';
import type { SceneTime } from '@shipreel/compositions';
import type { Identity, Repo } from '@shipreel/db';
import type {
  KitCost,
  KitDeps,
  KitEdits,
  KitOptions,
  KitReport,
  MusicChangePlan,
  RerenderPhase,
} from '@shipreel/cli';
import type {
  AssetMasks,
  Brief,
  BriefFlag,
  BriefStep,
  BriefVersion,
  CopyPlatform,
  HookPlatform,
  ImageCardRatio,
  Intent,
  LlmCall,
  Locale,
  MusicMood,
  OutputFlag,
  OutputSelection,
  Ratio,
  SceneText,
  SkippedPost,
  StepName,
  Storyboard,
  StyleMode,
  TextEdits,
  TrackEnergy,
  TransitionLevel,
} from '@shipreel/schema';
import { briefOf, parseBriefStep, previewBlockers } from '@shipreel/schema';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';

import { appRepo } from './db';
import { realDeps } from './deps';
import { LOCAL_IDENTITY } from './local';
import { pipeline } from './pipeline';

// In-process kit jobs for the thread page (ARCHITECTURE §4 ADR 20: the web wraps the same `runKit` the CLI runs).
// A job runs in the background of the Node process, never inside a request. A kit is created by a "create" turn
// (autopilot: no stops) and changed by "edit" turns that re-run only what the edit needs and reuse the kit folder
// (UX3 Step 4, UX3.1): a music change steps the track one calmer or livelier and a transition change re-plans the cuts;
// both re-render the videos only (stills keep their files); a new ratio renders that ratio only; a carousel renders from the saved storyboard; a post runs
// copy only. Every edit keeps its own record and files, so each thread turn shows what that turn made. Jobs live in
// memory for the server's lifetime.
// T16 (UX4 working page, ARCHITECTURE §5 `previewing`): a kit started with `preview` stops after the brief phase on a
// 20 s countdown: `editPreview` pauses it and saves the edit as a new brief version, `renderNow` (or the countdown
// running out) goes on to the storyboard and render; an open rule 1 or 2 flag in a field the preview shows keeps it
// paused and Render now refused (D35). Results-page text edits and hook switches are `applyEdits` with `text` / `hooks`.
// S7-W1 (UX4 working page, ARCHITECTURE §5 提早顯示): `early` carries the posts (once `copy` saved them) and the carousel
// pages (once rendered) while the videos still render.
// S7-W2 (UX4 results page, PRD §6 結果頁, R2): the create run is version 1 and every applied edit a new version with a
// label and its complete file set. Visual files are named by their hash, so older ones stay; text files are rewritten
// in place, so each version keeps its own copy under `texts/<content hash>/` and older posts stay downloadable.

export type JobState = 'running' | 'done' | 'failed';

export interface JobFile {
  /** Path relative to the kit folder. */
  readonly name: string;
}

/** The music of a kit (or of one edit): the track, its pool, and, for an edit that changed nothing, why. */
export interface JobMusic {
  readonly mood: MusicMood;
  readonly trackId?: string;
  readonly trackTitle?: string;
  readonly energy?: TrackEnergy;
  /** A music edit that kept the track: already the calmest (or liveliest) that fits, or already silent. */
  readonly unchanged?: MusicChangePlan['unchanged'];
}

/** A follow-up applied to a finished kit. */
export interface JobEditRecord {
  readonly id: string;
  readonly edit: KitEdits;
  readonly phases: readonly RerenderPhase[];
  readonly state: JobState;
  readonly error?: string;
  /** Steps `runKit` reused from the kit folder instead of running. */
  readonly reusedSteps: readonly string[];
  readonly seconds?: number;
  /** Files this edit wrote or reused, once it is done. */
  readonly files: readonly string[];
  /** For a music edit: the track it chose (known before the render starts). */
  readonly music?: JobMusic;
}

/** A post as soon as `copy` wrote it, before the run finishes (S7-W1). */
export interface EarlyPost {
  readonly platform: CopyPlatform;
  readonly locale: Locale;
  readonly text: string;
}

/** A format a results-page edit adds (PRD §6 補做格式, F-7). */
export type AddedFormat =
  | `video:${Ratio}`
  | 'carousel'
  | 'gif'
  | `card:${ImageCardRatio}`
  | `post:${CopyPlatform}`
  | 'changelog'
  | 'newsletter';

/** What made a version (its label, S7-W2 R2). */
export type VersionChange =
  | { readonly kind: 'created' }
  | { readonly kind: 'music'; readonly change: MusicMood; readonly trackTitle?: string }
  | { readonly kind: 'transitions'; readonly level: TransitionLevel }
  | { readonly kind: 'formats'; readonly added: readonly AddedFormat[] }
  | { readonly kind: 'masks'; readonly boxes: number }
  | { readonly kind: 'text' }
  | { readonly kind: 'hooks'; readonly hooks: Partial<Record<HookPlatform, number>> }
  /** A thread follow-up the results page does not make (template, mode, several at once). */
  | { readonly kind: 'edit' };

/** Per video ratio, where each scene sits in the rendered video and the frame its lines are fully shown (C5). */
export type SceneTimes = Partial<Record<Ratio, readonly SceneTime[]>>;

/** One version of the kit (S7-W2 R2): what made it and its complete file set. */
export interface KitVersion {
  /** `v1`, `v2`, … */
  readonly id: string;
  readonly number: number;
  readonly change: VersionChange;
  /** `running` while its edit re-renders: the files are the previous version's, replaced as each phase lands. */
  readonly state: JobState;
  readonly createdAt: string;
  /** Every file of this version, relative to the kit folder (text files under `texts/<hash>/`). */
  readonly files: readonly string[];
  /**
   * The scene times of this version's videos (S7-W5 C5), taken from the run that rendered them, so the ranges the
   * results page shows and the frame it seeks to match the files of this version. Absent for kits without videos and
   * for versions made before S7-W5.
   */
  readonly sceneTimes?: SceneTimes;
  readonly editId?: string;
  readonly error?: string;
}

/** Outputs shown before the videos finish (ARCHITECTURE §5 提早顯示): the posts and the carousel pages. */
export interface JobEarly {
  readonly posts: readonly EarlyPost[];
  /** Carousel page files, relative to the kit folder (downloadable at once). */
  readonly carousel: readonly string[];
}

/** What the page polls. Everything a client needs; nothing it must not have (no absolute paths). */
export interface JobSnapshot {
  readonly id: string;
  readonly state: JobState;
  /** The step in progress, or the last one finished. */
  readonly step?: StepName | 'preview' | 'previewing';
  /** The 20 s preview of a kit started with `preview` (T16): counting, paused, blocked, then closed. */
  readonly preview?: JobPreview;
  /** Posts and carousel pages of the latest run, as soon as each exists (S7-W1). */
  readonly early?: JobEarly;
  readonly log: readonly string[];
  readonly brief?: Brief;
  /** The scene text of the current brief version (results-page text editor, S7-W2); absent for text-only kits. */
  readonly sceneText?: SceneText;
  /** The current brief version (P1). */
  readonly briefVersion?: number;
  /** Posts not written: every hook of the platform was flagged (D35, `no_safe_hook`). */
  readonly skipped: readonly SkippedPost[];
  /** The kit's masks per asset (PRD F-5, S7-W2 R1). */
  readonly masks: AssetMasks;
  /** Every version, oldest first (S7-W2 R2). */
  readonly versions: readonly KitVersion[];
  readonly storyboard?: Storyboard;
  readonly intent?: Intent;
  readonly selection?: OutputSelection;
  readonly template?: string;
  readonly mode?: StyleMode;
  /** The kit's transition level (Q2); default unless an edit or the thread asked for another. */
  readonly transitions?: TransitionLevel;
  /** Length of the latest videos in seconds (varied transitions re-time them). */
  readonly videoSeconds?: number;
  /** The kit's current music. */
  readonly music?: JobMusic;
  readonly brand?: {
    readonly colors: readonly string[];
    readonly logo: 'captured' | 'uploaded' | 'none';
    readonly logoName?: string;
  };
  readonly inputs: {
    readonly productUrl?: string;
    readonly referenceUrl?: string;
    readonly uploads: readonly string[];
    readonly language?: string;
  };
  /** The latest file of each output. */
  readonly files: readonly JobFile[];
  /** What the create turn made: its files and music, as they were before any edit. */
  readonly created?: {
    readonly files: readonly JobFile[];
    readonly music?: JobMusic;
    readonly transitions?: TransitionLevel;
    /** The create run's own time (the latest `cost` may be an edit's). */
    readonly pipelineSeconds?: number;
  };
  readonly flags: readonly OutputFlag[];
  /** Cost of the latest run, and the USD spent across every run of this kit. */
  readonly cost?: KitCost;
  readonly spentUsd: number;
  /** Every edit, oldest first. */
  readonly edits: readonly JobEditRecord[];
  /** The last edit in progress or finished. */
  readonly edit?: JobEditRecord;
  readonly error?: string;
  readonly startedAt: string;
}

/** `counting` runs the 20 s; `paused` after an edit (Render now goes on); `blocked` while a red flag is open; `closed`. */
export type PreviewState = 'counting' | 'paused' | 'blocked' | 'closed';

/** The 20 s preview as the working page polls it (T16, PRD §6 製作中). */
export interface JobPreview {
  readonly state: PreviewState;
  readonly countdownMs: number;
  /** Time left while counting. */
  readonly remainingMs?: number;
  /** The current brief version (P1) and its edit distance from the generated text (P4). */
  readonly version: number;
  readonly editDistance: number;
  readonly brief: Brief;
  /** Each scene's text, frozen length and limits; absent for text-only kits. */
  readonly sceneText?: SceneText;
  /** Open rule 1 or 2 flags in the claim, the CTA or the scene text: Render now is refused while any is left. */
  readonly blockers: readonly (BriefFlag | OutputFlag)[];
  /** Fields the last edit left as they were (over the limit, emptied, a translation over its limit). */
  readonly rejected: readonly RejectedEdit[];
}

/** Settings of the 20 s preview; `timer` and `now` are seams for tests. */
export interface PreviewSettings {
  /** 20 s by default (ARCHITECTURE §5). */
  readonly countdownMs?: number;
  /** Runs `done` after `ms`; returns a cancel function. */
  readonly timer?: (ms: number, done: () => void) => () => void;
  readonly now?: () => number;
}

export const PREVIEW_COUNTDOWN_MS = 20_000;

interface PreviewRuntime {
  state: PreviewState;
  readonly countdownMs: number;
  deadline?: number;
  cancel?: () => void;
  text: BriefStep;
  rejected: readonly RejectedEdit[];
  /** LLM calls the preview's edits made (P3), handed back to `runKit` for cost.json. */
  readonly calls: LlmCall[];
  /** Edits run one at a time. */
  chain: Promise<void>;
  readonly resolve: () => void;
}

interface Job {
  readonly id: string;
  options: KitOptions;
  /** The page's deps; a kit loaded from the database gets them on its first edit (`depsOf`). */
  deps?: JobDeps;
  readonly startedAt: Date;
  /** Writes to the database, one at a time and in order (S7-W3). */
  saving: Promise<void>;
  state: JobState;
  step?: StepName | 'preview' | 'previewing';
  /** Set when the job was started with a preview. */
  readonly previewSettings?: PreviewSettings;
  preview?: PreviewRuntime;
  early: { posts: EarlyPost[]; carousel: string[] };
  readonly log: string[];
  report?: KitReport;
  /** Files currently shown: the latest of each output. */
  files: string[];
  /** Every file any run of this job produced (older turns keep showing theirs). */
  readonly produced: Set<string>;
  created?: {
    files: string[];
    music?: JobMusic;
    transitions?: TransitionLevel;
    pipelineSeconds?: number;
  };
  spentUsd: number;
  readonly edits: JobEditRecord[];
  readonly versions: KitVersion[];
  masks: AssetMasks;
  error?: string;
  /** The logo chip name when the kit was created with an uploaded logo. */
  logoName?: string;
}

/** The deps the page supplies; the job adds the log, clock and progress. */
export type JobDeps = Omit<
  KitDeps,
  'confirm' | 'log' | 'now' | 'onStep' | 'reviewBrief' | 'reviewStoryboard' | 'preview'
>;

/**
 * Where kits live (S7-W3): the kit tables of `packages/db` (kits, brief versions, output versions), scoped to the acting
 * workspace, and in memory only the live run of each kit (its progress, the 20 s preview, the log) plus a cache of the
 * kits read back. After a server restart a kit, its versions and its results page come back from the database.
 */
export interface JobStore {
  readonly jobs: Map<string, Job>;
  readonly repo: () => Promise<Repo>;
  /** The deps of a kit read back from the database, for its next edit. */
  readonly restoreDeps: (options: KitOptions) => Promise<JobDeps>;
}

const GLOBAL_KEY = '__shipreelJobsByWorkspace';
const globalJobs = globalThis as typeof globalThis & {
  [GLOBAL_KEY]?: Map<string, Map<string, Job>>;
};

/**
 * The dev server's store for one acting identity (S7-W5): the docker compose Postgres (`DATABASE_URL`) scoped to its
 * workspace, and that workspace's own live runs, so a kit of another workspace is found neither in the database nor
 * in memory. The repo carries the member too (who made a kit).
 */
export function storeFor(identity: Identity): JobStore {
  const all = (globalJobs[GLOBAL_KEY] ??= new Map<string, Map<string, Job>>());
  let jobs = all.get(identity.workspaceId);
  if (jobs === undefined) {
    jobs = new Map();
    all.set(identity.workspaceId, jobs);
  }
  return { jobs, repo: () => appRepo(identity), restoreDeps: realDeps };
}

/** The UX3 founder tool's store: the local dev workspace (unauthenticated, C3). */
export function defaultStore(): JobStore {
  return storeFor(LOCAL_IDENTITY);
}

/** Forgets a deleted workspace's live runs and cached kits. */
export function dropStore(workspaceId: string): void {
  globalJobs[GLOBAL_KEY]?.delete(workspaceId);
}

/** A kit whose run was cut off by a server restart (memory held its progress). */
export const INTERRUPTED = 'The server restarted while this was being made. Start it again.';

const rowOf = (job: Job) => ({
  id: job.id,
  state: job.state,
  outDir: job.options.outDir,
  input: job.options as unknown as Record<string, unknown>,
  selection: job.report?.selection ?? job.options.selection,
  report: (job.report ?? null) as Record<string, unknown> | null,
  files: job.files,
  produced: [...job.produced],
  masks: job.masks,
  created: (job.created ?? null) as Record<string, unknown> | null,
  edits: job.edits as unknown as Record<string, unknown>[],
  spentUsd: job.spentUsd,
  error: job.error ?? null,
  logoName: job.logoName ?? null,
  startedAt: job.startedAt,
});

/** Writes the kit's row after the writes before it; a failed write is logged, the run goes on. */
function persist(job: Job, store: JobStore, extra?: (repo: Repo) => Promise<void>): Promise<void> {
  job.saving = job.saving
    .then(async () => {
      const repo = await store.repo();
      await repo.saveKit(rowOf(job));
      await extra?.(repo);
    })
    .catch((error: unknown) => {
      job.log.push(
        `Could not save the kit: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  return job.saving;
}

/** A version as its database row. */
const versionRow = (version: KitVersion) => ({
  number: version.number,
  label: version.change,
  state: version.state,
  files: [...version.files],
  sceneTimes: (version.sceneTimes ?? null) as Record<string, unknown> | null,
  editId: version.editId ?? null,
  error: version.error ?? null,
  createdAt: new Date(version.createdAt),
});

/** The kit's row and one of its versions. */
function persistVersion(job: Job, store: JobStore, version: KitVersion): Promise<void> {
  return persist(job, store, (repo) => repo.saveOutputVersion(job.id, versionRow(version)));
}

/** The brief versions of the kit folder (steps/brief.json) not in the database yet. */
async function briefVersionsOf(job: Job): Promise<readonly BriefVersion[]> {
  try {
    const envelope = JSON.parse(
      await readFile(join(job.options.outDir, 'steps', 'brief.json'), 'utf8'),
    ) as { createdAt: string; data: unknown };
    return parseBriefStep(envelope.data, envelope.createdAt).versions;
  } catch {
    // No brief yet (the run failed before it).
    return [];
  }
}

/** The kit's row, with its brief versions mirrored from the kit folder. */
function persistBriefs(job: Job, store: JobStore): Promise<void> {
  return persist(job, store, async (repo) => {
    await repo.saveBriefVersions(job.id, await briefVersionsOf(job));
  });
}

/** A kit of this workspace: the live one, else read back from the database (a restart left only the rows). */
async function jobOf(id: string, store: JobStore): Promise<Job | undefined> {
  const live = store.jobs.get(id);
  if (live !== undefined) {
    return live;
  }
  const repo = await store.repo();
  const row = await repo.loadKit(id);
  if (row === undefined) {
    return undefined;
  }
  const [briefs, versions] = await Promise.all([
    repo.loadBriefVersions(id),
    repo.loadOutputVersions(id),
  ]);
  const saved = row.report as unknown as KitReport | null;
  const latest = briefs.at(-1);
  // The text of the kit is its latest brief version.
  const report: KitReport | undefined =
    saved === null
      ? undefined
      : latest === undefined
        ? saved
        : {
            ...saved,
            brief: latest.brief,
            ...(latest.sceneText === undefined ? {} : { sceneText: latest.sceneText }),
            briefVersion: latest.version,
            editDistance: latest.editDistance,
          };
  const interrupted = row.state === 'running';
  const job: Job = {
    id,
    options: row.input as unknown as KitOptions,
    startedAt: row.startedAt,
    saving: Promise.resolve(),
    state: interrupted ? 'failed' : row.state,
    early: { posts: [], carousel: [] },
    log: [],
    ...(report === undefined ? {} : { report }),
    files: [...row.files],
    produced: new Set(row.produced),
    ...(row.created === null ? {} : { created: row.created as unknown as Job['created'] }),
    spentUsd: row.spentUsd,
    edits: (row.edits as unknown as JobEditRecord[]).map((edit) =>
      edit.state === 'running' ? { ...edit, state: 'failed', error: INTERRUPTED } : edit,
    ),
    versions: versions.map((version): KitVersion => ({
      id: `v${String(version.number)}`,
      number: version.number,
      change: version.label as unknown as VersionChange,
      state: version.state === 'running' ? 'failed' : version.state,
      createdAt: version.createdAt.toISOString(),
      files: version.files,
      ...(version.sceneTimes === null ? {} : { sceneTimes: version.sceneTimes }),
      ...(version.editId === null ? {} : { editId: version.editId }),
      ...(version.state === 'running'
        ? { error: INTERRUPTED }
        : version.error === null
          ? {}
          : { error: version.error }),
    })),
    masks: row.masks,
    ...(interrupted ? { error: INTERRUPTED } : row.error === null ? {} : { error: row.error }),
    ...(row.logoName === null ? {} : { logoName: row.logoName }),
  };
  store.jobs.set(id, job);
  if (interrupted || versions.some((version) => version.state === 'running')) {
    await persist(job, store, async (repo) => {
      for (const version of job.versions.filter((candidate) => candidate.error === INTERRUPTED)) {
        await repo.saveOutputVersion(job.id, versionRow(version));
      }
    });
  }
  return job;
}

/** The deps for running something on a kit: the page's, or (read back from the database) new ones. */
async function depsOf(job: Job, store: JobStore): Promise<JobDeps> {
  job.deps ??= await store.restoreDeps(job.options);
  return job.deps;
}

/** The music a storyboard plays, as the page shows it. */
async function musicOf(storyboard: Storyboard | undefined): Promise<JobMusic> {
  const trackId = storyboard?.audio?.musicTrackId;
  const track = trackId === undefined ? undefined : (await pipeline()).resolveMusicTrack(trackId);
  return track === undefined
    ? { mood: 'none' }
    : { mood: track.energy, trackId: track.id, trackTitle: track.title, energy: track.energy };
}

const asFiles = (names: readonly string[]): JobFile[] => names.map((name) => ({ name }));

/** A post, changelog entry or newsletter blurb in the kit folder: rewritten in place by a later run. */
const TEXT_FILE = /^(?:copy|changelog|newsletter)-[^/]+\.(?:txt|md|html)$/;

/**
 * A version's file set (S7-W2 R2): visual files as they are (named by hash, never rewritten); each text file copied to
 * `texts/<content hash>/<name>`, so the version keeps its own text after a later edit rewrites the file. The same
 * text in two versions is one copy. Every name becomes downloadable.
 */
async function versionFiles(job: Job, names: readonly string[]): Promise<string[]> {
  const files = await Promise.all(
    names.map(async (name) => {
      if (!TEXT_FILE.test(name)) {
        return name;
      }
      const content = await readFile(join(job.options.outDir, name));
      const hash = createHash('sha256').update(content).digest('hex').slice(0, 10);
      const kept = `texts/${hash}/${name}`;
      const path = join(job.options.outDir, 'texts', hash, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content);
      return kept;
    }),
  );
  for (const name of files) {
    job.produced.add(name);
  }
  return files;
}

/**
 * USD of the model calls a run actually made: a resumed run's cost.json also lists the calls of the steps it loaded
 * (the kit's total), which the job has counted already (UX3.1 real run: every edit added them again).
 */
export function freshUsd(cost: KitCost): number {
  const usd = Object.entries(cost.llm.byStep)
    .filter(([step]) => cost.steps[step]?.reused !== true)
    .reduce((sum, [, totals]) => sum + totals.usd, 0);
  return Math.round((usd + cost.usd.render) * 1e6) / 1e6;
}

/** The preview as the page sees it. */
function previewOf(job: Job, runtime: PreviewRuntime): JobPreview {
  const brief = briefOf(runtime.text);
  const now = job.previewSettings?.now ?? Date.now;
  return {
    state: runtime.state,
    countdownMs: runtime.countdownMs,
    ...(runtime.state === 'counting' && runtime.deadline !== undefined
      ? { remainingMs: Math.max(0, runtime.deadline - now()) }
      : {}),
    version: runtime.text.version,
    editDistance: runtime.text.editDistance,
    brief,
    ...(runtime.text.sceneText === undefined ? {} : { sceneText: runtime.text.sceneText }),
    blockers: previewBlockers(brief, runtime.text.sceneText),
    rejected: runtime.rejected,
  };
}

export async function snapshot(job: Job): Promise<JobSnapshot> {
  const report = job.report;
  const last = job.edits.at(-1);
  return {
    id: job.id,
    state: job.state,
    ...(job.step === undefined ? {} : { step: job.step }),
    ...(job.preview === undefined ? {} : { preview: previewOf(job, job.preview) }),
    ...(job.early.posts.length === 0 && job.early.carousel.length === 0
      ? {}
      : { early: { posts: [...job.early.posts], carousel: [...job.early.carousel] } }),
    log: [...job.log],
    skipped: report?.skipped ?? [],
    masks: job.masks,
    versions: [...job.versions],
    ...(report === undefined
      ? {}
      : {
          brief: report.brief,
          ...(report.sceneText === undefined ? {} : { sceneText: report.sceneText }),
          briefVersion: report.briefVersion,
          ...(report.storyboard === undefined ? {} : { storyboard: report.storyboard }),
          ...(report.intent === undefined ? {} : { intent: report.intent }),
          selection: report.selection,
          template: report.template,
          mode: report.mode,
          transitions: report.transitions,
          ...(report.videoFrames === undefined
            ? {}
            : { videoSeconds: Math.round((report.videoFrames / 30) * 10) / 10 }),
          music: await musicOf(report.storyboard),
          brand: {
            colors: report.brandKit.colors,
            logo:
              report.brandKit.logoUrl === undefined
                ? 'none'
                : report.brandKit.origin === 'manual'
                  ? 'uploaded'
                  : 'captured',
            ...(job.logoName === undefined ? {} : { logoName: job.logoName }),
          },
          cost: report.cost,
        }),
    inputs: {
      ...(job.options.productUrl === undefined ? {} : { productUrl: job.options.productUrl }),
      ...(job.options.referenceUrl === undefined ? {} : { referenceUrl: job.options.referenceUrl }),
      uploads: job.options.uploads.map((upload) => basename(upload.path)),
      language: job.options.selection.locales[0],
    },
    files: asFiles(job.files),
    ...(job.created === undefined
      ? {}
      : {
          created: {
            files: asFiles(job.created.files),
            ...(job.created.music === undefined ? {} : { music: job.created.music }),
            ...(job.created.transitions === undefined
              ? {}
              : { transitions: job.created.transitions }),
            ...(job.created.pipelineSeconds === undefined
              ? {}
              : { pipelineSeconds: job.created.pipelineSeconds }),
          },
        }),
    flags: report?.flags ?? [],
    spentUsd: Math.round(job.spentUsd * 1e6) / 1e6,
    edits: [...job.edits],
    ...(last === undefined ? {} : { edit: last }),
    ...(job.error === undefined ? {} : { error: job.error }),
    startedAt: job.startedAt.toISOString(),
  };
}

/** Starts (or restarts) the countdown; it renders when it runs out still counting. */
function startCountdown(job: Job, runtime: PreviewRuntime): void {
  const settings = job.previewSettings ?? {};
  const now = settings.now ?? Date.now;
  const timer =
    settings.timer ??
    ((ms: number, done: () => void) => {
      const handle = setTimeout(done, ms);
      return () => {
        clearTimeout(handle);
      };
    });
  runtime.state = 'counting';
  runtime.deadline = now() + runtime.countdownMs;
  runtime.cancel = timer(runtime.countdownMs, () => {
    if (runtime.state === 'counting') {
      closePreview(runtime);
    }
  });
}

function closePreview(runtime: PreviewRuntime): void {
  runtime.cancel?.();
  runtime.state = 'closed';
  delete runtime.deadline;
  runtime.resolve();
}

/** `runKit`'s `previewing` gate: shows the text, counts down unless a red flag is open, waits for Render now. */
function previewHook(job: Job): KitDeps['preview'] {
  return (text) =>
    new Promise((resolve) => {
      const runtime: PreviewRuntime = {
        state: 'paused',
        countdownMs: job.previewSettings?.countdownMs ?? PREVIEW_COUNTDOWN_MS,
        text,
        rejected: [],
        calls: [],
        chain: Promise.resolve(),
        resolve: () => {
          resolve({ calls: runtime.calls });
        },
      };
      job.preview = runtime;
      if (previewBlockers(briefOf(text), text.sceneText).length > 0) {
        runtime.state = 'blocked';
      } else {
        startCountdown(job, runtime);
      }
    });
}

/** The posts `copy` just saved (`steps/copy.json`), for the working page before the videos finish. */
async function readEarlyPosts(job: Job): Promise<void> {
  try {
    const saved = JSON.parse(
      await readFile(join(job.options.outDir, 'steps', 'copy.json'), 'utf8'),
    ) as {
      data?: {
        outputs?: { kind: string; platform?: CopyPlatform; locale: Locale; text?: string }[];
      };
    };
    job.early.posts = (saved.data?.outputs ?? []).flatMap((output) =>
      output.kind === 'social' && output.platform !== undefined && output.text !== undefined
        ? [{ platform: output.platform, locale: output.locale, text: output.text }]
        : [],
    );
  } catch {
    // Not there (a reused copy step): the posts show with the finished kit.
  }
}

/** The renderers, noting the carousel pages as they land (they render before the videos, T16 C). */
function watchedRender(job: Job, deps: JobDeps): KitDeps['render'] {
  const render = deps.render;
  return {
    ...render,
    renderCarousel: async (options) => {
      const result = await render.renderCarousel(options);
      const names = result.pages.map((page) =>
        relative(job.options.outDir, page).split(sep).join('/'),
      );
      job.early.carousel = names;
      for (const name of names) {
        job.produced.add(name);
      }
      return result;
    },
  };
}

function kitDeps(job: Job, deps: JobDeps, extra: Pick<KitDeps, 'reviewBrief'> = {}): KitDeps {
  return {
    ...deps,
    render: watchedRender(job, deps),
    confirm: () => Promise.resolve(false),
    log: (line) => {
      job.log.push(line);
    },
    now: () => new Date(),
    onStep: (step, state) => {
      // The latest step started: copy finishing alongside the render (T16) leaves it on the render.
      if (state === 'start') {
        job.step = step;
      }
      if (step === 'copy' && state === 'done') {
        void readEarlyPosts(job);
      }
    },
    ...(job.previewSettings === undefined ? {} : { preview: previewHook(job) }),
    ...extra,
  };
}

function fail(job: Job, error: unknown): void {
  job.state = 'failed';
  job.error = error instanceof Error ? error.message : String(error);
  job.log.push(job.error);
}

/**
 * Starts a kit in the background and returns its first snapshot. Without `preview` (the UX3 thread) it runs straight to
 * `done`; with it (UX4, T16) it stops on the 20 s preview after the brief phase.
 */
export async function startJob(
  options: KitOptions,
  deps: JobDeps,
  store: JobStore = defaultStore(),
  logoName?: string,
  preview?: PreviewSettings,
): Promise<JobSnapshot> {
  const job: Job = {
    id: options.kitId,
    options,
    deps,
    startedAt: new Date(),
    saving: Promise.resolve(),
    state: 'running',
    ...(preview === undefined ? {} : { previewSettings: preview }),
    early: { posts: [], carousel: [] },
    log: [],
    files: [],
    produced: new Set(),
    spentUsd: 0,
    edits: [],
    versions: [],
    masks: {},
    ...(logoName === undefined ? {} : { logoName }),
  };
  store.jobs.set(job.id, job);
  // The kit's row exists before its run starts (a database that is down fails the request, not the run).
  try {
    const repo = await store.repo();
    await repo.saveKit(rowOf(job));
  } catch (error) {
    // Not saved (the database is down, or the id is another workspace's kit): nothing runs and nothing is kept.
    store.jobs.delete(job.id);
    throw error;
  }
  void pipeline()
    .then(async ({ runKit, readKitMasks }) => {
      try {
        const report = await runKit(options, kitDeps(job, deps));
        job.report = report;
        job.files = [...report.files];
        for (const name of report.files) {
          job.produced.add(name);
        }
        job.created = {
          files: [...report.files],
          music: await musicOf(report.storyboard),
          transitions: report.transitions,
          pipelineSeconds: report.cost.pipelineSeconds,
        };
        job.spentUsd += report.cost.usd.total;
        job.masks = (await readKitMasks(options.outDir)) ?? {};
        const created: KitVersion = {
          id: 'v1',
          number: 1,
          change: { kind: 'created' },
          state: 'done',
          createdAt: new Date().toISOString(),
          files: await versionFiles(job, job.files),
          ...(report.sceneTimes === undefined ? {} : { sceneTimes: report.sceneTimes }),
        };
        job.versions.push(created);
        job.state = 'done';
        void persistVersion(job, store, created);
        void persistBriefs(job, store);
      } catch (error: unknown) {
        fail(job, error);
        void persistBriefs(job, store);
      }
    })
    .catch((error: unknown) => {
      fail(job, error);
      void persist(job, store);
    });
  return snapshot(job);
}

export async function getJob(
  id: string,
  store: JobStore = defaultStore(),
): Promise<JobSnapshot | undefined> {
  const job = await jobOf(id, store);
  return job === undefined ? undefined : snapshot(job);
}

/** Waits for the kit's database writes so far (tests, before simulating a restart). */
export async function flushed(id: string, store: JobStore = defaultStore()): Promise<void> {
  await store.jobs.get(id)?.saving;
}

export type Outcome =
  | {
      readonly ok: true;
      readonly editId: string;
      /** The version the edit makes (absent when it changed nothing, a music edit at the end of the range). */
      readonly versionId?: string;
      readonly music?: JobMusic;
      /** A text edit's fields left as they were. */
      readonly rejected?: readonly RejectedEdit[];
    }
  | { readonly ok: false; readonly error: string; readonly rejected?: readonly RejectedEdit[] };

export type PreviewOutcome =
  | { readonly ok: true; readonly preview: JobPreview }
  | { readonly ok: false; readonly error: string };

/**
 * An edit in the 20 s preview (T16): pauses the countdown at once, then applies the edit (limits, guardrails, typed
 * numbers as facts, the P3 translation) as a new brief version. The preview stays paused (Render now goes on), or
 * blocked while a red flag is open. An empty edit only pauses.
 */
export async function editPreview(
  id: string,
  edits: TextEdits,
  store: JobStore = defaultStore(),
): Promise<PreviewOutcome> {
  // The 20 s preview exists only on a live run.
  const job = store.jobs.get(id);
  const runtime = job?.preview;
  if (job === undefined || runtime === undefined || runtime.state === 'closed') {
    return { ok: false, error: 'This kit has no open preview.' };
  }
  runtime.cancel?.();
  delete runtime.deadline;
  if (runtime.state === 'counting') {
    runtime.state = 'paused';
  }
  const run = runtime.chain.then(async () => {
    const { editKitText } = await pipeline();
    const outcome = await editKitText(
      job.options,
      edits,
      { client: (await depsOf(job, store)).client, now: () => new Date() },
      'preview',
    );
    runtime.text = outcome.step;
    runtime.rejected = outcome.rejected;
    runtime.calls.push(...outcome.calls);
    if (runtime.state !== 'closed') {
      runtime.state = outcome.blockers.length > 0 ? 'blocked' : 'paused';
    }
  });
  runtime.chain = run.catch(() => undefined);
  try {
    await run;
    return { ok: true, preview: previewOf(job, runtime) };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Render now (T16): goes on to the storyboard and render, unless a red flag in the preview is still open. */
export async function renderNow(
  id: string,
  store: JobStore = defaultStore(),
): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
  const runtime = store.jobs.get(id)?.preview;
  if (runtime === undefined || runtime.state === 'closed') {
    return { ok: false, error: 'This kit has no open preview.' };
  }
  // An edit still running decides whether a red flag is left.
  await runtime.chain;
  if (runtime.state === 'blocked') {
    return { ok: false, error: 'Edit the red-flagged lines first.' };
  }
  // The countdown may have run out meanwhile: closing twice is harmless.
  closePreview(runtime);
  return { ok: true };
}

/** Which phases an edit needs, in order; empty when the edit changes nothing renderable. */
export function phasesFor(edit: KitEdits, selection: OutputSelection): RerenderPhase[] {
  const phases: RerenderPhase[] = [];
  if (edit.text !== undefined) {
    // Results-page text (T16): the storyboard in code, the stills at once, the videos after; no copy, no LLM call.
    phases.push('text');
    if (selection.videoRatios.length > 0) {
      phases.push('videos');
    }
    return phases;
  }
  if (edit.masks !== undefined && Object.keys(edit.masks).length > 0) {
    // Masks (PRD F-5, S7-W2): the storyboard rebuilt in code with the new boxes, every still, then the videos.
    phases.push('masks');
    if (selection.videoRatios.length > 0) {
      phases.push('videos');
    }
    return phases;
  }
  if (edit.hooks !== undefined && Object.keys(edit.hooks).length > 0) {
    // A hook switch re-writes that platform's post only (PRD F-4).
    return ['copy'];
  }
  const storyChange = edit.template !== undefined || edit.mode !== undefined;
  if (storyChange) {
    phases.push('stills');
    if (selection.videoRatios.length > 0) {
      phases.push('videos');
    }
    return phases;
  }
  if (
    edit.carousel === true ||
    edit.gif === true ||
    (edit.imageCardRatios !== undefined && edit.imageCardRatios.length > 0)
  ) {
    // Added stills (the carousel, image cards, the GIF) render from the saved storyboard; a GIF is embedded in the
    // kit's changelog entry and newsletter blurb by code (S7-W2 R3).
    phases.push('carousel');
  }
  if (edit.videoRatios !== undefined && edit.videoRatios.length > 0) {
    phases.push('videos');
  } else if (
    (edit.music !== undefined || edit.transitions !== undefined) &&
    selection.videoRatios.length > 0
  ) {
    // Render-only: the saved storyboard with another track or transition level, videos only (stills are reused).
    phases.push('videos');
  }
  if (
    (edit.copyPlatforms !== undefined && edit.copyPlatforms.length > 0) ||
    edit.changelog === true ||
    edit.newsletter === true
  ) {
    // One copy call for the added text formats only (PRD §6), after any added GIF so it embeds it.
    phases.push('copy');
  }
  return phases;
}

const STEP_NAMES = ['intent', 'ingest.upload', 'analyze', 'brief', 'storyboard', 'render', 'copy'];

/** The ratio tag in a video or cover file name (`video-16x9-…`). */
const tagOf = (name: string): string | undefined => /^(?:video|cover)-(\w+)-/.exec(name)?.[1];

/** Which output a file is: a video, cover or card per ratio, the carousel, the GIF or its clip, or a text file. */
function slotOf(name: string): string {
  const tagged = /^(video|cover|card)-(\w+)-/.exec(name);
  if (tagged !== null) {
    return `${tagged[1] ?? ''}-${tagged[2] ?? ''}`;
  }
  if (name.startsWith('carousel-')) {
    return 'carousel';
  }
  const clip = /^clip-[^.]+\.(gif|mp4)$/.exec(name);
  return clip === null ? name : `clip.${clip[1] ?? ''}`;
}

/** New files replace the old ones of the same kind (and, for videos, the same ratio); the rest stay. */
export function mergeFiles(
  current: readonly string[],
  fresh: readonly string[],
  phase: RerenderPhase,
): string[] {
  const freshTags = new Set(fresh.map(tagOf).filter((tag) => tag !== undefined));
  const freshSlots = new Set(fresh.map(slotOf));
  const replaced = (name: string): boolean => {
    if (phase === 'videos') {
      const tag = tagOf(name);
      return tag !== undefined && freshTags.has(tag);
    }
    if (phase === 'copy') {
      return fresh.includes(name);
    }
    if (phase === 'carousel') {
      // The added stills replace their own kind only (a GIF its older GIF); the text a GIF embed rewrote is fresh.
      return freshSlots.has(slotOf(name));
    }
    if (phase === 'text' || phase === 'masks') {
      // The stills of the new text; the posts stay (a text edit writes none).
      return /^(?:carousel|card|clip)-/.test(name);
    }
    return tagOf(name) === undefined;
  };
  return [...current.filter((name) => !replaced(name) && !fresh.includes(name)), ...fresh];
}

const musicFromPlan = (plan: MusicChangePlan): JobMusic => {
  const track = plan.after;
  return {
    mood: track?.energy ?? 'none',
    ...(track === undefined
      ? {}
      : { trackId: track.id, trackTitle: track.title, energy: track.energy }),
    ...(plan.unchanged === undefined ? {} : { unchanged: plan.unchanged }),
  };
};

/** Only the music: nothing else would render if the track stays. */
const musicOnly = (edit: KitEdits): boolean =>
  Object.entries(edit).every(([key, value]) => key === 'music' || value === undefined);

/** The formats an edit adds that the kit does not have yet (PRD §6 補做格式). */
export function addedFormats(edit: KitEdits, selection: OutputSelection): AddedFormat[] {
  return [
    ...(edit.videoRatios ?? [])
      .filter((ratio) => !selection.videoRatios.includes(ratio))
      .map((ratio): AddedFormat => `video:${ratio}`),
    ...(edit.carousel === true && !selection.carousel ? (['carousel'] as const) : []),
    ...(edit.gif === true && !selection.gif ? (['gif'] as const) : []),
    ...(edit.imageCardRatios ?? [])
      .filter((ratio) => !selection.imageCardRatios.includes(ratio))
      .map((ratio): AddedFormat => `card:${ratio}`),
    ...(edit.copyPlatforms ?? [])
      .filter((platform) => !selection.copyPlatforms.includes(platform))
      .map((platform): AddedFormat => `post:${platform}`),
    ...(edit.changelog === true && !selection.changelog ? (['changelog'] as const) : []),
    ...(edit.newsletter === true && !selection.newsletter ? (['newsletter'] as const) : []),
  ];
}

const countBoxes = (masks: AssetMasks): number =>
  Object.values(masks).reduce((sum, boxes) => sum + boxes.length, 0);

const FORMAT_KEYS = new Set([
  'videoRatios',
  'carousel',
  'gif',
  'imageCardRatios',
  'copyPlatforms',
  'changelog',
  'newsletter',
]);

/** What a version's label says about the edit that made it (S7-W2 R2). */
function changeOf(
  edit: KitEdits,
  selection: OutputSelection,
  masks: AssetMasks,
  music: JobMusic | undefined,
): VersionChange {
  const keys = Object.entries(edit)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key);
  const added = addedFormats(edit, selection);
  if (edit.text !== undefined) {
    return { kind: 'text' };
  }
  if (edit.masks !== undefined) {
    return { kind: 'masks', boxes: countBoxes(masks) };
  }
  if (edit.hooks !== undefined) {
    return { kind: 'hooks', hooks: edit.hooks };
  }
  if (edit.music !== undefined && keys.length === 1) {
    return {
      kind: 'music',
      change: edit.music,
      ...(music?.trackTitle === undefined ? {} : { trackTitle: music.trackTitle }),
    };
  }
  if (edit.transitions !== undefined && keys.length === 1) {
    return { kind: 'transitions', level: edit.transitions };
  }
  if (added.length > 0 && keys.every((key) => FORMAT_KEYS.has(key))) {
    return { kind: 'formats', added };
  }
  return { kind: 'edit' };
}

/** The same masks (an asset without boxes is the same as one not listed). */
function sameMasks(a: AssetMasks, b: AssetMasks): boolean {
  const ids = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...ids].every((id) => JSON.stringify(a[id] ?? []) === JSON.stringify(b[id] ?? []));
}

/** The asset ids of a kit (its ingest step), for checking a mask edit. */
async function kitAssetIds(job: Job): Promise<string[]> {
  try {
    const saved = JSON.parse(
      await readFile(join(job.options.outDir, 'steps', 'ingest.upload.json'), 'utf8'),
    ) as { data?: { assets?: { id: string }[] } };
    return (saved.data?.assets ?? []).map((asset) => asset.id);
  } catch {
    return [];
  }
}

/**
 * Applies an edit to a finished kit in the background: only the phases the edit needs run, the kit folder and
 * its saved steps are reused, and new files replace the ones of the same kind. A music edit that would keep the
 * track (already the calmest) finishes at once with nothing rendered. Every other edit makes a new version (S7-W2 R2):
 * it is `running` with the previous version's files, gains each phase's files as they land, and is `done` with its
 * complete file set; the previous versions stay downloadable meanwhile.
 */
export async function applyEdits(
  id: string,
  edit: KitEdits,
  store: JobStore = defaultStore(),
): Promise<Outcome> {
  const job = await jobOf(id, store);
  if (job?.report === undefined || job.state !== 'done') {
    return { ok: false, error: 'This kit is not finished yet.' };
  }
  if (job.edits.at(-1)?.state === 'running') {
    return { ok: false, error: 'A previous change is still rendering.' };
  }
  const previous = job.report;
  const selection: OutputSelection = {
    ...previous.selection,
    ...(edit.carousel === true ? { carousel: true } : {}),
    ...(edit.gif === true ? { gif: true } : {}),
    ...(edit.changelog === true ? { changelog: true } : {}),
    ...(edit.newsletter === true ? { newsletter: true } : {}),
    videoRatios: [
      ...new Set<Ratio>([...previous.selection.videoRatios, ...(edit.videoRatios ?? [])]),
    ],
    imageCardRatios: [
      ...new Set([...previous.selection.imageCardRatios, ...(edit.imageCardRatios ?? [])]),
    ],
    copyPlatforms: [
      ...new Set([...previous.selection.copyPlatforms, ...(edit.copyPlatforms ?? [])]),
    ],
  };
  const textOnly = previous.storyboard === undefined;
  const visualAdd =
    (edit.videoRatios ?? []).length > 0 ||
    edit.carousel === true ||
    edit.gif === true ||
    (edit.imageCardRatios ?? []).length > 0;
  if (textOnly && (visualAdd || edit.masks !== undefined)) {
    // An L0 kit has no footage to render or mask (PRD §5).
    return { ok: false, error: 'This kit has no recording or screenshots to render from.' };
  }
  const { planMusicChange, runKit, rerenderOptions, editKitText, switchHook, mergeMasks } =
    await pipeline();
  let masks = job.masks;
  if (edit.masks !== undefined) {
    const known = await kitAssetIds(job);
    const unknown = Object.keys(edit.masks).filter((asset) => !known.includes(asset));
    if (unknown.length > 0) {
      return { ok: false, error: `Not an asset of this kit: ${unknown.join(', ')}.` };
    }
    masks = mergeMasks(job.masks, edit.masks);
    if (sameMasks(masks, job.masks)) {
      return { ok: false, error: 'Nothing to change.' };
    }
  }
  const phases = phasesFor(edit, selection);
  if (phases.length === 0) {
    return { ok: false, error: 'Nothing to change.' };
  }
  const editId = `edit-${String(job.edits.length + 1)}`;
  const deps = await depsOf(job, store);
  let rejected: readonly RejectedEdit[] | undefined;
  if (edit.text !== undefined) {
    // T16: a new brief version first (guardrails, typed numbers as facts, the P3 translation), then the phases.
    try {
      const outcome = await editKitText(
        job.options,
        edit.text,
        { client: deps.client, now: () => new Date() },
        'results',
      );
      rejected = outcome.rejected;
      job.spentUsd += outcome.calls.reduce((sum, call) => sum + call.costUsd, 0);
      if (!outcome.changed) {
        return { ok: false, error: 'Nothing to change.', rejected };
      }
    } catch (error: unknown) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
  for (const [platform, index] of Object.entries(edit.hooks ?? {}) as [HookPlatform, number][]) {
    try {
      await switchHook(job.options, platform, index, { now: () => new Date() });
    } catch (error: unknown) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
  const music =
    edit.music === undefined || previous.storyboard === undefined
      ? undefined
      : musicFromPlan(planMusicChange(previous.storyboard, edit.music, job.id));
  if (music?.unchanged !== undefined && musicOnly(edit)) {
    job.edits.push({
      id: editId,
      edit,
      phases: [],
      state: 'done',
      reusedSteps: [],
      seconds: 0,
      files: [],
      music,
    });
    await persist(job, store);
    return { ok: true, editId, music };
  }
  const record: JobEditRecord = {
    id: editId,
    edit,
    phases,
    state: 'running',
    reusedSteps: [],
    files: [],
    ...(music === undefined ? {} : { music }),
  };
  job.edits.push(record);
  const update = (next: JobEditRecord): void => {
    const index = job.edits.findIndex((candidate) => candidate.id === editId);
    job.edits[index] = next;
  };
  const version: KitVersion = {
    id: `v${String(job.versions.length + 1)}`,
    number: job.versions.length + 1,
    change: changeOf(edit, previous.selection, masks, music),
    state: 'running',
    createdAt: new Date().toISOString(),
    files: job.versions.at(-1)?.files ?? [],
    // The videos are the previous version's until this edit renders its own.
    ...(job.versions.at(-1)?.sceneTimes === undefined
      ? {}
      : { sceneTimes: job.versions.at(-1)?.sceneTimes }),
    editId,
  };
  job.versions.push(version);
  // The version is in the database before its first phase runs; each phase and the end update it.
  await persistVersion(job, store, version);
  const updateVersion = (next: Partial<KitVersion>): void => {
    const index = job.versions.findIndex((candidate) => candidate.id === version.id);
    const current = job.versions[index];
    if (current !== undefined) {
      const changed = { ...current, ...next };
      job.versions[index] = changed;
      void persistVersion(job, store, changed);
    }
  };
  job.error = undefined;
  const started = Date.now();
  void (async () => {
    try {
      let latest = previous;
      const reused = new Set<string>();
      const made: string[] = [];
      for (const phase of phases) {
        const options = rerenderOptions(job.options, { ...latest, selection }, edit, phase);
        const report = await runKit(options, kitDeps(job, deps));
        for (const [step, timing] of Object.entries(report.cost.steps)) {
          if (timing.reused) {
            reused.add(step);
          }
        }
        job.spentUsd += freshUsd(report.cost);
        job.files = mergeFiles(job.files, report.files, phase);
        for (const name of report.files) {
          job.produced.add(name);
          if (!made.includes(name)) {
            made.push(name);
          }
        }
        // A copy-only run has no storyboard of its own: the kit keeps the one it had (its music, length, template).
        const kept =
          report.storyboard === undefined && latest.storyboard !== undefined
            ? {
                storyboard: latest.storyboard,
                template: latest.template,
                transitions: latest.transitions,
                ...(latest.videoFrames === undefined ? {} : { videoFrames: latest.videoFrames }),
              }
            : {};
        latest = { ...report, ...kept, selection, files: job.files };
        job.report = latest;
        if (phase === 'masks') {
          job.masks = masks;
        }
        const current = job.versions.find((candidate) => candidate.id === version.id);
        updateVersion({
          files: await versionFiles(job, job.files),
          // New videos bring their own scene times (the ratios this phase rendered); other phases keep the videos.
          ...(phase === 'videos' && report.sceneTimes !== undefined
            ? { sceneTimes: { ...current?.sceneTimes, ...report.sceneTimes } }
            : {}),
        });
        update({ ...record, reusedSteps: STEP_NAMES.filter((s) => reused.has(s)), files: made });
      }
      update({
        ...record,
        state: 'done',
        reusedSteps: STEP_NAMES.filter((s) => reused.has(s)),
        seconds: Math.round((Date.now() - started) / 100) / 10,
        files: made,
      });
      updateVersion({ state: 'done' });
      void persistBriefs(job, store);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      update({ ...record, state: 'failed', error: message });
      updateVersion({ state: 'failed', error: message });
      job.log.push(message);
      void persistBriefs(job, store);
    }
  })();
  return {
    ok: true,
    editId,
    versionId: version.id,
    ...(music === undefined ? {} : { music }),
    ...(rejected === undefined ? {} : { rejected }),
  };
}

/**
 * Absolute path of a file the page may download: a deliverable of this job (current or from an earlier turn), named
 * by its path relative to the kit folder. Anything else (other files, traversal) is refused.
 */
export async function jobFilePath(
  id: string,
  name: string,
  store: JobStore = defaultStore(),
): Promise<string | undefined> {
  const job = await jobOf(id, store);
  if (job === undefined || isAbsolute(name) || name.split(/[\\/]/).includes('..')) {
    return undefined;
  }
  return job.produced.has(name) || job.files.includes(name)
    ? join(job.options.outDir, ...name.split('/'))
    : undefined;
}

/**
 * The files of one version for "Download all (.zip)" (S7-W2 R2): each named in the zip by its own name (a text file
 * without its `texts/<hash>/` folder), with its path on disk. Undefined for an unknown kit or version.
 */
export async function versionDownloads(
  id: string,
  versionId: string,
  store: JobStore = defaultStore(),
): Promise<{ readonly name: string; readonly path: string }[] | undefined> {
  const job = await jobOf(id, store);
  const version = job?.versions.find((candidate) => candidate.id === versionId);
  if (job === undefined || version === undefined) {
    return undefined;
  }
  return version.files.map((name) => ({
    name: name.split('/').at(-1) ?? name,
    path: join(job.options.outDir, ...name.split('/')),
  }));
}

/** A frame the mask review shows (S7-W2 R1): one of the ingest frames, or a screenshot itself. */
export interface MaskFrame {
  /** Its position in the kit's frames: GET /api/kits/:id/frames/:index serves the image. */
  readonly index: number;
  readonly atMs: number;
  readonly width: number;
  readonly height: number;
}

/** An asset whose masks the review edits: one set of boxes for the whole recording (R1). */
export interface MaskAsset {
  readonly id: string;
  readonly kind: 'recording' | 'screenshot';
  /** The uploaded file's name (a captured page: its id). */
  readonly name: string;
  readonly frames: readonly MaskFrame[];
}

export interface KitFrames {
  readonly assets: readonly MaskAsset[];
  readonly masks: AssetMasks;
}

interface IngestFrames {
  readonly assets: readonly { id: string; kind: 'recording' | 'screenshot' }[];
  readonly frames: readonly {
    assetId: string;
    atMs: number;
    path: string;
    width: number;
    height: number;
  }[];
}

async function ingestFrames(job: Job): Promise<IngestFrames | undefined> {
  try {
    const saved = JSON.parse(
      await readFile(join(job.options.outDir, 'steps', 'ingest.upload.json'), 'utf8'),
    ) as { data?: Partial<IngestFrames> };
    return { assets: saved.data?.assets ?? [], frames: saved.data?.frames ?? [] };
  } catch {
    return undefined;
  }
}

/**
 * The frames of a finished kit's footage and its current masks, for the mask review (S7-W2 R1, PRD F-5): per asset,
 * the ingest frames (≤ 40 per recording; a screenshot is its own frame). Undefined for an unknown or unfinished kit.
 */
export async function kitFrames(
  id: string,
  store: JobStore = defaultStore(),
): Promise<KitFrames | undefined> {
  const job = await jobOf(id, store);
  if (job?.report === undefined) {
    return undefined;
  }
  const ingest = await ingestFrames(job);
  if (ingest === undefined) {
    return { assets: [], masks: job.masks };
  }
  const names = new Map(job.options.uploads.map((upload) => [upload.id, basename(upload.path)]));
  return {
    assets: ingest.assets.map((asset) => ({
      id: asset.id,
      kind: asset.kind,
      name: names.get(asset.id) ?? asset.id,
      frames: ingest.frames.flatMap((frame, index) =>
        frame.assetId === asset.id
          ? [{ index, atMs: frame.atMs, width: frame.width, height: frame.height }]
          : [],
      ),
    })),
    masks: job.masks,
  };
}

/** The image of one ingest frame (by its position), for the mask review. */
export async function kitFramePath(
  id: string,
  index: number,
  store: JobStore = defaultStore(),
): Promise<string | undefined> {
  const job = await jobOf(id, store);
  if (job?.report === undefined || !Number.isInteger(index) || index < 0) {
    return undefined;
  }
  return (await ingestFrames(job))?.frames[index]?.path;
}

/** What "Find angles" without a website reads from a finished kit: its folder (frames, logo) and its notes. */
export async function kitNotesSource(
  id: string,
  store: JobStore = defaultStore(),
): Promise<{ kitDir: string; notes?: string } | undefined> {
  const job = await jobOf(id, store);
  if (job?.report === undefined) {
    return undefined;
  }
  let notes = '';
  try {
    notes = (await readFile(job.options.updateFile, 'utf8')).trim();
  } catch {
    // The kit folder lost its text: the frames alone still give angles.
  }
  return { kitDir: job.options.outDir, ...(notes === '' ? {} : { notes }) };
}

/** The brand logo of a kit (captured or uploaded) as a file URL, for the brand bar. */
export async function jobLogoPath(
  id: string,
  store: JobStore = defaultStore(),
): Promise<string | undefined> {
  const logoUrl = (await jobOf(id, store))?.report?.brandKit.logoUrl;
  return logoUrl?.startsWith('file:') ? logoUrl : undefined;
}
