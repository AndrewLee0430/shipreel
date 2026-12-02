import { basename } from 'node:path';

import type { RejectedEdit } from '@shipreel/ai';
import type { BriefFlag, OutputFlag } from '@shipreel/schema';
import {
  BriefFlagReasonSchema,
  CopyPlatformSchema,
  LocaleSchema,
  RatioSchema,
  RED_FLAG_REASONS,
  SkippedPostSchema,
} from '@shipreel/schema';
import { z } from 'zod';

import type { EditReport } from './edit.js';
import type { KitReport } from './kit.js';

// `pnpm cli kit --json` (T42, PRD §10 代理技能): exactly one JSON document on stdout, whatever happens; every log line
// goes to stderr. An agent reads `status` and `exitCode` and, on exit 5, answers `pending` and runs `continue`.
// The schema below is what `pnpm cli schema result` prints.

export const KIT_RESULT_STATUSES = [
  'done',
  'answer_needed',
  'red_flags',
  'declined',
  'failed',
  'bad_input',
] as const;
export type KitResultStatus = (typeof KIT_RESULT_STATUSES)[number];

const FileKindSchema = z.enum([
  'video',
  'thumbnail',
  'carousel_page',
  'carousel_pdf',
  'image_card',
  'gif',
  'silent_mp4',
  'social',
  'changelog',
  'newsletter',
  'newsletter_html',
]);

export const KitResultSchema = z
  .object({
    kind: z.literal('shipreel.kit.result'),
    version: z.literal(1),
    /**
     * done (exit 0) · answer_needed (exit 5: answer `pending`, then run `continue`) · red_flags (exit 3 under --yes, or
     * exit 1 when a resumed --autopilot run finds a red flag in a used line; see `flags`) · declined (exit 0: a
     * confirmation was answered no) · failed (exit 1 or 4) · bad_input (exit 2: arguments, input files, environment or
     * a saved step file; see `message`).
     */
    status: z.enum(KIT_RESULT_STATUSES),
    exitCode: z.int().min(0).max(5),
    /** Why the run stopped; null when done. */
    message: z.string().nullable(),
    outDir: z.string().nullable(),
    /** Deliverables, absolute paths. */
    files: z.array(
      z.object({
        path: z.string(),
        kind: FileKindSchema,
        ratio: RatioSchema.nullable(),
        locale: LocaleSchema,
        platform: CopyPlatformSchema.nullable(),
      }),
    ),
    /** Exit 5: the request files waiting for an answer (`<task>-<n>.request.json`, absolute paths). */
    pending: z.array(z.object({ path: z.string(), task: z.string(), n: z.int().min(1) })),
    /** Exit 5: the command that continues the kit once every request has its answer file. */
    continue: z.object({ argv: z.array(z.string()), command: z.string() }).nullable(),
    /** Guardrail flags: with the result when done; the red flags that stopped the run otherwise. */
    flags: z.array(
      z.object({
        /** The output (`social:x:en`, `storyboard`, …) or `brief`. */
        output: z.string(),
        field: z.string(),
        text: z.string(),
        reason: BriefFlagReasonSchema,
        /** Rule 1 or 2 (an unbacked number or comparison, a competitor name): a human checks it before posting. */
        red: z.boolean(),
      }),
    ),
    /** Posts not written: every hook of the platform has a red flag (D35). */
    skipped: z.array(SkippedPostSchema),
    /** `--stills`: key stills of each rendered video and their contact sheet. */
    stills: z.array(
      z.object({
        path: z.string(),
        ratio: RatioSchema,
        locale: LocaleSchema,
        sceneId: z.string(),
        frame: z.int().min(0),
      }),
    ),
    contactSheet: z.string().nullable(),
    /** This run's cost (cost.json has the rest); null when the run stopped before the end. */
    cost: z
      .object({
        brain: z.enum(['openrouter', 'agent']),
        usd: z.number().min(0),
        llmCalls: z.int().min(0),
        /** Calls per answer source: openrouter, mock, agent (unknown for calls logged before T41). */
        bySource: z.record(z.string(), z.int().min(0)),
        wallSeconds: z.number().min(0),
      })
      .nullable(),
  })
  .strict();
export type KitResult = z.infer<typeof KitResultSchema>;

const empty: Omit<KitResult, 'kind' | 'version' | 'status' | 'exitCode'> = {
  message: null,
  outDir: null,
  files: [],
  pending: [],
  continue: null,
  flags: [],
  skipped: [],
  stills: [],
  contactSheet: null,
  cost: null,
};

function flagsOf(flags: readonly (BriefFlag | OutputFlag)[]): KitResult['flags'] {
  return flags.map((flag) => ({
    output: 'output' in flag ? flag.output : 'brief',
    field: flag.field,
    text: flag.text,
    reason: flag.reason,
    red: RED_FLAG_REASONS.has(flag.reason),
  }));
}

export function doneResult(report: KitReport): KitResult {
  return {
    kind: 'shipreel.kit.result',
    version: 1,
    status: 'done',
    exitCode: 0,
    ...empty,
    outDir: report.outDir,
    files: report.deliverables.map((file) => ({
      path: file.path,
      kind: file.kind,
      ratio: file.ratio ?? null,
      locale: file.locale,
      platform: file.platform ?? null,
    })),
    flags: flagsOf(report.flags),
    skipped: [...report.skipped],
    stills: report.keyStills.map((still) => ({ ...still })),
    contactSheet: report.contactSheet ?? null,
    cost: {
      brain: report.cost.brain,
      usd: report.cost.usd.total,
      llmCalls: report.cost.llm.calls,
      bySource: { ...report.cost.llm.bySource },
      wallSeconds: report.cost.wallSeconds,
    },
  };
}

export function answerNeededResult(
  outDir: string,
  pending: readonly string[],
  next: { argv: readonly string[]; command: string },
): KitResult {
  return {
    kind: 'shipreel.kit.result',
    version: 1,
    status: 'answer_needed',
    exitCode: 5,
    ...empty,
    message: `${String(pending.length)} request(s) wait for an answer: write each <task>-<n>.answer.json beside its request ({"fingerprint", "answer"}), then run continue.`,
    outDir,
    pending: pending.map((path) => {
      const match = /^(.+)-(\d+)\.request\.json$/.exec(basename(path));
      return { path, task: match?.[1] ?? '', n: Number(match?.[2] ?? 1) };
    }),
    continue: { argv: [...next.argv], command: next.command },
  };
}

/** A run that stopped with an error or a KitStop: the status follows the exit code (and red flags, when given). */
export function stoppedResult(
  exitCode: number,
  message: string,
  outDir: string | null,
  flags: readonly (BriefFlag | OutputFlag)[] = [],
): KitResult {
  const status: KitResultStatus =
    flags.length > 0 && (exitCode === 3 || exitCode === 1)
      ? 'red_flags'
      : exitCode === 0
        ? 'declined'
        : exitCode === 2
          ? 'bad_input'
          : exitCode === 3
            ? 'red_flags'
            : 'failed';
  return {
    kind: 'shipreel.kit.result',
    version: 1,
    status,
    exitCode,
    ...empty,
    message,
    outDir,
    flags: flagsOf(flags),
  };
}

// `pnpm cli edit --json` (T44): one JSON document on stdout, like the kit's. `pnpm cli schema edit` prints its schema.

export const EDIT_RESULT_STATUSES = [
  'done',
  'answer_needed',
  'rejected',
  'red_flags',
  'failed',
  'bad_input',
] as const;
export type EditResultStatus = (typeof EDIT_RESULT_STATUSES)[number];

const EditFlagSchema = z.object({
  /** The output (`social:x:en`, `storyboard`, …) or `brief`. */
  output: z.string(),
  field: z.string(),
  text: z.string(),
  reason: BriefFlagReasonSchema,
  red: z.boolean(),
});

export const EditResultSchema = z
  .object({
    kind: z.literal('shipreel.edit.result'),
    version: z.literal(1),
    /**
     * done (exit 0: saved and re-rendered, or nothing to change; with no edit flag, the lines are listed) ·
     * answer_needed (exit 5: answer `pending`, then run `continue`, the same edit) · rejected (exit 2: a line over its
     * limit, emptied, no such scene, or a hook that cannot be chosen; see `rejected` and `message`; nothing saved) ·
     * red_flags (exit 3: the new line has an unbacked comparison or a competitor name; see `flags`; nothing saved) ·
     * failed (exit 1 or 4) · bad_input (exit 2: arguments, the kit folder or its saved files; see `message`).
     */
    status: z.enum(EDIT_RESULT_STATUSES),
    exitCode: z.int().min(0).max(5),
    message: z.string().nullable(),
    kitDir: z.string().nullable(),
    /** The kit text's version after the edit (steps/brief.json); null when the edit stopped before reading it. */
    briefVersion: z.int().min(1).nullable(),
    /** A new version was saved. */
    changed: z.boolean(),
    /** From the generated text (0 = as generated), measured on the primary locale (P4). */
    editDistance: z.number().min(0).nullable(),
    /** The fields refused (exit 2). */
    rejected: z.array(
      z.object({
        /** `claim`, `cta` or `scenes.<sceneId>.captions`. */
        field: z.string(),
        locale: LocaleSchema,
        reason: z.enum(['empty', 'over_limit', 'not_editable', 'translation_over_limit']),
        /** The limit it went over: characters without spaces, or the claim's words (en) / characters (zh-TW). */
        limit: z.int().nullable(),
      }),
    ),
    /** The editable lines after the edit (primary locale): what `--claim`, `--cta` and `--caption <sceneId>` change. */
    lines: z.array(
      z.object({
        field: z.enum(['claim', 'cta', 'caption']),
        sceneId: z.string().nullable(),
        sceneKind: z.string().nullable(),
        locale: LocaleSchema,
        text: z.string(),
        /** Characters (spaces not counted) the line may hold; null: no scene shows it. */
        limit: z.int().nullable(),
      }),
    ),
    /** Each post's hooks (1–3): `chosen` opens the post; a `red` hook cannot be chosen. */
    hooks: z.array(
      z.object({
        platform: CopyPlatformSchema,
        chosen: z.int().min(1).nullable(),
        options: z.array(z.object({ n: z.int().min(1), text: z.string(), red: z.boolean() })),
      }),
    ),
    /** Files the edit rendered or wrote again (absolute paths). */
    files: z.array(
      z.object({
        path: z.string(),
        kind: FileKindSchema,
        ratio: RatioSchema.nullable(),
        locale: LocaleSchema,
        platform: CopyPlatformSchema.nullable(),
      }),
    ),
    /** Flags of the kit's text after the edit and of a post written again; the red flags that refused it otherwise. */
    flags: z.array(EditFlagSchema),
    /** A text edit of a kit made with `--stills`: the key stills cut again from the new videos, and their contact sheet. */
    stills: z.array(
      z.object({
        path: z.string(),
        ratio: RatioSchema,
        locale: LocaleSchema,
        sceneId: z.string(),
        frame: z.int().min(0),
      }),
    ),
    contactSheet: z.string().nullable(),
    pending: z.array(z.object({ path: z.string(), task: z.string(), n: z.int().min(1) })),
    continue: z.object({ argv: z.array(z.string()), command: z.string() }).nullable(),
    /** The edit's own model calls (translation, post) and time; null when it stopped. */
    cost: z
      .object({
        brain: z.enum(['openrouter', 'agent']),
        usd: z.number().min(0),
        llmCalls: z.int().min(0),
        wallSeconds: z.number().min(0),
      })
      .nullable(),
  })
  .strict();
export type EditResult = z.infer<typeof EditResultSchema>;

const emptyEdit: Omit<EditResult, 'kind' | 'version' | 'status' | 'exitCode'> = {
  message: null,
  kitDir: null,
  briefVersion: null,
  changed: false,
  editDistance: null,
  rejected: [],
  lines: [],
  hooks: [],
  files: [],
  flags: [],
  stills: [],
  contactSheet: null,
  pending: [],
  continue: null,
  cost: null,
};

export function editDoneResult(report: EditReport): EditResult {
  return {
    kind: 'shipreel.edit.result',
    version: 1,
    status: 'done',
    exitCode: 0,
    ...emptyEdit,
    kitDir: report.kitDir,
    briefVersion: report.briefVersion,
    changed: report.changed,
    editDistance: report.editDistance,
    lines: report.lines.map((line) => ({ ...line })),
    hooks: report.hooks.map((hook) => ({
      platform: hook.platform,
      chosen: hook.chosen,
      options: hook.options.map((option) => ({ ...option })),
    })),
    files: report.files.map((file) => ({
      path: file.path,
      kind: file.kind,
      ratio: file.ratio ?? null,
      locale: file.locale,
      platform: file.platform ?? null,
    })),
    flags: flagsOf(report.flags),
    stills: report.keyStills.map((still) => ({ ...still })),
    contactSheet: report.contactSheet ?? null,
    cost: {
      brain: report.brain,
      usd: report.usd,
      llmCalls: report.llmCalls,
      wallSeconds: report.wallSeconds,
    },
  };
}

export function editAnswerNeededResult(
  kitDir: string,
  pending: readonly string[],
  next: { argv: readonly string[]; command: string },
): EditResult {
  const waiting = answerNeededResult(kitDir, pending, next);
  return {
    kind: 'shipreel.edit.result',
    version: 1,
    status: 'answer_needed',
    exitCode: 5,
    ...emptyEdit,
    message: `${waiting.message ?? ''} Running the same edit again continues it.`,
    kitDir,
    pending: waiting.pending,
    continue: waiting.continue,
  };
}

/** An edit that stopped: rejected (with the fields), red flags (with the flags), or an error by its exit code. */
export function editStoppedResult(
  exitCode: number,
  message: string,
  kitDir: string | null,
  flags: readonly (BriefFlag | OutputFlag)[] = [],
  rejected?: readonly RejectedEdit[],
): EditResult {
  const status: EditResultStatus =
    rejected !== undefined
      ? 'rejected'
      : flags.length > 0 && (exitCode === 3 || exitCode === 1)
        ? 'red_flags'
        : exitCode === 2
          ? 'bad_input'
          : 'failed';
  return {
    kind: 'shipreel.edit.result',
    version: 1,
    status,
    exitCode,
    ...emptyEdit,
    message,
    kitDir,
    rejected: (rejected ?? []).map((entry) => ({
      field: entry.field,
      locale: entry.locale,
      reason: entry.reason,
      limit: entry.limit ?? null,
    })),
    flags: flagsOf(flags),
  };
}
