import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import type { LlmClient, RejectedEdit } from '@shipreel/ai';
import type { RenderKitDeps, TemplateName } from '@shipreel/compositions';
import { templateName, transitionsOf } from '@shipreel/compositions';
import type { MediaTools } from '@shipreel/media';
import type {
  BriefFlag,
  BriefStep,
  HookPlatform,
  Intent,
  LlmCall,
  Locale,
  OutputFlag,
  SceneKind,
  TextEdits,
  TransitionLevel,
} from '@shipreel/schema';
import {
  briefOf,
  chosenHookIndex,
  HookPlatformSchema,
  IntentSchema,
  measureClaim,
  previewBlockers,
  readingLength,
  RenderedFileSchema,
  safeHookIndexes,
  StoryboardSchema,
} from '@shipreel/schema';
import { z } from 'zod';

import type { Brain, EditOptions, KitOptions } from './args.js';
import { loadKitArgs } from './kit-args.js';
import type { KeyStill, KitDeps, KitFile, KitReport } from './kit.js';
import { KitStop, rerenderOptions, resolveIntent, runKit } from './kit.js';
import type { KitTextOptions } from './text-edits.js';
import { planKitTextEdit, readBriefStep, saveKitTextEdit, switchHook } from './text-edits.js';

// `pnpm cli edit` (T44, BACKLOG I18; PRD F-4, F-5, ARCHITECTURE §5): the results page's text edit and hook switch for a
// kit folder, with the same rules. The claim, the CTA and each scene's line in the primary locale can change: a line
// over its limit, or emptied where it may not be, is refused with the limit; the guardrails run on the new line, where
// a number the user typed counts as a fact (T16.1) and a comparison or competitor name is refused (D36: the CLI has no
// preview to pause on); nothing is saved then. An accepted edit is a new version of steps/brief.json with its edit
// distance; in a multi-locale kit it is carried into the other locales by one translation call through the chosen brain
// (P3). The storyboard is then rebuilt in code and the videos, carousel, cards and GIF render again (files whose inputs
// did not change are reused); no post is rewritten. A hook switch saves a version too and writes that platform's post
// again with one `copy` call. The kit's own arguments come from `kit-args.json`. Running the same edit again finishes
// one that stopped (exit 5 or a failure): the text is already saved, so only what is out of date runs.

/** One line `--claim`, `--cta` or `--caption` can change, as it reads now. */
export interface EditableLine {
  /** `claim`, `cta` or `caption` (a scene's line, by `sceneId`). */
  readonly field: 'claim' | 'cta' | 'caption';
  readonly sceneId: string | null;
  readonly sceneKind: SceneKind | null;
  readonly locale: Locale;
  readonly text: string;
  /** Characters (spaces not counted) the line may hold: its scene's reading budget. Null: no scene shows it. */
  readonly limit: number | null;
}

/** A platform's hooks: the post opens with `chosen` (1–3); a hook with a red flag is never used. */
export interface HookLine {
  readonly platform: HookPlatform;
  readonly chosen: number | null;
  readonly options: readonly { readonly n: number; readonly text: string; readonly red: boolean }[];
}

export interface EditReport {
  readonly kitDir: string;
  readonly brain: Brain;
  /** The kit text's version after the edit. */
  readonly briefVersion: number;
  /** Whether the edit saved a new version (false: the kit already read so, or nothing was asked). */
  readonly changed: boolean;
  readonly editDistance: number;
  readonly lines: readonly EditableLine[];
  readonly hooks: readonly HookLine[];
  /** The kit runs the edit made: the re-render after a text edit, the post after a hook switch. */
  readonly runs: readonly KitReport[];
  /** The edit's own calls (the P3 translation). */
  readonly calls: readonly LlmCall[];
  /** Flags of the kit's text after the edit, and of the post written again. */
  readonly flags: readonly (BriefFlag | OutputFlag)[];
  readonly files: readonly KitFile[];
  /** Key stills cut again after a text edit's re-render (the kit made with `--stills`), and their contact sheet. */
  readonly keyStills: readonly KeyStill[];
  readonly contactSheet?: string;
  readonly usd: number;
  readonly llmCalls: number;
  readonly wallSeconds: number;
}

export interface EditDeps {
  /** The client for the brain the edit uses (the kit's own unless `--brain`). */
  readonly clientFor: (brain: Brain) => LlmClient;
  readonly mockLlm: (brain: Brain) => boolean;
  readonly render: RenderKitDeps;
  readonly tools: MediaTools;
  readonly now: () => Date;
  readonly log: (line: string) => void;
}

/** An edit the preview's rules do not take: over a limit, emptied, no such line or hook. Exit 2, nothing saved. */
export class EditRejected extends KitStop {
  readonly rejected: readonly RejectedEdit[];

  constructor(message: string, rejected: readonly RejectedEdit[] = []) {
    super(message, 2);
    this.rejected = rejected;
  }
}

const hasEdit = (options: EditOptions): boolean =>
  options.claim !== undefined ||
  options.cta !== undefined ||
  options.captions.length > 0 ||
  options.hooks.length > 0;

/** The text edits of the arguments, for the primary locale. */
function textEditsOf(options: EditOptions, primary: Locale): TextEdits | undefined {
  if (options.claim === undefined && options.cta === undefined && options.captions.length === 0) {
    return undefined;
  }
  return {
    ...(options.claim === undefined ? {} : { claim: options.claim }),
    ...(options.cta === undefined ? {} : { cta: options.cta }),
    ...(options.captions.length === 0
      ? {}
      : {
          scenes: Object.fromEntries(
            options.captions.map(({ sceneId, text }) => [
              sceneId,
              { captions: { [primary]: text } },
            ]),
          ),
        }),
  };
}

/** The kit's editable lines in the primary locale. */
export function editableLines(step: BriefStep, primary: Locale): EditableLine[] {
  const brief = briefOf(step);
  const scenes = step.sceneText?.scenes ?? [];
  const limitOf = (kind: 'claim' | 'cta'): number | null =>
    scenes.find((scene) => scene.kind === kind)?.limits.captions?.[primary] ?? null;
  const sceneOf = (kind: 'claim' | 'cta') => scenes.find((scene) => scene.kind === kind);
  const bound = (field: 'claim' | 'cta', text: string): EditableLine => ({
    field,
    sceneId: sceneOf(field)?.id ?? null,
    sceneKind: sceneOf(field)?.kind ?? null,
    locale: primary,
    text,
    limit: limitOf(field),
  });
  return [
    bound('claim', brief.claim),
    bound('cta', brief.cta.label),
    ...scenes
      .filter((scene) => scene.kind !== 'claim' && scene.kind !== 'cta')
      .flatMap((scene): EditableLine[] => {
        const limit = scene.limits.captions?.[primary];
        return limit === undefined
          ? []
          : [
              {
                field: 'caption',
                sceneId: scene.id,
                sceneKind: scene.kind,
                locale: primary,
                text: scene.captions[primary] ?? '',
                limit,
              },
            ];
      }),
  ];
}

/** Each hook platform's options, 1-based, with the one its post opens with. */
export function hookLines(step: BriefStep): HookLine[] {
  const brief = briefOf(step);
  return HookPlatformSchema.options.flatMap((platform): HookLine[] => {
    const set = brief.hooks[platform];
    if (set === undefined) {
      return [];
    }
    const safe = safeHookIndexes(brief, platform);
    const chosen = chosenHookIndex(brief, platform);
    return [
      {
        platform,
        chosen: chosen === undefined ? null : chosen + 1,
        options: set.options.map((text, index) => ({
          n: index + 1,
          text,
          red: !safe.includes(index),
        })),
      },
    ];
  });
}

/** What each argument asks to change, keyed as `applyTextEdits` names fields: a claim or CTA scene's line is that text. */
function askedFields(
  options: EditOptions,
  step: BriefStep,
): Map<string, { readonly flag: string; readonly text: string; readonly sceneId?: string }> {
  const kinds = new Map((step.sceneText?.scenes ?? []).map((scene) => [scene.id, scene.kind]));
  const asked = new Map<string, { flag: string; text: string; sceneId?: string }>();
  if (options.claim !== undefined) {
    asked.set('claim', { flag: '--claim', text: options.claim });
  }
  if (options.cta !== undefined) {
    asked.set('cta', { flag: '--cta', text: options.cta });
  }
  for (const { sceneId, text } of options.captions) {
    const kind = kinds.get(sceneId);
    const key = kind === 'claim' || kind === 'cta' ? kind : `scenes.${sceneId}.captions`;
    if (asked.has(key)) {
      throw new EditRejected(
        `--caption ${sceneId} is the ${key}'s scene: change the ${key} once, with --${key} or with --caption`,
      );
    }
    asked.set(key, { flag: `--caption ${sceneId}`, text, sceneId });
  }
  return asked;
}

/** What a refused field breaks, in the words of the argument that asked for it. */
function rejectionLine(
  rejected: RejectedEdit,
  asked: { readonly flag: string; readonly text: string; readonly sceneId?: string } | undefined,
  sceneIds: readonly string[],
): string {
  const flag = asked?.flag ?? rejected.field;
  const text = (asked?.text ?? '').trim();
  switch (rejected.reason) {
    case 'empty':
      return `${flag}: this line cannot be emptied (only a showcase line or a subtitle can)`;
    case 'not_editable':
      return `${flag}: the kit has no scene "${asked?.sceneId ?? ''}" with an editable line; its scenes are ${sceneIds.join(', ') || '(none: a kit without video has no scene lines)'}`;
    case 'over_limit': {
      if (rejected.field === 'claim') {
        const measure = measureClaim(text);
        if (measure.count > measure.limit) {
          const unit = measure.script === 'cjk' ? 'characters' : 'words';
          return `${flag}: "${text}" is ${String(measure.count)} ${unit}; a claim has at most ${String(measure.limit)} ${unit} (PRD F-4)`;
        }
      }
      return `${flag}: "${text}" is ${String(readingLength(text))} characters (spaces not counted); its scene's limit is ${String(rejected.limit ?? 0)}, what a viewer can read in the scene's time`;
    }
    case 'translation_over_limit':
      return `${flag}: its ${rejected.locale} translation came out over that line's limit of ${String(rejected.limit ?? 0)} characters; write a shorter line`;
  }
}

const sameFlag = (a: BriefFlag | OutputFlag, b: BriefFlag | OutputFlag): boolean =>
  a.field === b.field && a.text === b.text && a.reason === b.reason;

async function readJson(path: string): Promise<unknown> {
  try {
    return (JSON.parse(await readFile(path, 'utf8')) as { data?: unknown }).data;
  } catch {
    return undefined;
  }
}

/** What the kit's re-runs need of its folder: the router's answer, the saved storyboard's transitions, the GIF. */
async function kitState(
  kitDir: string,
): Promise<{ intent?: Intent; transitions?: TransitionLevel; gif?: string }> {
  const steps = join(kitDir, 'steps');
  const intent = IntentSchema.safeParse(await readJson(join(steps, 'intent.json')));
  const board = StoryboardSchema.safeParse(
    ((await readJson(join(steps, 'storyboard.json'))) as { storyboard?: unknown } | undefined)
      ?.storyboard,
  );
  const derived = z
    .array(RenderedFileSchema)
    .safeParse(await readJson(join(steps, 'media.derive.json')));
  const gif = derived.success ? derived.data.find((file) => file.kind === 'gif') : undefined;
  return {
    ...(intent.success ? { intent: intent.data } : {}),
    ...(board.success ? { transitions: transitionsOf(board.data) } : {}),
    ...(gif === undefined ? {} : { gif: basename(gif.path) }),
  };
}

/** The LLM calls and USD a kit run made itself (reused steps carry the calls of the run that made them). */
function freshCost(report: KitReport): { calls: number; usd: number } {
  let calls = 0;
  let usd = 0;
  for (const [name, totals] of Object.entries(report.cost.llm.byStep)) {
    if (report.cost.steps[name]?.reused !== true) {
      calls += totals.calls;
      usd += totals.usd;
    }
  }
  return { calls, usd };
}

export async function runEdit(options: EditOptions, deps: EditDeps): Promise<EditReport> {
  const started = performance.now();
  const { log } = deps;
  const kit: KitOptions = await loadKitArgs(options.kitDir);
  const brain: Brain = options.brain ?? kit.brain ?? 'openrouter';
  let saved: BriefStep;
  try {
    saved = (await readBriefStep(options.kitDir)).step;
  } catch {
    throw new KitStop(
      `${join(options.kitDir, 'steps', 'brief.json')} is missing or broken: finish the kit first (its continue command, or the kit command with --from brief)`,
      2,
    );
  }
  const state = await kitState(options.kitDir);
  const selection = resolveIntent(
    kit,
    kit.intent === undefined ? undefined : state.intent,
  ).selection;
  const primary = saved.sceneText?.locales[0] ?? selection.locales[0] ?? 'en';
  const textOptions: KitTextOptions = {
    outDir: options.kitDir,
    kitId: kit.kitId,
    competitorUrls: kit.competitorUrls,
    selection,
  };
  const report = (
    step: BriefStep,
    changed: boolean,
    runs: readonly KitReport[],
    calls: readonly LlmCall[],
  ): EditReport => {
    const text = runs.find((run) => run.storyboard !== undefined);
    const posts = runs.filter((run) => run !== text);
    const files = new Map<string, KitFile>();
    for (const file of runs.flatMap((run) => run.deliverables)) {
      files.set(file.path, file);
    }
    const costs = runs.map(freshCost);
    return {
      kitDir: options.kitDir,
      brain,
      briefVersion: step.version,
      changed,
      editDistance: step.editDistance,
      lines: editableLines(step, primary),
      hooks: hookLines(step),
      runs,
      calls,
      // The lines the kit uses: the claim, the CTA, the scene text, a post written again. A flagged hook is never used
      // (D35); `hooks[].options[].red` shows it.
      flags: [
        ...briefOf(step).flags.filter(
          (flag) => flag.field === 'claim' || flag.field === 'cta.label',
        ),
        ...(text?.flags ?? step.sceneText?.flags ?? []),
        ...posts.flatMap((run) => run.flags),
      ],
      files: [...files.values()],
      keyStills: text?.keyStills ?? [],
      ...(text?.contactSheet === undefined ? {} : { contactSheet: text.contactSheet }),
      usd:
        Math.round(
          (costs.reduce((sum, cost) => sum + cost.usd, 0) +
            calls.reduce((sum, call) => sum + call.costUsd, 0)) *
            1e6,
        ) / 1e6,
      llmCalls: costs.reduce((sum, cost) => sum + cost.calls, 0) + calls.length,
      wallSeconds: (performance.now() - started) / 1000,
    };
  };
  if (!hasEdit(options)) {
    return report(saved, false, [], []);
  }

  // Hooks first, against the kit as it is: a hook that cannot be chosen stops the edit before anything is saved.
  const brief = briefOf(saved);
  for (const { platform, option } of options.hooks) {
    const set = brief.hooks[platform];
    if (set === undefined) {
      const has = HookPlatformSchema.options.filter((name) => brief.hooks[name] !== undefined);
      throw new EditRejected(
        `--hook ${platform}: this kit has no ${platform} post; its posts with hooks are ${has.join(', ') || '(none)'}`,
      );
    }
    if (!safeHookIndexes(brief, platform).includes(option - 1)) {
      const safe = safeHookIndexes(brief, platform).map((index) => String(index + 1));
      throw new EditRejected(
        `--hook ${platform}=${String(option)}: that hook has a red flag (an unbacked number or comparison, or a competitor name), so it is never used (PRD F-4, D35); the hooks that can be chosen: ${safe.join(', ') || '(none)'}`,
      );
    }
  }

  const asked = askedFields(options, saved);
  const client = deps.clientFor(brain);
  let step = saved;
  let changed = false;
  const calls: LlmCall[] = [];
  const edits = textEditsOf(options, primary);
  if (edits !== undefined) {
    const plan = await planKitTextEdit(textOptions, edits, { client });
    calls.push(...plan.calls);
    if (plan.result.rejected.length > 0) {
      const ids = (saved.sceneText?.scenes ?? []).map((scene) => scene.id);
      const lines = plan.result.rejected.map((rejected) =>
        rejectionLine(rejected, asked.get(rejected.field), ids),
      );
      throw new EditRejected(
        [
          `Refused, nothing saved (PRD F-5: the preview's limits):`,
          ...lines.map((line) => `  ${line}`),
        ].join('\n'),
        plan.result.rejected,
      );
    }
    // D36: the CLI has no preview to pause on, so a red flag the edit adds (a comparison, a competitor name, a number
    // the line already held) refuses it. A number the user typed is backed (T16.1).
    const before = previewBlockers(briefOf(saved), saved.sceneText);
    const added = previewBlockers(plan.result.brief, plan.result.sceneText).filter(
      (flag) => !before.some((old) => sameFlag(old, flag)),
    );
    if (added.length > 0) {
      throw new KitStop(
        [
          `Refused, nothing saved: the new text has ${String(added.length)} red flag(s) (PRD principle 4).`,
          ...added.map((flag) => `  ${flag.field}: "${flag.text}" (${flag.reason})`),
          "A number typed in the edit counts as the user's own; a comparison counts only as the notes word it, and a competitor is never named. Reword the line.",
        ].join('\n'),
        3,
        added,
      );
    }
    const outcome = await saveKitTextEdit(textOptions, plan, deps, 'results');
    step = outcome.step;
    changed = outcome.changed;
    log(
      outcome.changed
        ? `Saved as version ${String(step.version)} of steps/brief.json (edit distance ${step.editDistance.toFixed(4)}${plan.calls.length > 0 ? `, ${String(plan.calls.length)} translation call` : ''}).`
        : `The text already reads so (version ${String(step.version)}); bringing the outputs up to date.`,
    );
  }
  const switched: Partial<Record<HookPlatform, number>> = {};
  for (const { platform, option } of options.hooks) {
    const index = option - 1;
    if (chosenHookIndex(briefOf(step), platform) !== index) {
      step = await switchHook(textOptions, platform, index, deps);
      changed = true;
      log(
        `The ${platform} post now opens with hook ${String(option)} (version ${String(step.version)}).`,
      );
    }
    switched[platform] = index;
  }

  // Only what the edit changes runs again (ARCHITECTURE §5): the outputs that show the text, then the switched posts.
  const kitDeps: KitDeps = {
    client,
    mockLlm: deps.mockLlm(brain),
    brain,
    render: deps.render,
    tools: deps.tools,
    confirm: () => Promise.reject(new KitStop('an edit asks no confirmation', 2)),
    log,
    now: deps.now,
  };
  const template: TemplateName =
    step.sceneText === undefined
      ? (kit.template ?? 'feature-drop')
      : templateName(step.sceneText.templateId);
  const previous = {
    selection,
    template,
    mode: kit.mode,
    brief: briefOf(step),
    ...(state.intent === undefined ? {} : { intent: state.intent }),
    ...(state.transitions === undefined ? {} : { transitions: state.transitions }),
    files: state.gif === undefined ? [] : [state.gif],
  };
  const base: KitOptions = { ...kit, brain, record: false, json: options.json };
  const runs: KitReport[] = [];
  if (edits !== undefined) {
    if (step.sceneText === undefined) {
      log(
        '  This kit has no video or carousel: the new text is saved; no file shows it until the posts are written again.',
      );
    } else {
      // The results page renders the stills first and the videos in the background (two runs); here one run does both.
      const phased = rerenderOptions(base, previous, { text: edits }, 'text');
      runs.push(
        await runKit(
          {
            ...phased,
            selection: { ...phased.selection, videoRatios: [...selection.videoRatios] },
          },
          kitDeps,
        ),
      );
    }
  }
  if (Object.keys(switched).length > 0) {
    const phased = rerenderOptions(base, previous, { hooks: switched }, 'copy');
    const rest: KitOptions = { ...phased };
    delete (rest as { stills?: unknown }).stills;
    runs.push(await runKit(rest, kitDeps));
  }
  return report(step, changed, runs, calls);
}
