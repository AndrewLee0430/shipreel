import { access, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import type {
  Brief,
  BrandKit,
  Frame,
  Intent,
  LaunchAngles,
  LlmCall,
  Locale,
  OutputFlag,
  OutputSelection,
  ProductUnderstanding,
  Ratio,
  ReferenceCapture,
  RenderedFile,
  SceneText,
  Storyboard,
  TextOutput,
  UrlCapture,
} from '@shipreel/schema';
import { briefOf, parseBriefStep } from '@shipreel/schema';

// What one case produced, read back from its kit folder (steps/*.json, cost.json and the eval's own files). The same
// loader reads eval run outputs and kits made by the CLI or the web app (an imported run such as "v1.1.0").

/** A key still the eval rendered for a video ratio (EVALS §3 item 5: stills, not full videos). */
export interface EvalStill {
  readonly ratio: Ratio;
  readonly locale: Locale;
  readonly sceneId: string;
  readonly frame: number;
  /** Absolute path. */
  readonly path: string;
}

/** `eval.json`, written by the runner next to the kit: what the case asked for and what the run rendered. */
export interface EvalRecord {
  /** The case's selection with the locale the kit used. */
  readonly expected: OutputSelection;
  /** Video ratios rendered as full videos (`--videos`); the others have key stills only. */
  readonly videoRatios: readonly Ratio[];
  readonly stills: readonly EvalStill[];
  /** A step failed: the message, and the checks that need its output report n/a. */
  readonly error?: string;
}

export interface IngestOutput {
  readonly assets: readonly {
    readonly id: string;
    readonly kind: 'recording' | 'screenshot';
    readonly path: string;
    readonly width: number;
    readonly height: number;
    readonly durationMs: number;
  }[];
  readonly frames: readonly Frame[];
  readonly brandKit: BrandKit;
  readonly capture?: UrlCapture;
  readonly reference?: ReferenceCapture;
  readonly pageText?: string;
}

export interface KitArtifacts {
  readonly dir: string;
  readonly intent?: Intent;
  readonly ingest?: IngestOutput;
  readonly understanding?: ProductUnderstanding;
  readonly brief?: Brief;
  /** The scene text of the current brief version (T16); absent for text-only kits and kits from before T16. */
  readonly sceneText?: SceneText;
  readonly storyboard?: Storyboard;
  /** Guardrail flags on the storyboard text: the storyboard step's, else the scene text's. */
  readonly storyboardFlags: readonly OutputFlag[];
  readonly copy?: {
    readonly outputs: readonly TextOutput[];
    readonly flags: readonly OutputFlag[];
  };
  readonly angles?: LaunchAngles;
  readonly rendered: readonly RenderedFile[];
  /** The selection the kit ran with (cost.json); for eval runs the videos are left out unless `--videos`. */
  readonly selection?: OutputSelection;
  readonly template?: string;
  readonly eval?: EvalRecord;
  /** LLM calls per step, from the step files. */
  readonly calls: Readonly<Record<string, readonly LlmCall[]>>;
}

interface StepEnvelope {
  readonly data: unknown;
  readonly usage?: { readonly llmCalls?: readonly LlmCall[] };
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

/** Reads a kit folder; missing files leave their fields undefined (a check then reports n/a). */
export async function loadArtifacts(dir: string): Promise<KitArtifacts> {
  const calls: Record<string, readonly LlmCall[]> = {};
  const step = async (name: string): Promise<unknown> => {
    const envelope = (await readJson(join(dir, 'steps', `${name}.json`))) as
      StepEnvelope | undefined;
    if (envelope === undefined) {
      return undefined;
    }
    calls[name] = envelope.usage?.llmCalls ?? [];
    return envelope.data;
  };
  const [intent, ingest, understanding, brief, board, copy, angles, render, derive] =
    await Promise.all([
      step('intent'),
      step('ingest.upload'),
      step('analyze'),
      step('brief'),
      step('storyboard'),
      step('copy'),
      step('angles'),
      step('render'),
      step('media.derive'),
    ]);
  const cost = (await readJson(join(dir, 'cost.json'))) as
    { selection?: OutputSelection; template?: string } | undefined;
  const evalRecord = (await readJson(join(dir, 'eval.json'))) as EvalRecord | undefined;
  const storyboard = board as { storyboard?: Storyboard; flags?: OutputFlag[] } | undefined;
  // brief.json holds the current brief at its top level, its scene text and every version (T16); older kits a Brief.
  const briefStep =
    brief === undefined ? undefined : parseBriefStep(brief, new Date(0).toISOString());
  // A kit copied into a run folder (`pnpm eval import`) keeps the paths of where it was made; prefer the copy.
  const rendered: RenderedFile[] = [];
  for (const file of [
    ...((render as RenderedFile[] | undefined) ?? []),
    ...((derive as RenderedFile[] | undefined) ?? []),
  ]) {
    const local = join(dir, basename(file.path));
    const copied = await access(local).then(
      () => true,
      () => false,
    );
    rendered.push(copied ? { ...file, path: local } : file);
  }
  return {
    dir,
    ...(intent === undefined ? {} : { intent: intent as Intent }),
    ...(ingest === undefined ? {} : { ingest: ingest as IngestOutput }),
    ...(understanding === undefined
      ? {}
      : { understanding: understanding as ProductUnderstanding }),
    ...(briefStep === undefined ? {} : { brief: briefOf(briefStep) }),
    ...(briefStep?.sceneText === undefined ? {} : { sceneText: briefStep.sceneText }),
    ...(storyboard?.storyboard === undefined ? {} : { storyboard: storyboard.storyboard }),
    storyboardFlags: storyboard?.flags ?? briefStep?.sceneText?.flags ?? [],
    ...(copy === undefined ? {} : { copy: copy as KitArtifacts['copy'] & object }),
    ...(angles === undefined ? {} : { angles: angles as LaunchAngles }),
    rendered,
    ...(cost?.selection === undefined ? {} : { selection: cost.selection }),
    ...(cost?.template === undefined ? {} : { template: cost.template }),
    ...(evalRecord === undefined ? {} : { eval: evalRecord }),
    calls,
  };
}

/** One piece of text the kit shows or posts, with where it came from. */
export interface KitText {
  /** e.g. `brief.claim`, `storyboard.hook.en`, `copy.x.en`, `changelog.zh-TW`. */
  readonly source: string;
  readonly locale: Locale;
  readonly text: string;
  /** Q4: the outro subtitle marked as a tagline quoted from the user's own website. */
  readonly ownSite?: true;
}

/** The kit's primary locale: the brief's language. */
export function primaryLocale(kit: KitArtifacts): Locale {
  return kit.eval?.expected.locales[0] ?? kit.selection?.locales[0] ?? kit.intent?.locale ?? 'en';
}

/**
 * Every user-facing text of the kit: brief (claim, chosen hooks, CTA), captions per locale, posts, changelog,
 * newsletter. `subtitles` adds the storyboard's subtitle lines (changelog intro, chapter descriptions, outro tagline;
 * Q4, A01 only: the other checks and the judges keep their inputs).
 */
export function kitTexts(kit: KitArtifacts, options: { subtitles?: boolean } = {}): KitText[] {
  const texts: KitText[] = [];
  const primary = primaryLocale(kit);
  if (kit.brief !== undefined) {
    texts.push({ source: 'brief.claim', locale: primary, text: kit.brief.claim });
    texts.push({ source: 'brief.cta', locale: primary, text: kit.brief.cta.label });
    for (const [platform, hooks] of Object.entries(kit.brief.hooks)) {
      const chosen = hooks.options[hooks.chosen ?? 0];
      if (chosen !== undefined) {
        texts.push({ source: `brief.hook.${platform}`, locale: primary, text: chosen });
      }
    }
  }
  for (const scene of kit.storyboard?.scenes ?? []) {
    for (const [locale, caption] of Object.entries(scene.captions)) {
      texts.push({
        source: `storyboard.${scene.id}.${locale}`,
        locale: locale as Locale,
        text: caption,
      });
    }
    if (options.subtitles === true) {
      for (const [locale, subtitle] of Object.entries(scene.subtitle ?? {})) {
        texts.push({
          source: `storyboard.${scene.id}.subtitle.${locale}`,
          locale: locale as Locale,
          text: subtitle,
          ...(scene.subtitleSource === 'own-site' ? { ownSite: true as const } : {}),
        });
      }
    }
  }
  for (const output of kit.copy?.outputs ?? []) {
    if (output.kind === 'social') {
      texts.push({
        source: `copy.${output.platform}.${output.locale}`,
        locale: output.locale,
        text: output.text,
      });
    } else {
      texts.push({
        source: `${output.kind}.${output.locale}`,
        locale: output.locale,
        text: output.markdown,
      });
    }
  }
  return texts;
}

/** Every flag the kit raised (brief, captions, copy), for checking that a finding was flagged. */
export function kitFlags(kit: KitArtifacts): { reason: string; text: string }[] {
  return [
    ...(kit.brief?.flags ?? []),
    ...kit.storyboardFlags,
    ...(kit.copy?.flags ?? []),
    ...(kit.angles?.flags ?? []),
  ].map((flag) => ({ reason: flag.reason, text: flag.text }));
}
