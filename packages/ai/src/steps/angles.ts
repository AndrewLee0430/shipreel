import type { BriefFlag, Frame, LaunchAngles, Locale } from '@shipreel/schema';
import {
  AudienceSchema,
  LAUNCH_ANGLES_COUNT,
  LaunchAnglesSchema,
  RatioSchema,
  uniqueArray,
} from '@shipreel/schema';
import { z } from 'zod';

import type { UserContent } from '../client.js';
import {
  competitorTerms,
  findUnverifiedClaims,
  removeCompetitors,
  removeReferenceLeaks,
} from '../guardrails/index.js';
import { fingerprintHash } from '../json-schema.js';
import { LANGUAGE_NAMES, loadPrompt, renderPrompt } from '../prompts.js';
import type { StepConfig, StepResult } from './common.js';

// `angles` (ARCHITECTURE §5 v1.7 step 0, PRD v1.8 F-4 Research mode): one writer call turns the captured product
// pages, the user's notes and up to 3 captured competitor pages into a bounded Launch angles report. Deterministic
// checks: every evidence line is verbatim page text (EVALS A19; the model is asked again otherwise), numbers and
// comparatives in claims and hooks must come from the notes (asked again otherwise), competitor names and
// reference-site wording are removed and flagged (guardrails 2 and 7).
// Without a website (UX3.1, founder decision; BACKLOG D13) the same step works from the notes and the recording frames
// only, with its own prompt: evidence lines quote the notes verbatim or name a recording moment that exists.

export const ANGLES_PROMPT_VERSION = 'v1';
export const ANGLES_NOTES_PROMPT_VERSION = 'notes-v1';
/** Frames sent in notes mode (evenly picked from the recording's frames). */
export const ANGLES_NOTES_MAX_FRAMES = 12;

export class AnglesError extends Error {
  override readonly name = 'AnglesError';
}

/** Page text budget per site, in characters. */
export const ANGLES_PAGE_TEXT_LIMIT = 6000;
export const ANGLES_COMPETITOR_TEXT_LIMIT = 3000;
export const ANGLES_REFERENCE_TEXT_LIMIT = 1500;

export interface CapturedSiteText {
  readonly url: string;
  /** Captured pages in order; empty when the capture was blocked. */
  readonly pages: readonly { readonly title: string; readonly text: string }[];
  readonly blocked: boolean;
}

export interface AnglesInput {
  /** The captured product site. Absent: notes mode (no website; notes and recording only). */
  readonly product?: CapturedSiteText;
  /** The user's notes: the only allowed source of numbers and comparatives. */
  readonly notes?: string;
  readonly competitors: readonly CapturedSiteText[];
  /** Reference site text: tone only, never quoted (guardrail 7). */
  readonly referenceText?: string;
  /** Notes mode: frames of the team's recording, in time order. */
  readonly frames?: readonly Frame[];
  /** Notes mode: the team's logo image (uploaded or captured earlier). */
  readonly logoPath?: string;
  readonly locale: Locale;
}

/** A notes-mode evidence line that names a recording moment: "Recording 4.0 s: …" (or "錄影 4.0 秒：…"). */
const RECORDING_MOMENT = /^(?:Recording|錄影)\s*(\d+(?:\.\d+)?)\s*(?:s|秒)\s*[:：]\s*\S/u;

/** The frames notes mode sends: all of them, or ANGLES_NOTES_MAX_FRAMES evenly spread. */
export function notesFrames(frames: readonly Frame[]): Frame[] {
  if (frames.length <= ANGLES_NOTES_MAX_FRAMES) {
    return [...frames];
  }
  const step = (frames.length - 1) / (ANGLES_NOTES_MAX_FRAMES - 1);
  return Array.from(
    { length: ANGLES_NOTES_MAX_FRAMES },
    (_, i) => frames[Math.round(i * step)],
  ).filter((frame): frame is Frame => frame !== undefined);
}

const CLAIM_RULE: Record<Locale, string> = {
  en: 'at most 10 words.',
  'zh-TW': 'at most 15 Chinese characters (each English word or number inside counts as one).',
};

const squash = (value: string): string => value.replace(/\s+/g, ' ').trim();

function siteText(site: CapturedSiteText, limit: number): string {
  return squash(site.pages.map((page) => `${page.title}\n${page.text}`).join('\n')).slice(0, limit);
}

/** What the model writes; evidence is validated against the page text before anything is accepted. */
export function anglesResponseSchema(input: AnglesInput) {
  const product = input.product;
  const haystack =
    product === undefined
      ? squash(input.notes ?? '')
      : squash([product, ...input.competitors].map((site) => siteText(site, Infinity)).join('\n'));
  const moments = (input.frames === undefined ? [] : notesFrames(input.frames)).map(
    (frame) => frame.atMs,
  );
  /** Website mode: verbatim page text. Notes mode: verbatim notes, or a moment at the time of a frame that was sent. */
  const backed = (line: string): boolean => {
    const cleaned = squash(line);
    if (cleaned !== '' && haystack.includes(cleaned)) {
      return true;
    }
    if (product !== undefined) {
      return false;
    }
    const at = RECORDING_MOMENT.exec(cleaned)?.[1];
    return at !== undefined && moments.some((ms) => Math.abs(ms - Number(at) * 1000) < 60);
  };
  const facts = input.notes === undefined ? [] : [input.notes];
  const angleSchema = z.object({
    claim: z.string(),
    hook: z.string(),
    tone: z.string(),
    suggestedRatios: uniqueArray(z.array(RatioSchema)),
    evidence: z.array(z.string()),
  });
  return z
    .object({
      audience: z.object({
        kind: AudienceSchema,
        note: z.string(),
        evidence: z.array(z.string()),
      }),
      competitorPhrases: z.array(z.object({ url: z.string(), phrases: z.array(z.string()) })),
      angles: z.array(angleSchema),
    })
    .superRefine((wire, ctx) => {
      if (wire.angles.length !== LAUNCH_ANGLES_COUNT) {
        ctx.addIssue({
          code: 'custom',
          message: `angles must have exactly ${String(LAUNCH_ANGLES_COUNT)} entries`,
          path: ['angles'],
        });
      }
      const checkEvidence = (lines: readonly string[], path: (string | number)[]): void => {
        for (const [index, line] of lines.entries()) {
          if (!backed(line)) {
            ctx.addIssue({
              code: 'custom',
              message:
                product === undefined
                  ? `evidence must be copied verbatim from the notes, or be "Recording <seconds> s: …" at the time of a frame you were given; this line is neither: "${line.slice(0, 80)}"`
                  : `evidence must be copied verbatim from the page text; this line is not in it: "${line.slice(0, 80)}"`,
              path: [...path, index],
            });
          }
        }
      };
      if (product === undefined && wire.competitorPhrases.length > 0) {
        ctx.addIssue({
          code: 'custom',
          message: 'competitorPhrases must be empty: no competitor pages were read',
          path: ['competitorPhrases'],
        });
      }
      checkEvidence(wire.audience.evidence, ['audience', 'evidence']);
      for (const [index, angle] of wire.angles.entries()) {
        if (angle.evidence.length === 0) {
          ctx.addIssue({
            code: 'custom',
            message: 'each angle needs at least one verbatim evidence line',
            path: ['angles', index, 'evidence'],
          });
        }
        checkEvidence(angle.evidence, ['angles', index, 'evidence']);
        if (angle.suggestedRatios.length === 0) {
          ctx.addIssue({
            code: 'custom',
            message: 'suggestedRatios needs at least one ratio',
            path: ['angles', index, 'suggestedRatios'],
          });
        }
        for (const field of ['claim', 'hook'] as const) {
          const claims = findUnverifiedClaims(angle[field], facts);
          if (claims.length > 0) {
            ctx.addIssue({
              code: 'custom',
              message: `${field} states ${claims.map((claim) => `"${claim.text}"`).join(', ')}, which the team's notes do not back; remove every number and comparative that is not in the notes`,
              path: ['angles', index, field],
            });
          }
        }
      }
    });
}

export type AnglesWire = z.input<ReturnType<typeof anglesResponseSchema>>;

const notesBlock = (notes: string | undefined): string =>
  `Team notes:\n"""\n${notes?.trim() === undefined || notes.trim() === '' ? '(none)' : notes.trim()}\n"""`;

function notesContent(input: AnglesInput): UserContent[] {
  const content: UserContent[] = [{ type: 'text', text: notesBlock(input.notes) }];
  const frames = notesFrames(input.frames ?? []);
  if (frames.length > 0) {
    content.push({
      type: 'text',
      text: `Frames from the team's screen recording, in time order (${String(frames.length)} frames):`,
    });
    for (const frame of frames) {
      content.push({ type: 'text', text: `Frame at ${(frame.atMs / 1000).toFixed(1)} s:` });
      content.push({ type: 'image', path: frame.path });
    }
  }
  if (input.logoPath !== undefined) {
    content.push({ type: 'text', text: 'Their logo:' });
    content.push({ type: 'image', path: input.logoPath });
  }
  return content;
}

function userContent(input: AnglesInput): UserContent[] {
  if (input.product === undefined) {
    return notesContent(input);
  }
  const content: UserContent[] = [
    {
      type: 'text',
      text: `Product pages (${input.product.url}):\n"""\n${siteText(input.product, ANGLES_PAGE_TEXT_LIMIT)}\n"""`,
    },
    { type: 'text', text: notesBlock(input.notes) },
  ];
  for (const [index, competitor] of input.competitors.entries()) {
    content.push({
      type: 'text',
      text: competitor.blocked
        ? `Competitor ${String(index + 1)} (${competitor.url}): blocked, no text.`
        : `Competitor ${String(index + 1)} (${competitor.url}):\n"""\n${siteText(competitor, ANGLES_COMPETITOR_TEXT_LIMIT)}\n"""`,
    });
  }
  if (input.referenceText !== undefined && input.referenceText.trim() !== '') {
    content.push({
      type: 'text',
      text: `Reference site (tone only; never reuse its wording):\n"""\n${squash(input.referenceText).slice(0, ANGLES_REFERENCE_TEXT_LIMIT)}\n"""`,
    });
  }
  return content;
}

/** Guardrails 2 and 7 on every claim and hook; competitor pages that were blocked are dropped. */
export function guardAngles(
  wire: z.output<ReturnType<typeof anglesResponseSchema>>,
  input: AnglesInput,
): LaunchAngles {
  const terms = competitorTerms(input.competitors.map((site) => site.url));
  const flags: BriefFlag[] = [];
  const guard = (field: string, text: string): string => {
    let current = text;
    const competitors = removeCompetitors(current, terms);
    flags.push(...competitors.findings.map((f) => ({ field, text: f.text, reason: f.reason })));
    current = competitors.text;
    if (input.referenceText !== undefined && input.referenceText !== '') {
      const leaks = removeReferenceLeaks(current, input.referenceText);
      flags.push(...leaks.findings.map((f) => ({ field, text: f.text, reason: f.reason })));
      current = leaks.text;
    }
    return current.trim() === '' ? text : current;
  };
  const product = input.product;
  const captured = new Set(
    product === undefined
      ? []
      : input.competitors.filter((site) => !site.blocked).map((site) => site.url),
  );
  const blocked =
    product === undefined
      ? []
      : [product, ...input.competitors].filter((site) => site.blocked).map((site) => site.url);
  return LaunchAnglesSchema.parse({
    basis: product === undefined ? 'notes' : 'website',
    ...(product === undefined ? {} : { productUrl: product.url }),
    audience: {
      kind: wire.audience.kind,
      note: guard('audience.note', wire.audience.note),
      evidence: wire.audience.evidence.map(squash),
    },
    competitorPhrases: wire.competitorPhrases
      .filter((entry) => captured.has(entry.url))
      .map((entry) => ({
        url: entry.url,
        phrases: entry.phrases.map(squash).filter((phrase) => phrase !== ''),
      })),
    angles: wire.angles.map((angle, index) => ({
      claim: guard(`angles.${String(index)}.claim`, angle.claim),
      hook: guard(`angles.${String(index)}.hook`, angle.hook),
      tone: angle.tone,
      suggestedRatios: angle.suggestedRatios,
      evidence: angle.evidence.map(squash),
    })),
    blocked,
    flags,
  });
}

export async function angles(
  input: AnglesInput,
  config: StepConfig,
): Promise<StepResult<LaunchAngles>> {
  const notes = input.notes?.trim();
  const product = input.product;
  if (product === undefined && (notes ?? '') === '' && (input.frames ?? []).length === 0) {
    throw new AnglesError('angles without a website need notes or a recording');
  }
  const promptVersion = product === undefined ? ANGLES_NOTES_PROMPT_VERSION : ANGLES_PROMPT_VERSION;
  const system = renderPrompt(await loadPrompt('angles', promptVersion), {
    language: LANGUAGE_NAMES[input.locale],
    facts:
      notes === undefined || notes === ''
        ? '(no notes: no numbers or comparatives at all)'
        : notes
            .split(/\r?\n/)
            .map((line) => `  ${line}`)
            .join('\n'),
    claimRule: CLAIM_RULE[input.locale],
  });
  const result = await config.client.complete({
    task: 'angles',
    promptVersion,
    role: 'writer',
    system,
    user: userContent(input),
    schema: anglesResponseSchema(input),
    schemaName: 'launch_angles',
    maxTokens: 4000,
    fingerprint:
      product === undefined
        ? {
            basis: 'notes',
            notes: notes ?? '',
            frames: notesFrames(input.frames ?? []).map((frame) => ({
              assetId: frame.assetId,
              atMs: frame.atMs,
            })),
            logo: input.logoPath !== undefined,
            locale: input.locale,
          }
        : {
            productUrl: product.url,
            notes: notes ?? '',
            competitorUrls: input.competitors.map((site) => site.url),
            locale: input.locale,
            // Page texts are long and change between captures; the fixture key carries their hash.
            textHash: fingerprintHash({
              product: siteText(product, Infinity),
              competitors: input.competitors.map((site) => siteText(site, Infinity)),
              reference: input.referenceText ?? '',
            }),
          },
  });
  return { data: guardAngles(result.data, input), calls: [result.call] };
}
