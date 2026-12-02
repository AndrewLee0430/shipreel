import type {
  AnglePrefill,
  AngleUse,
  Brief,
  HookPlatform,
  KeyMoment,
  Locale,
  ProductUnderstanding,
  StyleMode,
} from '@shipreel/schema';
import {
  AudienceSchema,
  BriefSchema,
  claimOverLimit,
  HOOK_OPTIONS_PER_PLATFORM,
  HookPlatformSchema,
} from '@shipreel/schema';
import { z } from 'zod';

import type { UserContent } from '../client.js';
import { AiError } from '../client.js';
import { applyTextGuardrails, competitorTerms, findUnverifiedClaims } from '../guardrails/index.js';
import { LANGUAGE_NAMES, loadPrompt, renderPrompt } from '../prompts.js';
import { changelogProofFits } from './changelog.js';
import type { StepConfig, StepResult } from './common.js';

// `brief` (ARCHITECTURE §5 step 3, PRD F-4): the writer model drafts the brief and 3 hooks per selected
// hook platform; deterministic guardrails then remove competitor names and reference leaks and flag every
// unverified number or comparative (100% flagged, EVALS A01).
// A kit started from an angle (T30, D33 decision 4): code sets the angle's claim (when it fits F-4) and its hook (option
// 1 of every platform) after the model call; the model writes the rest. The angle is never a fact source.

export const BRIEF_PROMPT_VERSION = 'v1';

export interface BriefInput {
  readonly understanding: ProductUnderstanding;
  readonly updateText: string;
  /** Selected hook platforms (copy platforms without 'shorts'). */
  readonly hookPlatforms: readonly HookPlatform[];
  /** Primary locale (OutputSelection.locales[0]); the brief and hooks are written in it. */
  readonly locale: Locale;
  /** User-provided facts: the only allowed source of numbers and comparatives (PRD §2 principle 4). */
  readonly userProvidedFacts: readonly string[];
  readonly competitorUrls?: readonly string[];
  /** CTA link: ctaUrl, else the product URL (PRD F-2). */
  readonly ctaUrl?: string;
  /** Reference page text for guardrail 7. */
  readonly referenceText?: string;
  /** Workspace banned words (guardrail 5). */
  readonly bannedWords?: readonly string[];
  readonly mode?: StyleMode;
  /** Tone hints read out of the user's text by the `intent` step ("X style", "formal"); appended to the tone line. */
  readonly toneHints?: readonly string[];
  /**
   * Autopilot (PRD v1.8 principle 3, no confirmation stop): a claim or hook with a number or comparative the facts
   * do not back is an invalid output, so the gateway asks the model again instead of leaving a red flag for a
   * human to resolve. Off by default: the CLI and its gates keep flagging.
   */
  readonly strictFacts?: boolean;
  /**
   * With `strictFacts`, on the 20 s preview path (D36): a claim or hook still unbacked after the retries is kept and
   * flagged, so the preview pauses on it, instead of failing the step. Off for autopilot and the CLI, which fail.
   */
  readonly flagAfterRetries?: boolean;
  /**
   * "Use this angle" (T30): the claim is used word for word when it fits the F-4 limit (else it guides the model's
   * claim), the hook is option 1 of every platform, the tone joins the tone line. Guardrails check all of it.
   */
  readonly angle?: AnglePrefill;
  /**
   * The kit's storyboard is a changelog (storyboard v3, BACKLOG B12): a proof moment no changelog storyboard can end
   * on (`changelogProofFits`) is an invalid answer, retried with the reason like any other. The prompt and the
   * fingerprint stay the same: the question does not change, only the check of its answer.
   */
  readonly changelogProof?: boolean;
}

export interface BriefResult extends StepResult<Brief> {
  /** How the brief used the angle; absent for a kit not started from one. */
  readonly angle?: AngleUse;
}

/** How a brief uses a chosen angle: its claim word for word when it fits the F-4 limit, else as guidance (T30). */
export function angleUse(angle: AnglePrefill): AngleUse {
  const over = claimOverLimit(angle.claim);
  return over === undefined
    ? { ...angle, claimUse: 'verbatim' }
    : { ...angle, claimUse: 'rewritten', reason: `The angle's claim is ${over} (PRD F-4)` };
}

/** The part of an angle a fixture is keyed on: its text, never its source (a research id differs between runs). */
export function angleFingerprint(angle: AnglePrefill): {
  claim: string;
  hook: string;
  tone: string;
} {
  return { claim: angle.claim, hook: angle.hook, tone: angle.tone };
}

/** Hook text compared without case, spaces and punctuation, so an echo of the angle's hook is not kept twice. */
const sameHook = (a: string, b: string): boolean => {
  const key = (text: string): string => text.toLowerCase().replace(/[\p{P}\p{S}\s]/gu, '');
  return key(a) === key(b);
};

/** The tone line of the prompt: the mode's wording plus the user's own hints. */
export function toneLine(mode: StyleMode, hints: readonly string[] | undefined): string {
  const base = TONE[mode];
  const extra = (hints ?? []).map((hint) => hint.trim()).filter((hint) => hint !== '');
  return extra.length === 0 ? base : `${base} The user asked for: ${extra.join('; ')}.`;
}

const CLAIM_RULE: Record<Locale, string> = {
  en: 'At most 10 words.',
  'zh-TW': 'At most 15 Chinese characters; each English word or number inside counts as one.',
};

const TONE: Record<StyleMode, string> = {
  close: 'conservative and factual; plain words, no hype, no exclamation marks.',
  creative: 'bolder and more playful, but still strictly factual.',
};

/** Why a proof moment cannot end a changelog video, and which key moments can (B12). */
function changelogProofMessage(moments: readonly KeyMoment[], index: number): string {
  const fits = moments.flatMap((moment, other) =>
    other !== index && changelogProofFits(moments, moment) ? [String(other)] : [],
  );
  return (
    `proofMomentIndex ${String(index)} cannot be the proof moment: this kit's video uses the changelog template, ` +
    'which shows the key moments in recording order and ends on the proof moment, after at least one other key ' +
    `moment, and key moment ${String(index)} is the earliest of its recording. ` +
    `Pick a later key moment as the proof: ${fits.length === 0 ? '(none)' : fits.join(', ')}`
  );
}

/** What the model writes, transformed into the canonical Brief (flags are added afterwards). */
export function briefResponseSchema(input: BriefInput) {
  return z
    .object({
      audience: AudienceSchema,
      audienceNote: z.string().nullable(),
      claim: z.string(),
      proofMomentIndex: z.int().nullable(),
      ctaLabel: z.string(),
      hooks: z.array(z.object({ platform: HookPlatformSchema, options: z.array(z.string()) })),
    })
    .transform((wire, ctx) => {
      const moments = input.understanding.keyMoments;
      let proofMoment;
      if (wire.proofMomentIndex !== null && moments.length > 0) {
        proofMoment = moments[wire.proofMomentIndex];
        if (proofMoment === undefined) {
          ctx.addIssue({
            code: 'custom',
            message: `proofMomentIndex must be 0–${String(moments.length - 1)} or null`,
            path: ['proofMomentIndex'],
          });
          return z.NEVER;
        }
        if (input.changelogProof === true && !changelogProofFits(moments, proofMoment)) {
          ctx.addIssue({
            code: 'custom',
            message: changelogProofMessage(moments, wire.proofMomentIndex),
            path: ['proofMomentIndex'],
          });
          return z.NEVER;
        }
      }
      const wanted = new Set(input.hookPlatforms);
      const angle = input.angle === undefined ? undefined : angleUse(input.angle);
      const hooks: Partial<Record<HookPlatform, { options: string[] }>> = {};
      /** The model's own lines that the brief keeps, with their wire paths: the only ones strict facts can retry. */
      const written: { field: string; text: string; path: (string | number)[] }[] = [];
      for (const [index, entry] of wire.hooks.entries()) {
        if (!wanted.has(entry.platform) || entry.platform in hooks) {
          ctx.addIssue({
            code: 'custom',
            message: `hooks must have exactly one entry for each of: ${[...wanted].join(', ') || '(none)'}`,
            path: ['hooks', index, 'platform'],
          });
          return z.NEVER;
        }
        if (entry.options.length !== HOOK_OPTIONS_PER_PLATFORM) {
          ctx.addIssue({
            code: 'custom',
            message: `each platform needs exactly ${String(HOOK_OPTIONS_PER_PLATFORM)} options`,
            path: ['hooks', index, 'options'],
          });
          return z.NEVER;
        }
        let kept = entry.options.map((text, option) => ({ text, option }));
        if (angle !== undefined) {
          kept = kept
            .filter(({ text }) => !sameHook(text, angle.hook))
            .slice(0, HOOK_OPTIONS_PER_PLATFORM - 1);
          if (kept.length < HOOK_OPTIONS_PER_PLATFORM - 1) {
            ctx.addIssue({
              code: 'custom',
              message: `${entry.platform} needs ${String(HOOK_OPTIONS_PER_PLATFORM - 1)} openings other than the angle's hook`,
              path: ['hooks', index, 'options'],
            });
            return z.NEVER;
          }
        }
        hooks[entry.platform] = {
          options: [...(angle === undefined ? [] : [angle.hook]), ...kept.map(({ text }) => text)],
        };
        for (const { text, option } of kept) {
          written.push({
            field: `hooks.${entry.platform}.${String(option)}`,
            text,
            path: ['hooks', index, 'options', option],
          });
        }
      }
      const missing = [...wanted].filter((platform) => !(platform in hooks));
      if (missing.length > 0) {
        ctx.addIssue({
          code: 'custom',
          message: `hooks are missing for: ${missing.join(', ')}`,
          path: ['hooks'],
        });
        return z.NEVER;
      }
      // The angle's own claim and hook are the user's choice: a retry cannot change them, so strict facts skip them
      // and the guardrails flag them afterwards (D36: on the preview path the preview pauses on the claim).
      const claim = angle?.claimUse === 'verbatim' ? angle.claim : wire.claim;
      if (angle?.claimUse !== 'verbatim') {
        written.unshift({ field: 'claim', text: wire.claim, path: ['claim'] });
      }
      if (input.strictFacts === true) {
        let bad = false;
        for (const { field, text, path } of written) {
          const found = findUnverifiedClaims(text, input.userProvidedFacts);
          if (found.length > 0) {
            ctx.addIssue({
              code: 'custom',
              message: `${field} states ${found.map((f) => `"${f.text}"`).join(', ')}, which the user's facts do not back; remove every number and comparative that is not in the facts`,
              path,
            });
            bad = true;
          }
        }
        if (bad) {
          return z.NEVER;
        }
      }
      const note = wire.audienceNote?.trim();
      const draft: z.input<typeof BriefSchema> = {
        audience: wire.audience,
        ...(note === undefined || note === '' ? {} : { audienceNote: note }),
        claim,
        ...(proofMoment === undefined ? {} : { proofMoment }),
        cta: { label: wire.ctaLabel, ...(input.ctaUrl === undefined ? {} : { url: input.ctaUrl }) },
        hooks,
        userProvidedFacts: [...input.userProvidedFacts],
        ...(input.competitorUrls === undefined || input.competitorUrls.length === 0
          ? {}
          : { competitorUrls: [...input.competitorUrls] }),
        flags: [],
      };
      return draft;
    })
    .pipe(BriefSchema);
}

function userContent(input: BriefInput): UserContent[] {
  const moments =
    input.understanding.keyMoments.length === 0
      ? '(none: text-only kit)'
      : input.understanding.keyMoments
          .map(
            (moment, index) =>
              `${String(index)}. at ${(moment.atMs / 1000).toFixed(1)} s: ${moment.reason}`,
          )
          .join('\n');
  return [
    {
      type: 'text',
      text: `Update text (the only source of facts):\n"""\n${input.updateText}\n"""`,
    },
    {
      type: 'text',
      text: `Product understanding:\nSummary: ${input.understanding.summary}\nLikely audience: ${input.understanding.audienceGuess}\nKey moments:\n${moments}`,
    },
    // Only for a kit started from an angle, so the request of any other kit is unchanged (brief/v1 keys hold).
    ...(input.angle === undefined ? [] : [angleContent(angleUse(input.angle))]),
  ];
}

function angleContent(angle: AngleUse): UserContent {
  const over = claimOverLimit(angle.claim);
  const claim =
    over === undefined
      ? `Claim (fixed; return it unchanged as "claim"): ${angle.claim}`
      : `Claim idea: ${angle.claim}\nIt is ${over}. Write a claim within the limit that keeps its point.`;
  return {
    type: 'text',
    text: `The user chose this launch angle. It is not a source of facts: a number or comparison in it still needs the update text.\n${claim}\nHook (fixed as option 1 of every platform): ${angle.hook}\nWrite the other fields to fit the angle. For each platform return 3 options: this hook word for word, then 2 different openings.`,
  };
}

/** Runs guardrails over every brief text field and attaches the flags. */
export function guardBrief(draft: Brief, input: BriefInput): Brief {
  const context = {
    locale: input.locale,
    facts: input.userProvidedFacts,
    competitorTerms: competitorTerms(input.competitorUrls ?? []),
    ...(input.referenceText === undefined ? {} : { referenceText: input.referenceText }),
    bannedWords: input.bannedWords ?? [],
  };
  const flags = [...draft.flags];
  const guard = (field: string, text: string): string => {
    const result = applyTextGuardrails(field, text, context);
    flags.push(...result.flags);
    return result.text;
  };
  const claim = guard('claim', draft.claim);
  const label = guard('cta.label', draft.cta.label);
  const hooks: Brief['hooks'] = {};
  for (const platform of HookPlatformSchema.options) {
    const set = draft.hooks[platform];
    if (set !== undefined) {
      hooks[platform] = {
        ...set,
        options: set.options.map((option, index) =>
          guard(`hooks.${platform}.${String(index)}`, option),
        ),
      };
    }
  }
  return BriefSchema.parse({ ...draft, claim, cta: { ...draft.cta, label }, hooks, flags });
}

export async function brief(input: BriefInput, config: StepConfig): Promise<BriefResult> {
  const angle = input.angle === undefined ? undefined : angleUse(input.angle);
  // Autopilot without a preview fails on an unbacked claim (D36); the angle's claim cannot be retried away, so fail
  // before spending a call.
  if (
    angle?.claimUse === 'verbatim' &&
    input.strictFacts === true &&
    input.flagAfterRetries !== true
  ) {
    const found = findUnverifiedClaims(angle.claim, input.userProvidedFacts);
    if (found.length > 0) {
      throw new AiError(
        'invalid_output',
        `The chosen angle's claim states ${found.map((f) => `"${f.text}"`).join(', ')}, which the user's facts do not back (PRD §2 principle 4); add it to the update text or choose another angle`,
      );
    }
  }
  const facts =
    input.userProvidedFacts.length === 0
      ? '(none: no quantitative or comparative statements are allowed)'
      : input.userProvidedFacts.map((fact) => `- ${fact}`).join('\n');
  const system = renderPrompt(await loadPrompt('brief', BRIEF_PROMPT_VERSION), {
    language: LANGUAGE_NAMES[input.locale],
    facts,
    claimRule: CLAIM_RULE[input.locale],
    platforms:
      input.hookPlatforms.length === 0
        ? '(none: return an empty hooks list)'
        : input.hookPlatforms.join(', '),
    tone: toneLine(input.mode ?? 'close', [
      ...(input.toneHints ?? []),
      ...(angle === undefined ? [] : [angle.tone]),
    ]),
  });
  const result = await config.client.complete({
    task: 'brief',
    promptVersion: BRIEF_PROMPT_VERSION,
    role: 'writer',
    system,
    user: userContent(input),
    schema: briefResponseSchema(input),
    ...(input.strictFacts === true && input.flagAfterRetries === true
      ? { fallback: briefResponseSchema({ ...input, strictFacts: false }) }
      : {}),
    schemaName: 'messaging_brief',
    maxTokens: 4000,
    fingerprint: {
      understanding: input.understanding,
      updateText: input.updateText,
      hookPlatforms: [...input.hookPlatforms].sort(),
      locale: input.locale,
      facts: input.userProvidedFacts,
      mode: input.mode ?? 'close',
      // Only present when set, so fixtures recorded before UX1 keep their keys.
      ...(input.toneHints === undefined || input.toneHints.length === 0
        ? {}
        : { toneHints: [...input.toneHints] }),
      ...(input.angle === undefined ? {} : { angle: angleFingerprint(input.angle) }),
    },
  });
  return {
    data: guardBrief(result.data, input),
    calls: [result.call],
    ...(angle === undefined ? {} : { angle }),
  };
}
