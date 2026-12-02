import type {
  Locale,
  OutputFlag,
  SceneKind,
  SceneText,
  SceneTextField,
  Storyboard,
} from '@shipreel/schema';
import { isVerbatimIn } from '@shipreel/schema';

import { applyTextGuardrails } from '../guardrails/index.js';
import type { StoryboardInput } from './storyboard.js';
import { sceneGuardContext, sceneLengthFlags } from './storyboard.js';

// B9 (ARCHITECTURE v1.28 §9.3): a run that resumes from saved steps (`--from`) does not trust the flags in the files.
// The scene lines are checked again with the same guardrails the writer's text went through (rules 1, 2, 4, 5, 7), so
// a hand-edited number gets its flag back whatever the file says.

type Localized = Partial<Record<Locale, string>>;

interface SceneLines {
  readonly id: string;
  readonly kind: SceneKind;
  readonly captions: Localized;
  readonly subtitle?: Localized;
  readonly eyebrow?: Localized;
  readonly subtitleSource?: 'own-site';
}

/** What the scene-line guardrails read: the brief's facts, competitors, reference text, banned words, own site. */
export type SceneGuardInput = Pick<
  StoryboardInput,
  'brief' | 'competitorUrls' | 'referenceText' | 'bannedWords' | 'ownSiteText'
>;

/**
 * Guards every line of the scenes as `sceneText` does: captions, subtitles and eyebrows in every locale, except the
 * changelog intro's eyebrow (code text, "<brand> · CHANGELOG"). An outro subtitle marked as the own-site tagline counts
 * as backed only while it is still a verbatim quote of the captured site (PRD principle 4, v1.13).
 */
function guardLines<S extends SceneLines>(
  scenes: readonly S[],
  input: SceneGuardInput,
  changelog: boolean,
): { scenes: S[]; flags: OutputFlag[] } {
  const context = sceneGuardContext(input as StoryboardInput);
  const flags: OutputFlag[] = [];
  const guard = (scene: S, field: SceneTextField): Localized | undefined => {
    const texts = scene[field];
    if (texts === undefined) {
      return undefined;
    }
    const out: Localized = {};
    for (const [locale, text] of Object.entries(texts) as [Locale, string][]) {
      const quoted =
        scene.kind === 'cta' &&
        field === 'subtitle' &&
        scene.subtitleSource === 'own-site' &&
        input.ownSiteText !== undefined &&
        isVerbatimIn(text, input.ownSiteText);
      const checked = applyTextGuardrails(`scenes.${scene.id}.${field}.${locale}`, text, {
        ...context,
        ...(quoted ? { facts: [...context.facts, text] } : {}),
        locale,
      });
      out[locale] = checked.text;
      flags.push(...checked.flags.map((flag) => ({ output: 'storyboard', ...flag })));
    }
    return out;
  };
  const out = scenes.map((scene) => {
    const eyebrow = changelog && scene.id === 'intro' ? scene.eyebrow : guard(scene, 'eyebrow');
    const subtitle = guard(scene, 'subtitle');
    const captions = guard(scene, 'captions') ?? scene.captions;
    return {
      ...scene,
      captions,
      ...(eyebrow === undefined ? {} : { eyebrow }),
      ...(subtitle === undefined ? {} : { subtitle }),
    };
  });
  return { scenes: out, flags };
}

/** A saved scene text with its flags recomputed: the guardrail flags plus the `length` flags (guardrail 3). */
export function guardSceneText(text: SceneText, input: SceneGuardInput): SceneText {
  const guarded = guardLines(text.scenes, input, text.templateId === 'changelog');
  return {
    ...text,
    scenes: guarded.scenes,
    flags: [...guarded.flags, ...sceneLengthFlags(guarded.scenes)],
  };
}

/**
 * A saved storyboard's lines checked again. The storyboard holds no reading limits, so `length` flags are carried
 * from `saved` (they never stop a run); every other flag is recomputed.
 */
export function guardStoryboardText(
  storyboard: Storyboard,
  saved: readonly OutputFlag[],
  input: SceneGuardInput,
): { storyboard: Storyboard; flags: OutputFlag[] } {
  const guarded = guardLines(storyboard.scenes, input, storyboard.templateId === 'changelog');
  return {
    storyboard: { ...storyboard, scenes: guarded.scenes },
    flags: [...guarded.flags, ...saved.filter((flag) => flag.reason === 'length')],
  };
}
