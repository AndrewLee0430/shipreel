import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { LlmClient, RejectedEdit, TextEditResult } from '@shipreel/ai';
import { applyTextEdits } from '@shipreel/ai';
import type {
  BriefFlag,
  BriefStep,
  BriefVersion,
  HookPlatform,
  LlmCall,
  OutputFlag,
  ReferenceCapture,
  TextEdits,
} from '@shipreel/schema';
import {
  briefOf,
  parseBriefStep,
  previewBlockers,
  safeHookIndexes,
  toStepOutput,
  withBriefVersion,
} from '@shipreel/schema';

import type { KitOptions } from './args.js';

// Text edits and hook switches on a kit folder (T16): the 20 s preview and the results page change the kit's text
// here, and nothing else. Each change is a new version in steps/brief.json (P1: brief + scene text + edit distance);
// the calls it made (the P3 translation) join the brief step's calls, so the kit's cost record keeps them. The web
// job and the kit runner share this path (P2).

/** What a text edit or a hook switch needs of the kit. */
export type KitTextOptions = Pick<KitOptions, 'outDir' | 'kitId' | 'competitorUrls' | 'selection'>;

export interface KitTextDeps {
  readonly client: LlmClient;
  readonly now: () => Date;
}

/** The saved brief step of a kit folder, with the calls and creation time of its envelope. */
export async function readBriefStep(
  outDir: string,
): Promise<{ step: BriefStep; calls: LlmCall[]; createdAt: string }> {
  const path = join(outDir, 'steps', 'brief.json');
  const envelope = JSON.parse(await readFile(path, 'utf8')) as {
    createdAt: string;
    data: unknown;
    usage?: { llmCalls?: LlmCall[] };
  };
  return {
    step: parseBriefStep(envelope.data, envelope.createdAt),
    calls: envelope.usage?.llmCalls ?? [],
    createdAt: envelope.createdAt,
  };
}

async function writeBriefStep(
  options: KitTextOptions,
  step: BriefStep,
  calls: readonly LlmCall[],
  createdAt: string,
): Promise<void> {
  const envelope = toStepOutput({
    step: 'brief',
    kitId: options.kitId,
    createdAt,
    data: step,
    llmCalls: calls,
  });
  await writeFile(
    join(options.outDir, 'steps', 'brief.json'),
    `${JSON.stringify(envelope, null, 2)}\n`,
  );
}

/** The text an edit's distance is measured from: the latest generated version (P4). */
export function generatedVersion(step: BriefStep): BriefVersion | undefined {
  return [...step.versions].reverse().find((version) => version.source === 'generated');
}

export interface TextEditOutcome {
  /** The kit's text after the edit: a new version when anything changed. */
  readonly step: BriefStep;
  readonly changed: boolean;
  readonly rejected: readonly RejectedEdit[];
  /** Open rule 1 or 2 flags in the preview's fields: Render now stays disabled while any is left (D35). */
  readonly blockers: readonly (BriefFlag | OutputFlag)[];
  /** LLM calls the edit made: one LLM_MODEL_CHEAP translation for a primary edit of a multi-locale kit (P3). */
  readonly calls: readonly LlmCall[];
}

/** A text edit worked out on a kit folder and not saved yet (T44: `pnpm cli edit` refuses before it saves). */
export interface PlannedTextEdit {
  readonly saved: {
    readonly step: BriefStep;
    readonly calls: LlmCall[];
    readonly createdAt: string;
  };
  readonly result: TextEditResult;
  /** The P3 translation, if the edit made one. */
  readonly calls: readonly LlmCall[];
}

/**
 * Works out a text edit on a kit folder (limits, guardrails, the typed numbers as facts, the P3 translation, the edit
 * distance) without saving it.
 */
export async function planKitTextEdit(
  options: KitTextOptions,
  edits: TextEdits,
  deps: Pick<KitTextDeps, 'client'>,
): Promise<PlannedTextEdit> {
  const saved = await readBriefStep(options.outDir);
  const step = saved.step;
  const brief = briefOf(step);
  const original = generatedVersion(step) ?? step.versions[0];
  const ingest = await readFile(join(options.outDir, 'steps', 'ingest.upload.json'), 'utf8').then(
    (raw) => (JSON.parse(raw) as { data: { reference?: ReferenceCapture } }).data,
    () => undefined,
  );
  const referenceText = ingest?.reference?.status === 'ok' ? ingest.reference.text : undefined;
  const result = await applyTextEdits(
    {
      brief,
      ...(step.sceneText === undefined ? {} : { sceneText: step.sceneText }),
      original:
        original === undefined
          ? { brief }
          : {
              brief: original.brief,
              ...(original.sceneText === undefined ? {} : { sceneText: original.sceneText }),
            },
      edits,
      locales: step.sceneText?.locales ?? options.selection.locales,
      ...(options.competitorUrls.length === 0 ? {} : { competitorUrls: options.competitorUrls }),
      ...(referenceText === undefined ? {} : { referenceText }),
    },
    { client: deps.client },
  );
  return { saved, result: result.data, calls: result.calls };
}

/** Saves a planned text edit as a new brief version when anything changed (P1), keeping the brief step's calls (B3). */
export async function saveKitTextEdit(
  options: KitTextOptions,
  plan: PlannedTextEdit,
  deps: Pick<KitTextDeps, 'now'>,
  source: 'preview' | 'results',
): Promise<TextEditOutcome> {
  const { saved, result: data, calls } = plan;
  const step = saved.step;
  if (!data.changed) {
    return {
      step,
      changed: false,
      rejected: data.rejected,
      blockers: previewBlockers(briefOf(step), step.sceneText),
      calls,
    };
  }
  const next = withBriefVersion(step, {
    version: step.version + 1,
    source,
    createdAt: deps.now().toISOString(),
    brief: data.brief,
    ...(data.sceneText === undefined ? {} : { sceneText: data.sceneText }),
    editDistance: data.editDistance,
  });
  await writeBriefStep(options, next, [...saved.calls, ...calls], saved.createdAt);
  return {
    step: next,
    changed: true,
    rejected: data.rejected,
    blockers: previewBlockers(data.brief, data.sceneText),
    calls,
  };
}

/**
 * Applies a text edit to a kit folder (the 20 s preview, or the results page's Apply): limits, guardrails, the typed
 * numbers as facts, the P3 translation, and the edit distance; saves a new brief version when anything changed.
 */
export async function editKitText(
  options: KitTextOptions,
  edits: TextEdits,
  deps: KitTextDeps,
  source: 'preview' | 'results',
): Promise<TextEditOutcome> {
  return saveKitTextEdit(options, await planKitTextEdit(options, edits, deps), deps, source);
}

/**
 * Switches a platform's hook (the results page's Posts tab, PRD F-4): only a hook without a rule 1 or 2 flag can be
 * chosen (D35). Saves a new brief version; the post is then re-written by one `copy` call for that platform.
 */
export async function switchHook(
  options: KitTextOptions,
  platform: HookPlatform,
  index: number,
  deps: Pick<KitTextDeps, 'now'>,
): Promise<BriefStep> {
  const saved = await readBriefStep(options.outDir);
  const brief = briefOf(saved.step);
  const set = brief.hooks[platform];
  if (set === undefined || !safeHookIndexes(brief, platform).includes(index)) {
    throw new Error(`hook ${String(index + 1)} of ${platform} cannot be chosen`);
  }
  const next = withBriefVersion(saved.step, {
    version: saved.step.version + 1,
    source: 'hook',
    createdAt: deps.now().toISOString(),
    brief: { ...brief, hooks: { ...brief.hooks, [platform]: { ...set, chosen: index } } },
    ...(saved.step.sceneText === undefined ? {} : { sceneText: saved.step.sceneText }),
    editDistance: saved.step.editDistance,
  });
  await writeBriefStep(options, next, saved.calls, saved.createdAt);
  return next;
}
