import type {
  AnglePrefill,
  Brief,
  CopyPlatform,
  LlmCall,
  Locale,
  OutputFlag,
  SkippedPost,
  StyleMode,
  TextOutput,
} from '@shipreel/schema';
import {
  chosenHookIndex,
  CopyPlatformSchema,
  textOutputKey,
  TextOutputSchema,
} from '@shipreel/schema';
import { z } from 'zod';

import type { UserContent } from '../client.js';
import { askAll } from '../client.js';
import type { LengthFormat, LengthJob, LengthMeasure } from '../guardrails/index.js';
import {
  applyTextGuardrails,
  competitorTerms,
  enforceAll,
  enforceInstagramRules,
  hasUrl,
  measureLength,
} from '../guardrails/index.js';
import { LANGUAGE_NAMES, loadPrompt, renderPrompt } from '../prompts.js';
import { angleFingerprint } from './brief.js';
import type { StepConfig, StepResult } from './common.js';
import { shortener } from './shorten.js';

// `copy` (ARCHITECTURE §5 step 8, §9; PRD F-8): one writer call per locale writes the selected formats from
// per-format rule files; code adds links (UTM until short links exist, S10), the Instagram link-in-bio line,
// the GIF embed, the HTML, length enforcement with the cheap model (≤ 2 passes) and guardrails 1–7.
// D35: each post opens with its platform's first hook that has no rule 1 or 2 flag; a platform whose hooks are all
// flagged gets no post (`no_safe_hook`).

export const COPY_PROMPT_VERSION = 'v1';

export interface CopyInput {
  readonly kitId: string;
  readonly brief: Brief;
  readonly updateText: string;
  readonly platforms: readonly CopyPlatform[];
  readonly changelog: boolean;
  readonly newsletter: boolean;
  /** OutputSelection.locales; the first is primary (the brief's language). */
  readonly locales: readonly Locale[];
  /** CTA link (ctaUrl, else product URL). No link when absent (PRD F-2). */
  readonly ctaUrl?: string;
  /** Relative path of the rendered GIF, embedded in changelog and newsletter when present. */
  readonly gifPath?: string;
  readonly mode?: StyleMode;
  /** Tone hints from the `intent` step, appended to the tone line. */
  readonly toneHints?: readonly string[];
  /** "Use this angle" (T30): its tone joins the tone line; its claim and hook reach the posts through the brief. */
  readonly angle?: AnglePrefill;
  readonly competitorUrls?: readonly string[];
  readonly referenceText?: string;
  readonly bannedWords?: readonly string[];
}

export interface CopyResult {
  readonly outputs: readonly TextOutput[];
  readonly flags: readonly OutputFlag[];
  /** Posts not written (D35): every hook option of the platform has a rule 1 or 2 flag. */
  readonly skipped: readonly SkippedPost[];
}

/** The tone line of the copy prompt: the mode's wording plus the user's own hints. */
export function copyToneLine(mode: StyleMode, hints: readonly string[] | undefined): string {
  const base = mode === 'close' ? 'conservative and factual; no hype.' : 'bolder, still factual.';
  const extra = (hints ?? []).map((hint) => hint.trim()).filter((hint) => hint !== '');
  return extra.length === 0 ? base : `${base} The user asked for: ${extra.join('; ')}.`;
}

/** UTM parameters on the CTA link (PRD F-10) until short links exist (S10). */
export function withUtm(
  url: string,
  utm: { source: string; medium: 'social' | 'owned'; campaign: string; content: string },
): string {
  const parsed = new URL(url);
  parsed.searchParams.set('utm_source', utm.source);
  parsed.searchParams.set('utm_medium', utm.medium);
  parsed.searchParams.set('utm_campaign', utm.campaign);
  parsed.searchParams.set('utm_content', utm.content);
  return parsed.toString();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** A markdown GIF block: `![alt](clip.gif)`. */
const MARKDOWN_GIF = /^!\[[\s\S]*\]\(([^()\s]+)\)$/u;
/** The CTA block that ends a changelog entry or newsletter blurb: `[label](url)`. */
const MARKDOWN_LINK = /^\[[\s\S]*\]\(\S+\)$/u;
const HTML_GIF = /^<p><img src="([^"]*)"[^>]*><\/p>$/u;

/** Puts `block` in place of the old one, else before the closing CTA, else at the end. */
function placeBlock(
  blocks: readonly string[],
  block: string,
  isOld: (block: string) => boolean,
  isCta: (block: string) => boolean,
): string[] {
  const old = blocks.findIndex(isOld);
  if (old >= 0) {
    return blocks.map((current, index) => (index === old ? block : current));
  }
  const last = blocks.at(-1);
  return last !== undefined && blocks.length > 1 && isCta(last)
    ? [...blocks.slice(0, -1), block, last]
    : [...blocks, block];
}

/** The GIF a changelog entry or newsletter blurb embeds, if any (S7-W2). */
export function embeddedGif(output: TextOutput): string | undefined {
  if (output.kind === 'social') {
    return undefined;
  }
  for (const block of output.markdown.split('\n\n')) {
    const match = MARKDOWN_GIF.exec(block);
    if (match !== null) {
      return match[1];
    }
  }
  return undefined;
}

/**
 * Embeds the kit's GIF in a changelog entry or newsletter blurb by code (S7-W2 R3, no LLM call): after the
 * paragraphs and before the closing CTA link, replacing a GIF embedded before (a re-render renames it). `copy` writes
 * its embed through here too, so a late embed reads the same as a written one. Posts are returned as they are.
 */
export function embedGif(output: TextOutput, gifPath: string, alt: string): TextOutput {
  if (output.kind === 'social') {
    return output;
  }
  const markdown = placeBlock(
    output.markdown.split('\n\n'),
    `![${alt}](${gifPath})`,
    (block) => MARKDOWN_GIF.test(block),
    (block) => MARKDOWN_LINK.test(block),
  ).join('\n\n');
  if (output.kind === 'changelog') {
    return { ...output, markdown };
  }
  const html = placeBlock(
    output.html.split('\n'),
    `<p><img src="${escapeHtml(gifPath)}" alt="${escapeHtml(alt)}" width="600"></p>`,
    (line) => HTML_GIF.test(line),
    (line) => line.startsWith('<p><a href='),
  ).join('\n');
  return { ...output, markdown, html };
}

const normalize = (text: string): string => text.toLowerCase().replace(/[\p{P}\p{S}\s]/gu, '');

interface CopyDraft {
  readonly social: readonly { readonly platform: CopyPlatform; readonly text: string }[];
  readonly changelog: { readonly title: string; readonly paragraphs: readonly string[] } | null;
  readonly newsletter: {
    readonly title: string;
    readonly paragraph: string;
    readonly button: string;
  } | null;
}

/**
 * The hook a post opens with (PRD F-8): the chosen option, else the first, skipping every option with a rule 1 or 2
 * flag (D35, `chosenHookIndex`). Undefined for Shorts, a platform without hooks, or one whose hooks are all flagged.
 */
export function chosenHook(brief: Brief, platform: CopyPlatform): string | undefined {
  if (platform === 'shorts') {
    return undefined;
  }
  const index = chosenHookIndex(brief, platform);
  return index === undefined ? undefined : brief.hooks[platform]?.options[index];
}

/** Platforms that get no post (D35): they have hooks and every option is flagged. */
export function skippedPosts(brief: Brief, platforms: readonly CopyPlatform[]): SkippedPost[] {
  return platforms
    .filter(
      (platform) =>
        platform !== 'shorts' &&
        brief.hooks[platform] !== undefined &&
        chosenHookIndex(brief, platform) === undefined,
    )
    .map((platform) => ({ platform, reason: 'no_safe_hook' as const }));
}

/**
 * Hooks D35 moved off the chosen (or first) option because it is flagged, so the replay key changes with the prompt.
 * Empty in the common case, which keeps the keys of fixtures recorded before D35.
 */
function movedHooks(brief: Brief, platforms: readonly CopyPlatform[]): Record<string, number> {
  return Object.fromEntries(
    platforms.flatMap((platform) => {
      if (platform === 'shorts') {
        return [];
      }
      const set = brief.hooks[platform];
      const index = chosenHookIndex(brief, platform);
      return set === undefined || index === undefined || index === (set.chosen ?? 0)
        ? []
        : [[platform, index]];
    }),
  );
}

export function copyResponseSchema(input: CopyInput, locale: Locale) {
  const primary = locale === input.locales[0];
  return z
    .object({
      social: z.array(z.object({ platform: CopyPlatformSchema, text: z.string() })),
      changelog: z.object({ title: z.string(), paragraphs: z.array(z.string()) }).nullable(),
      newsletter: z
        .object({ title: z.string(), paragraph: z.string(), button: z.string() })
        .nullable(),
    })
    .transform((wire, ctx): CopyDraft => {
      const got = wire.social.map((entry) => entry.platform);
      const missing = input.platforms.filter((platform) => !got.includes(platform));
      if (
        missing.length > 0 ||
        got.length !== input.platforms.length ||
        new Set(got).size !== got.length
      ) {
        ctx.addIssue({
          code: 'custom',
          message: `social must have exactly one entry for each of: ${input.platforms.join(', ') || '(none)'}`,
          path: ['social'],
        });
      }
      wire.social.forEach((entry, index) => {
        if (entry.text.trim() === '') {
          ctx.addIssue({
            code: 'custom',
            message: 'text is empty',
            path: ['social', index, 'text'],
          });
        }
        const hook = chosenHook(input.brief, entry.platform);
        if (primary && hook !== undefined && !normalize(entry.text).startsWith(normalize(hook))) {
          ctx.addIssue({
            code: 'custom',
            message: `the ${entry.platform} text must start with its opening line, word for word: "${hook}"`,
            path: ['social', index, 'text'],
          });
        }
      });
      if (input.changelog !== (wire.changelog !== null)) {
        ctx.addIssue({
          code: 'custom',
          message: input.changelog ? 'changelog is required' : 'changelog must be null',
          path: ['changelog'],
        });
      }
      if (wire.changelog !== null) {
        const paragraphs = wire.changelog.paragraphs.filter((p) => p.trim() !== '');
        if (paragraphs.length < 1 || paragraphs.length > 3) {
          ctx.addIssue({
            code: 'custom',
            message: 'changelog needs 1 to 3 paragraphs',
            path: ['changelog', 'paragraphs'],
          });
        }
        if (!measureLength(wire.changelog.title, 'changelog_title', locale).ok) {
          ctx.addIssue({
            code: 'custom',
            message: 'changelog title must be at most 60 characters',
            path: ['changelog', 'title'],
          });
        }
      }
      if (input.newsletter !== (wire.newsletter !== null)) {
        ctx.addIssue({
          code: 'custom',
          message: input.newsletter ? 'newsletter is required' : 'newsletter must be null',
          path: ['newsletter'],
        });
      }
      return {
        social: wire.social.map((entry) => ({ platform: entry.platform, text: entry.text.trim() })),
        changelog:
          wire.changelog === null
            ? null
            : {
                title: wire.changelog.title.trim(),
                paragraphs: wire.changelog.paragraphs.map((p) => p.trim()).filter((p) => p !== ''),
              },
        newsletter:
          wire.newsletter === null
            ? null
            : {
                title: wire.newsletter.title.trim(),
                paragraph: wire.newsletter.paragraph.trim(),
                button: wire.newsletter.button.trim(),
              },
      };
    });
}

/** The shorten prompt's note for posts and newsletter paragraphs. */
const postNote = (measure: LengthMeasure): string =>
  `currently ${String(measure.count)}; Chinese characters count double for X`;

const SOCIAL_FORMAT: Record<CopyPlatform, LengthFormat> = {
  x: 'x',
  linkedin: 'linkedin',
  threads: 'threads',
  instagram: 'instagram',
  shorts: 'shorts',
};

async function formatsText(input: CopyInput): Promise<string> {
  const parts: string[] = [];
  for (const platform of input.platforms) {
    parts.push(`- ${(await loadPrompt('copy', platform)).trim()}`);
  }
  if (input.changelog) {
    parts.push(`- ${(await loadPrompt('copy', 'changelog')).trim()}`);
  }
  if (input.newsletter) {
    parts.push(`- ${(await loadPrompt('copy', 'newsletter')).trim()}`);
  }
  return parts.length === 0 ? '(none)' : parts.join('\n');
}

function userContent(input: CopyInput, locale: Locale): UserContent[] {
  const primary = locale === input.locales[0];
  const hooks = input.platforms
    .map((platform) => {
      const hook = chosenHook(input.brief, platform);
      return hook === undefined ? undefined : `${platform}: ${hook}`;
    })
    .filter((line) => line !== undefined);
  return [
    { type: 'text', text: `Update text:\n"""\n${input.updateText}\n"""` },
    {
      type: 'text',
      text: `Confirmed brief:\nClaim: ${input.brief.claim}\nCTA: ${input.brief.cta.label}\nOpening lines${primary ? ' (use word for word)' : ` (translate into ${LANGUAGE_NAMES[locale]} and use as the opening line)`}:\n${hooks.join('\n') || '(none)'}`,
    },
  ];
}

export async function copy(
  requested: CopyInput,
  config: StepConfig,
): Promise<StepResult<CopyResult>> {
  const skipped = skippedPosts(requested.brief, requested.platforms);
  const input: CopyInput = {
    ...requested,
    platforms: requested.platforms.filter(
      (platform) => !skipped.some((post) => post.platform === platform),
    ),
  };
  const moved = movedHooks(input.brief, input.platforms);
  const calls: LlmCall[] = [];
  const outputs: TextOutput[] = [];
  const flags: OutputFlag[] = [];
  const guardContext = {
    facts: input.brief.userProvidedFacts,
    competitorTerms: competitorTerms(input.competitorUrls ?? []),
    ...(input.referenceText === undefined ? {} : { referenceText: input.referenceText }),
    bannedWords: input.bannedWords ?? [],
  };
  const formats = await formatsText(input);
  if (input.platforms.length === 0 && !input.changelog && !input.newsletter) {
    return { data: { outputs, flags, skipped }, calls };
  }

  // One copy call per locale, then every post and newsletter paragraph over its limit is shortened pass by pass across
  // the locales (T42): handoff mode asks all locales in one round and all of a pass's shortens in the next. Calls and
  // flags keep the old per-locale order.
  const drafts = await askAll(
    input.locales.map((locale) => async () => {
      const system = renderPrompt(await loadPrompt('copy', COPY_PROMPT_VERSION), {
        language: LANGUAGE_NAMES[locale],
        facts:
          input.brief.userProvidedFacts.length === 0
            ? '(none: no quantitative or comparative statements are allowed)'
            : input.brief.userProvidedFacts.map((fact) => `- ${fact}`).join('\n'),
        tone: copyToneLine(input.mode ?? 'close', [
          ...(input.toneHints ?? []),
          ...(input.angle === undefined ? [] : [input.angle.tone]),
        ]),
        formats,
      });
      return config.client.complete({
        task: 'copy',
        promptVersion: COPY_PROMPT_VERSION,
        role: 'writer',
        system,
        user: userContent(input, locale),
        schema: copyResponseSchema(input, locale),
        schemaName: 'release_copy',
        maxTokens: 6000,
        fingerprint: {
          brief: { ...input.brief, flags: [] },
          updateText: input.updateText,
          platforms: input.platforms,
          changelog: input.changelog,
          newsletter: input.newsletter,
          locale,
          primary: locale === input.locales[0],
          mode: input.mode ?? 'close',
          ...(input.toneHints === undefined || input.toneHints.length === 0
            ? {}
            : { toneHints: [...input.toneHints] }),
          ...(input.angle === undefined ? {} : { angle: angleFingerprint(input.angle) }),
          ...(Object.keys(moved).length === 0 ? {} : { hooks: moved }),
        },
      });
    }),
  );

  const jobs: LengthJob[] = [];
  const finish: ((fitted: { text: string; measure: LengthMeasure }) => void)[] = [];
  /** Flags in the order the guardrails and the length checks find them, per locale (a length flag fills in later). */
  const flagGroups: OutputFlag[][] = [];
  const callsByLocale: LlmCall[][] = [];
  drafts.forEach((result, index) => {
    const locale = input.locales[index];
    if (locale === undefined) {
      return;
    }
    const localeCalls: LlmCall[] = [result.call];
    callsByLocale.push(localeCalls);
    const draft = result.data;
    const shorten = shortener(config.client, localeCalls, locale, { note: postNote });
    const guard = (output: string, field: string, text: string): string => {
      const checked = applyTextGuardrails(field, text, { ...guardContext, locale });
      flagGroups.push(checked.flags.map((flag) => ({ output, ...flag })));
      return checked.text;
    };
    const link = (
      source: string,
      medium: 'social' | 'owned',
      content: string,
    ): string | undefined =>
      input.ctaUrl === undefined
        ? undefined
        : withUtm(input.ctaUrl, { source, medium, campaign: input.kitId, content });

    for (const entry of draft.social) {
      const key = `social:${entry.platform}:${locale}`;
      let body = guard(key, 'text', entry.text);
      const url =
        entry.platform === 'instagram' || entry.platform === 'shorts'
          ? undefined
          : link(entry.platform, 'social', 'post');
      if (entry.platform !== 'instagram' && hasUrl(body)) {
        body = body.replace(/\bhttps?:\/\/\S+/giu, '').trim();
      }
      const format = SOCIAL_FORMAT[entry.platform];
      const assemble = (text: string): string => (url === undefined ? text : `${text}\n\n${url}`);
      const lengthFlags: OutputFlag[] = [];
      flagGroups.push(lengthFlags);
      jobs.push({
        text: assemble(body),
        measureOf: (text) => measureLength(text, format, locale),
        shorten: async (_current, measure) => {
          const overhead = measure.count - measureLength(body, format, locale).count;
          body = await shorten(body, measure, measure.limit - overhead);
          return assemble(body);
        },
      });
      finish.push((fitted) => {
        let text = fitted.text;
        if (entry.platform === 'instagram') {
          text = enforceInstagramRules(text, locale).text;
        }
        if (!measureLength(text, format, locale).ok) {
          lengthFlags.push({
            output: key,
            field: 'text',
            text: `${String(measureLength(text, format, locale).count)} > ${String(fitted.measure.limit)}`,
            reason: 'length',
          });
        }
        outputs.push({ kind: 'social', platform: entry.platform, locale, text });
      });
    }

    if (draft.changelog !== null) {
      const key = `changelog:${locale}`;
      const title = guard(key, 'title', draft.changelog.title);
      const paragraphs = draft.changelog.paragraphs.map((p, i) =>
        guard(key, `paragraphs.${String(i)}`, p),
      );
      const url = link('changelog', 'owned', 'changelog');
      const markdown = [
        `## ${title}`,
        ...paragraphs,
        ...(url === undefined ? [] : [`[${input.brief.cta.label}](${url})`]),
      ].join('\n\n');
      const entry: TextOutput = { kind: 'changelog', locale, markdown };
      outputs.push(
        input.gifPath === undefined ? entry : embedGif(entry, input.gifPath, input.brief.claim),
      );
    }

    if (draft.newsletter !== null) {
      const key = `newsletter:${locale}`;
      const title = guard(key, 'title', draft.newsletter.title);
      const button = guard(key, 'button', draft.newsletter.button);
      const paragraph = guard(key, 'paragraph', draft.newsletter.paragraph);
      const lengthFlags: OutputFlag[] = [];
      flagGroups.push(lengthFlags);
      jobs.push({
        text: paragraph,
        measureOf: (text) => measureLength(text, 'newsletter', locale),
        shorten: async (current, measure) => shorten(current, measure, measure.limit),
      });
      finish.push((fitted) => {
        if (!fitted.measure.ok) {
          lengthFlags.push({
            output: key,
            field: 'paragraph',
            text: `${String(fitted.measure.count)} > ${String(fitted.measure.limit)} ${fitted.measure.unit}`,
            reason: 'length',
          });
        }
        const url = link('email', 'owned', 'newsletter');
        const markdown = [
          `### ${title}`,
          fitted.text,
          ...(url === undefined ? [] : [`[${button}](${url})`]),
        ].join('\n\n');
        const html = [
          `<h3>${escapeHtml(title)}</h3>`,
          `<p>${escapeHtml(fitted.text)}</p>`,
          ...(url === undefined
            ? []
            : [
                `<p><a href="${escapeHtml(url)}" style="display:inline-block;padding:12px 20px;background:#111827;color:#ffffff;text-decoration:none;border-radius:8px">${escapeHtml(button)}</a></p>`,
              ]),
        ].join('\n');
        const blurb: TextOutput = { kind: 'newsletter', locale, markdown, html };
        outputs.push(
          input.gifPath === undefined ? blurb : embedGif(blurb, input.gifPath, input.brief.claim),
        );
      });
    }
  });
  const fitted = await enforceAll(jobs);
  fitted.forEach((result, index) => finish[index]?.(result));
  flags.push(...flagGroups.flat());
  calls.push(...callsByLocale.flat());

  const validated = outputs.map((output) => TextOutputSchema.parse(output));
  validated.sort((a, b) => textOutputKey(a).localeCompare(textOutputKey(b)));
  return { data: { outputs: validated, flags, skipped }, calls };
}
