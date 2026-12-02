import type {
  Brief,
  BriefFlag,
  LlmCall,
  Locale,
  OutputFlag,
  SceneText,
  SceneTextField,
  SceneTextScene,
  TextEdits,
} from '@shipreel/schema';
import {
  allowsEmpty,
  BriefSchema,
  LocaleSchema,
  measureClaim,
  readingLength,
} from '@shipreel/schema';
import { z } from 'zod';

import {
  addedNumbers,
  applyTextGuardrails,
  competitorTerms,
  findSimplifiedChinese,
} from '../guardrails/index.js';
import { LANGUAGE_NAMES, loadPrompt, renderPrompt } from '../prompts.js';
import type { StepConfig, StepResult } from './common.js';

// A text edit from the 20 s preview or the results page (T16; ARCHITECTURE §5 20 秒預覽, PRD F-5): the claim, the CTA
// and each scene's text. An edited field over its limit keeps its previous text; the claim, the CTA and a text card's
// main line cannot be emptied, other lines can (`allowsEmpty`, D36). The guardrails run again on every changed field;
// only the numbers the edit added count as user-provided facts (T16.1: a number the line already held keeps its flag).
// Scene count, order and lengths never change. In a multi-locale kit a primary-locale edit is carried into the other
// locales with one LLM_MODEL_CHEAP call (P3), the only LLM call a text edit makes; the translations pass the same
// checks as written text (each line's limit, the claim's PRD F-4 limit, guardrails 1, 2, 4, 5, 7). The edit distance
// from the generated text is measured on the primary locale (P4: per-field character Levenshtein, summed, over the
// original total length).

export const TRANSLATE_PROMPT_VERSION = 'v1';

export interface TextEditInput {
  readonly brief: Brief;
  /** Absent for text-only kits: only the claim and the CTA can change. */
  readonly sceneText?: SceneText;
  /** The text as generated (the latest generated version): the base of the edit distance. */
  readonly original: { readonly brief: Brief; readonly sceneText?: SceneText };
  readonly edits: TextEdits;
  /** OutputSelection.locales; the first is primary (the brief's language). */
  readonly locales: readonly Locale[];
  readonly competitorUrls?: readonly string[];
  readonly referenceText?: string;
  readonly bannedWords?: readonly string[];
}

/** An edited field left as it was. `field` is `claim`, `cta` or `scenes.<id>.<captions|subtitle|eyebrow>`. */
export interface RejectedEdit {
  readonly field: string;
  readonly locale: Locale;
  readonly reason: 'empty' | 'over_limit' | 'not_editable' | 'translation_over_limit';
  /** The limit it went over (characters without whitespace; words or characters for the claim). */
  readonly limit?: number;
}

export interface TextEditResult {
  readonly brief: Brief;
  readonly sceneText?: SceneText;
  /** Whether any field changed: a new brief version is due. */
  readonly changed: boolean;
  /** From the generated text, 0 = no edit (P4). */
  readonly editDistance: number;
  readonly rejected: readonly RejectedEdit[];
}

/** One field: the brief's claim or CTA label (both shown by their scenes too), or a scene text field. */
type Target =
  | { readonly kind: 'claim' }
  | { readonly kind: 'cta' }
  | { readonly kind: 'scene'; readonly id: string; readonly field: SceneTextField };

interface FieldEdit {
  readonly target: Target;
  readonly locale: Locale;
  /** Empty: the line is removed, in every locale. */
  readonly text: string;
}

const keyOf = (target: Target): string =>
  target.kind === 'scene' ? `scenes.${target.id}.${target.field}` : target.kind;

/** The scene that shows the claim or the CTA (feature-drop has both; the changelog only the CTA). */
const sceneOfKind = (
  text: SceneText | undefined,
  kind: 'claim' | 'cta',
): SceneTextScene | undefined => text?.scenes.find((scene) => scene.kind === kind);

/** Character Levenshtein distance (code points). */
export function levenshtein(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  let previous = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= y.length; j += 1) {
      current[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + (x[i - 1] === y[j - 1] ? 0 : 1),
      );
    }
    previous = current;
  }
  return previous[y.length] ?? 0;
}

/**
 * The primary-locale texts the preview shows, by field: the claim, the CTA and every editable scene field. An emptied
 * line counts as '' (it is still there to edit); a line that was never written is left out.
 */
function previewTexts(
  brief: Brief,
  text: SceneText | undefined,
  primary: Locale,
): Map<string, string> {
  const texts = new Map<string, string>([
    ['claim', brief.claim],
    ['cta', brief.cta.label],
  ]);
  for (const scene of text?.scenes ?? []) {
    for (const field of Object.keys(scene.limits) as SceneTextField[]) {
      // The claim and CTA scenes show the brief's own claim and CTA in the primary locale: counted once, above.
      if (field === 'captions' && (scene.kind === 'claim' || scene.kind === 'cta')) {
        continue;
      }
      texts.set(`scenes.${scene.id}.${field}`, scene[field]?.[primary] ?? '');
    }
  }
  return texts;
}

/**
 * Edit distance (P4): per-field character Levenshtein between the generated and the current primary-locale text,
 * summed, divided by the generated total length. An emptied line counts in full; fields the current text has no
 * scene for (text written again for another template) do not count.
 */
export function editDistance(
  original: { readonly brief: Brief; readonly sceneText?: SceneText },
  current: { readonly brief: Brief; readonly sceneText?: SceneText },
  primary: Locale,
): number {
  const before = previewTexts(original.brief, original.sceneText, primary);
  const after = previewTexts(current.brief, current.sceneText, primary);
  let distance = 0;
  let length = 0;
  for (const [key, text] of before) {
    const now = after.get(key);
    if (now === undefined) {
      continue;
    }
    distance += levenshtein(text, now);
    length += Array.from(text).length;
  }
  return length === 0 ? 0 : Math.round((distance / length) * 10_000) / 10_000;
}

interface TranslationRequest {
  readonly key: string;
  readonly text: string;
  /** The claim also keeps the PRD F-4 limit (15 characters / 10 words) in every locale. */
  readonly claim: boolean;
  readonly targets: readonly { readonly locale: Locale; readonly limit?: number }[];
}

/** Whether a translation breaks the checks written text passes: its line's limit, the claim's limit, rule 4. */
function translationProblem(
  request: TranslationRequest,
  target: TranslationRequest['targets'][number],
  text: string,
): string | undefined {
  const measure = measureClaim(text);
  if (target.limit !== undefined && readingLength(text) > target.limit) {
    return `the ${target.locale} text of "${request.key}" is ${String(readingLength(text))} characters long; at most ${String(target.limit)}`;
  }
  if (request.claim && measure.count > measure.limit) {
    return `the ${target.locale} claim is ${String(measure.count)} long; at most ${String(measure.limit)}`;
  }
  if (target.locale === 'zh-TW') {
    const simplified = findSimplifiedChinese(text);
    if (simplified.length > 0) {
      return `the zh-TW text of "${request.key}" uses Simplified characters (${simplified.map((finding) => finding.text).join('')}); use Traditional characters only`;
    }
  }
  return undefined;
}

/**
 * What the translate call returns: one entry per item and target locale. `strict` also asks again for a translation
 * over its limit or with Simplified characters (≤ 2 retries); the reply is then kept as it is and checked in code.
 */
function translationSchema(requests: readonly TranslationRequest[], strict: boolean) {
  return z
    .object({
      items: z.array(z.object({ key: z.string(), locale: LocaleSchema, text: z.string() })),
    })
    .transform((wire, ctx) => {
      const out = new Map<string, string>();
      for (const entry of wire.items) {
        const text = entry.text.trim();
        if (text !== '') {
          out.set(`${entry.key}|${entry.locale}`, text);
        }
      }
      for (const request of requests) {
        for (const target of request.targets) {
          const text = out.get(`${request.key}|${target.locale}`);
          const problem =
            text === undefined
              ? `missing the ${target.locale} text of "${request.key}"`
              : strict
                ? translationProblem(request, target, text)
                : undefined;
          if (problem !== undefined) {
            ctx.addIssue({ code: 'custom', message: problem, path: ['items'] });
          }
        }
      }
      return out;
    });
}

/**
 * The translate call's answer as a handoff request states it (`schemaName` translated_texts, T44: `pnpm cli edit` of a
 * multi-locale kit under `--brain agent`): its wire shape is the same for every edit; which keys and locales it must
 * hold, and their limits, are checked when the answer comes back.
 */
export function translatedTextsSchema() {
  return translationSchema([], true);
}

/** One LLM_MODEL_CHEAP call carrying the edited primary-locale texts into the other locales (P3). */
async function translate(
  requests: readonly TranslationRequest[],
  primary: Locale,
  config: StepConfig,
): Promise<{ texts: Map<string, string>; call: LlmCall }> {
  const system = renderPrompt(await loadPrompt('translate', TRANSLATE_PROMPT_VERSION), {
    source: LANGUAGE_NAMES[primary],
  });
  const items = requests
    .map(
      (request) =>
        `- key: ${request.key}\n  text: ${request.text}\n  into: ${request.targets
          .map(
            (target) =>
              `${target.locale} (${LANGUAGE_NAMES[target.locale]}${target.limit === undefined ? '' : `, at most ${String(target.limit)} characters`})`,
          )
          .join('; ')}`,
    )
    .join('\n');
  const result = await config.client.complete({
    task: 'translate',
    promptVersion: TRANSLATE_PROMPT_VERSION,
    role: 'cheap',
    system,
    user: [{ type: 'text', text: `Edited texts:\n${items}` }],
    schema: translationSchema(requests, true),
    fallback: translationSchema(requests, false),
    schemaName: 'translated_texts',
    maxTokens: 2000,
    fingerprint: { primary, requests },
  });
  return { texts: result.data, call: result.call };
}

/** Applies a text edit (T16); see the header. `config` is needed only for a multi-locale kit (P3). */
export async function applyTextEdits(
  input: TextEditInput,
  config?: StepConfig,
): Promise<StepResult<TextEditResult>> {
  const primary = input.locales[0];
  if (primary === undefined) {
    throw new Error('at least one locale is required');
  }
  const others = input.locales.slice(1);
  const rejected: RejectedEdit[] = [];
  const reject = (edit: FieldEdit, reason: RejectedEdit['reason'], limit?: number): void => {
    rejected.push({
      field: keyOf(edit.target),
      locale: edit.locale,
      reason,
      ...(limit === undefined ? {} : { limit }),
    });
  };
  const scenes = new Map((input.sceneText?.scenes ?? []).map((scene) => [scene.id, scene]));
  const claimScene = sceneOfKind(input.sceneText, 'claim');
  const ctaScene = sceneOfKind(input.sceneText, 'cta');
  const currentOf = (target: Target, locale: Locale): string | undefined =>
    target.kind === 'claim'
      ? locale === primary
        ? input.brief.claim
        : undefined
      : target.kind === 'cta'
        ? locale === primary
          ? input.brief.cta.label
          : undefined
        : scenes.get(target.id)?.[target.field]?.[locale];

  // 1. The edits, by field and locale. A primary edit of the claim or CTA scene's main line is the claim or the CTA.
  const requested: FieldEdit[] = [];
  if (input.edits.claim !== undefined) {
    requested.push({ target: { kind: 'claim' }, locale: primary, text: input.edits.claim });
  }
  if (input.edits.cta !== undefined) {
    requested.push({ target: { kind: 'cta' }, locale: primary, text: input.edits.cta });
  }
  for (const [id, fields] of Object.entries(input.edits.scenes ?? {})) {
    for (const [field, byLocale] of Object.entries(fields) as [
      SceneTextField,
      Partial<Record<Locale, string>>,
    ][]) {
      for (const [locale, text] of Object.entries(byLocale) as [Locale, string][]) {
        const kind = scenes.get(id)?.kind;
        const bound =
          field === 'captions' && locale === primary && (kind === 'claim' || kind === 'cta')
            ? kind
            : undefined;
        requested.push({
          target: bound === undefined ? { kind: 'scene', id, field } : { kind: bound },
          locale,
          text,
        });
      }
    }
  }

  // 2. Limits: a field over its limit keeps its text; only lines `allowsEmpty` names may be emptied (D36). Unchanged
  // fields are not edits.
  const accepted: FieldEdit[] = [];
  for (const edit of requested) {
    const text = edit.text.trim();
    const { target, locale } = edit;
    if (target.kind === 'scene') {
      const scene = scenes.get(target.id);
      const limit = scene?.limits[target.field]?.[locale];
      if (scene === undefined || limit === undefined) {
        reject(edit, 'not_editable');
        continue;
      }
      if (text === '' && !allowsEmpty(scene.kind, target.field)) {
        reject(edit, 'empty');
        continue;
      }
      if (readingLength(text) > limit) {
        reject(edit, 'over_limit', limit);
        continue;
      }
    } else {
      if (text === '') {
        reject(edit, 'empty');
        continue;
      }
      if (target.kind === 'claim') {
        const measure = measureClaim(text);
        if (measure.count > measure.limit) {
          reject(edit, 'over_limit', measure.limit);
          continue;
        }
      }
      const scene = target.kind === 'claim' ? claimScene : ctaScene;
      const limit = scene?.limits.captions?.[primary];
      if (limit !== undefined && readingLength(text) > limit) {
        reject(edit, 'over_limit', limit);
        continue;
      }
    }
    if (text !== (currentOf(target, locale) ?? '')) {
      accepted.push({ ...edit, text });
    }
  }

  // 3. Facts: the numbers each edit added to its line are the user's own (T16.1); numbers it already held are not.
  const facts = [...input.brief.userProvidedFacts];
  for (const edit of accepted) {
    for (const number of addedNumbers(currentOf(edit.target, edit.locale) ?? '', edit.text)) {
      if (!facts.includes(number)) {
        facts.push(number);
      }
    }
  }

  // 4. P3: carry primary edits into the other locales (unless the same edit gives that locale's text itself). An
  // emptied line is removed in every locale, with no call.
  const calls: LlmCall[] = [];
  const removed = new Set(
    accepted.filter((edit) => edit.text === '').map((edit) => keyOf(edit.target)),
  );
  const given = new Set(accepted.map((edit) => `${keyOf(edit.target)}|${edit.locale}`));
  const sceneFor = (target: Target): SceneTextScene | undefined =>
    target.kind === 'claim' ? claimScene : target.kind === 'cta' ? ctaScene : scenes.get(target.id);
  const fieldFor = (target: Target): SceneTextField =>
    target.kind === 'scene' ? target.field : 'captions';
  const requests: TranslationRequest[] = accepted.flatMap((edit) => {
    const scene = sceneFor(edit.target);
    const key = keyOf(edit.target);
    if (edit.locale !== primary || scene === undefined || removed.has(key)) {
      return [];
    }
    const field = fieldFor(edit.target);
    // Every locale the line has a limit in: a line emptied before and written again gets all its locales back.
    const targets = others
      .filter(
        (locale) => scene.limits[field]?.[locale] !== undefined && !given.has(`${key}|${locale}`),
      )
      .map((locale) => {
        const limit = scene.limits[field]?.[locale];
        return { locale, ...(limit === undefined ? {} : { limit }) };
      });
    return targets.length === 0
      ? []
      : [{ key, text: edit.text, claim: edit.target.kind === 'claim', targets }];
  });
  const translated: { readonly key: string; readonly locale: Locale; readonly text: string }[] = [];
  const dropped = new Set<string>();
  if (requests.length > 0) {
    if (config === undefined) {
      throw new Error('a multi-locale text edit needs an LLM client for the translation (P3)');
    }
    const result = await translate(requests, primary, config);
    calls.push(result.call);
    for (const request of requests) {
      for (const target of request.targets) {
        const text = result.texts.get(`${request.key}|${target.locale}`) ?? '';
        const measure = measureClaim(text);
        const over =
          target.limit !== undefined && readingLength(text) > target.limit
            ? target.limit
            : request.claim && measure.count > measure.limit
              ? measure.limit
              : undefined;
        if (over !== undefined) {
          // A translation over its limit keeps the whole field as it was, in every locale.
          dropped.add(request.key);
          rejected.push({
            field: request.key,
            locale: target.locale,
            reason: 'translation_over_limit',
            limit: over,
          });
        } else {
          translated.push({ key: request.key, locale: target.locale, text });
        }
      }
    }
  }
  const applied: FieldEdit[] = [
    ...accepted,
    ...translated.flatMap(({ key, locale, text }): FieldEdit[] => {
      const edit = accepted.find((candidate) => keyOf(candidate.target) === key);
      return edit === undefined ? [] : [{ target: edit.target, locale, text }];
    }),
  ].filter((edit) => !dropped.has(keyOf(edit.target)));

  // 5. Apply and guard each changed field (rules 1, 2, 4, 5, 7) with the grown facts; translations included.
  const context = {
    facts,
    competitorTerms: competitorTerms(input.competitorUrls ?? []),
    ...(input.referenceText === undefined ? {} : { referenceText: input.referenceText }),
    bannedWords: input.bannedWords ?? [],
  };
  let briefFlags: BriefFlag[] = [...input.brief.flags];
  let sceneFlags: OutputFlag[] = [...(input.sceneText?.flags ?? [])];
  let claim = input.brief.claim;
  let label = input.brief.cta.label;
  const sceneTexts = new Map<
    string,
    Partial<Record<SceneTextField, Partial<Record<Locale, string>> | null>>
  >();
  const setScene = (id: string, field: SceneTextField, locale: Locale, text: string): void => {
    const fields = sceneTexts.get(id) ?? {};
    const name = `scenes.${id}.${field}.${locale}`;
    const checked = applyTextGuardrails(name, text, { ...context, locale });
    sceneFlags = [
      ...sceneFlags.filter((flag) => flag.field !== name),
      ...checked.flags.map((flag) => ({ output: 'storyboard', ...flag })),
    ];
    fields[field] = { ...(fields[field] ?? {}), [locale]: checked.text };
    sceneTexts.set(id, fields);
  };
  /** Empties a line in every locale, with its flags (D36). */
  const removeScene = (id: string, field: SceneTextField): void => {
    const fields = sceneTexts.get(id) ?? {};
    fields[field] = null;
    sceneTexts.set(id, fields);
    sceneFlags = sceneFlags.filter((flag) => !flag.field.startsWith(`scenes.${id}.${field}.`));
  };
  for (const edit of applied) {
    const { target, locale } = edit;
    if (target.kind === 'scene') {
      if (edit.text === '') {
        removeScene(target.id, target.field);
      } else {
        setScene(target.id, target.field, locale, edit.text);
      }
      continue;
    }
    const scene = target.kind === 'claim' ? claimScene : ctaScene;
    if (locale === primary) {
      const name = target.kind === 'claim' ? 'claim' : 'cta.label';
      const checked = applyTextGuardrails(name, edit.text, { ...context, locale });
      briefFlags = [...briefFlags.filter((flag) => flag.field !== name), ...checked.flags];
      if (target.kind === 'claim') {
        claim = checked.text;
      } else {
        label = checked.text;
      }
      if (scene !== undefined) {
        setScene(scene.id, 'captions', locale, checked.text);
      }
    } else if (scene !== undefined) {
      setScene(scene.id, 'captions', locale, edit.text);
    }
  }

  const brief = BriefSchema.parse({
    ...input.brief,
    claim,
    cta: { ...input.brief.cta, label },
    userProvidedFacts: facts,
    flags: briefFlags,
  });
  /** A field after the edit: its texts merged in, or gone when emptied. */
  const merged = (
    before: Partial<Record<Locale, string>> | undefined,
    after: Partial<Record<Locale, string>> | null | undefined,
  ): Partial<Record<Locale, string>> | undefined =>
    after === null ? undefined : after === undefined ? before : { ...before, ...after };
  const sceneText =
    input.sceneText === undefined
      ? undefined
      : {
          ...input.sceneText,
          scenes: input.sceneText.scenes.map((scene): SceneTextScene => {
            const fields = sceneTexts.get(scene.id);
            if (fields === undefined) {
              return scene;
            }
            const next: SceneTextScene = {
              ...scene,
              captions: merged(scene.captions, fields.captions) ?? {},
            };
            const subtitle = merged(scene.subtitle, fields.subtitle);
            const eyebrow = merged(scene.eyebrow, fields.eyebrow);
            if (subtitle === undefined) {
              delete next.subtitle;
            } else {
              next.subtitle = subtitle;
            }
            if (eyebrow === undefined) {
              delete next.eyebrow;
            } else {
              next.eyebrow = eyebrow;
            }
            return next;
          }),
          flags: sceneFlags,
        };
  const changed = applied.length > 0;
  return {
    data: {
      brief,
      ...(sceneText === undefined ? {} : { sceneText }),
      changed,
      editDistance: editDistance(
        input.original,
        { brief, ...(sceneText === undefined ? {} : { sceneText }) },
        primary,
      ),
      rejected,
    },
    calls,
  };
}
