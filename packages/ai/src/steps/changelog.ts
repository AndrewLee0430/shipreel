import type {
  KeyMoment,
  Locale,
  OutputFlag,
  Scene,
  SceneText,
  SceneTextScene,
  ShotChoice,
} from '@shipreel/schema';
import {
  CHANGELOG_FIRST_FOOTAGE_MAX_FRAME,
  CHANGELOG_MIN_FRAMES,
  countCharacters,
  LocaleSchema,
  READING_RATE,
  isVerbatimIn,
  StoryboardSchema,
  VIDEO_FPS,
  VIDEO_MAX_FRAMES_WIDE,
} from '@shipreel/schema';
import { z } from 'zod';

import { applyTextGuardrails } from '../guardrails/index.js';
import { LANGUAGE_NAMES, loadPrompt, renderPrompt } from '../prompts.js';
import type { StepConfig, StepResult } from './common.js';
import { seededRandom } from './shots.js';
import type {
  PlannedScene,
  ShowcasePlan,
  StoryboardInput,
  StoryboardResult,
} from './storyboard.js';
import {
  applyShots,
  checkSceneFacts,
  fitSceneLines,
  pickMusic,
  sceneGuardContext,
  sceneLengthFlags,
  scenesFromText,
  showcaseKeys,
  StoryboardError,
  userContent,
  withLimits,
  withoutPrimary,
} from './storyboard.js';

// The "changelog" storyboard (Q3, prompt storyboard/v2), modelled on the founder's Opus benchmark: an intro card,
// 2–3 chapters (a chapter card, then its key moments full-bleed with a lower third), an outro. The model groups the
// key moments into chapters and writes the words; code adds the brand line ("<name> · CHANGELOG"), the release month,
// the outro's "Live now" and the site's own tagline, and times everything: 16:9 runs 25–40 s (9:16 and 4:5 condense at
// render, compositions `videoForRatio`). Every text passes the same guardrails as feature-drop captions.
// Q4, prompt storyboard/v3 (the default; v2 stays selectable): the benchmark's story and labels. An optional context
// shot after the intro; chapters run context → mechanism → payoff with the brief's proof moment in the last chapter
// (footage still plays forward); short lower-third labels; checked here (lengths, no repeated text, payoff last), and
// the gateway asks again with the problems (≤ 2 retries).
// T16: `changelogSceneText` (the call, its checks, frozen lengths and limits, guardrails) runs in the brief phase;
// `changelogFromText` builds the storyboard from that text in code.

export const CHANGELOG_PROMPT_VERSIONS = ['v2', 'v3'] as const;
export type ChangelogPromptVersion = (typeof CHANGELOG_PROMPT_VERSIONS)[number];
export const CHANGELOG_PROMPT_VERSION: ChangelogPromptVersion = 'v3';

/** v3 text limits: English words / zh-TW characters (whitespace not counted). */
export const V3_LIMITS = {
  subtitle: { words: 10, characters: 18 },
  chapterTitle: { words: 4, characters: 8 },
  description: { words: 14, characters: 28 },
  label: { words: 6, characters: 12 },
} as const;

/** v3: a shorter text inside a longer one counts as a repeat from this length (words / zh-TW characters). */
const REPEAT_MIN = { words: 3, characters: 6 } as const;

/** Frames per changelog scene kind (30 fps): reading time decides within these. */
const FRAMES = {
  intro: { min: 75, max: 105 },
  chapter: { min: 54, max: 90 },
  showcase: { min: 105, max: 180, stretch: 240 },
  outro: { min: 90, max: 120, stretch: 150 },
} as const;
const ENTRANCE = 15;
/** v3 chapter cards carry a longer description (≤ 14 words) and run up to 4 s; chapter 1 keeps 3 s (A07). */
const V3_CHAPTER_MAX = 120;

const CHANGELOG_WORD: Readonly<Record<Locale, string>> = { en: 'CHANGELOG', 'zh-TW': '更新日誌' };

type Localized = Partial<Record<Locale, string>>;

interface ChangelogDraft {
  readonly title: Localized;
  readonly subtitle: Localized;
  /** v3: one key moment of the surrounding product, shown after the intro and before chapter 1. */
  readonly context?: {
    readonly momentIndex: number;
    readonly eyebrow: Localized;
    readonly caption: Localized;
  };
  readonly chapters: readonly {
    readonly title: Localized;
    readonly description: Localized;
    readonly eyebrow: Localized;
    readonly moments: readonly { readonly momentIndex: number; readonly caption: Localized }[];
  }[];
  readonly cta: Localized;
}

const LocalizedTextSchema = z.array(z.object({ locale: LocaleSchema, text: z.string() }));

/** Frames to read `text` at the A09 rate, plus the entrance. */
function reading(text: string | undefined, locale: Locale): number {
  if (text === undefined) {
    return 0;
  }
  return Math.ceil((countCharacters(text.replace(/\s+/g, '')) / READING_RATE[locale]) * VIDEO_FPS);
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/** Frames a scene needs to read every given text in every locale (the slowest locale wins). */
function needs(texts: readonly Localized[], locales: readonly Locale[]): number {
  return (
    ENTRANCE +
    Math.max(
      0,
      ...locales.map((locale) =>
        texts.reduce((sum, localized) => sum + reading(localized[locale], locale), 0),
      ),
    )
  );
}

/** The prompt version a changelog storyboard uses: the input's choice, else v3. */
export const changelogPromptVersion = (input: StoryboardInput): ChangelogPromptVersion =>
  input.storyboardPrompt ?? CHANGELOG_PROMPT_VERSION;

/** Index of the key moment nearest `proof` on the same asset, if any (how v3 finds the brief's proof moment). */
function nearestMomentIndex(
  moments: readonly KeyMoment[],
  proof: Pick<KeyMoment, 'assetId' | 'atMs'>,
): number | undefined {
  let best: { index: number; distance: number } | undefined;
  moments.forEach((moment, index) => {
    const distance = Math.abs(moment.atMs - proof.atMs);
    if (moment.assetId === proof.assetId && (best === undefined || distance < best.distance)) {
      best = { index, distance };
    }
  });
  return best?.index;
}

/** Index of the key moment that is the brief's proof moment (same asset, nearest time), if any. */
export function proofMomentIndex(input: StoryboardInput): number | undefined {
  const proof = input.brief.proofMoment;
  return proof === undefined
    ? undefined
    : nearestMomentIndex(input.understanding.keyMoments, proof);
}

/**
 * Whether a v3 changelog storyboard can exist for this proof moment (BACKLOG B12), by the checks of
 * `changelogResponseSchema`: with ≥ 2 key moments it needs ≥ 2 chapters, the proof is a moment of the last chapter,
 * so another moment plays before it, and footage plays forward (a moment may not be earlier than the moment placed
 * before it on the same asset). So some other key moment must be on another asset or no later than the proof.
 * True when there is no proof to place (fewer than 2 moments, or no moment on the proof's asset).
 */
export function changelogProofFits(
  moments: readonly KeyMoment[],
  proof: Pick<KeyMoment, 'assetId' | 'atMs'>,
): boolean {
  const index = moments.length < 2 ? undefined : nearestMomentIndex(moments, proof);
  const found = index === undefined ? undefined : moments[index];
  return (
    found === undefined ||
    moments.some(
      (moment, other) =>
        other !== index && (moment.assetId !== found.assetId || moment.atMs <= found.atMs),
    )
  );
}

/**
 * Length in the unit of the v3 limits: words in English; in zh-TW each Han character counts 1 and a Latin or number
 * word ("DailyMed", "CSV", "2026") counts 1, punctuation and spaces 0.
 */
export function textLength(text: string, locale: Locale): number {
  return locale === 'en'
    ? text.split(/\s+/).filter((word) => word !== '').length
    : (text.match(/[A-Za-z0-9]+(?:['’.-][A-Za-z0-9]+)*|[\p{L}\p{N}]/gu) ?? []).length;
}

const normalized = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** v3: two texts repeat when equal, or when the shorter (≥ 3 words / 6 characters) sits inside the longer. */
export function repeatsText(a: string, b: string, locale: Locale): boolean {
  const [x, y] = [normalized(a), normalized(b)];
  if (x === '' || y === '') {
    return false;
  }
  if (x === y) {
    return true;
  }
  const [shorter, longer] = x.length <= y.length ? [x, y] : [y, x];
  const min = locale === 'en' ? REPEAT_MIN.words : REPEAT_MIN.characters;
  const padded =
    locale === 'en' ? ` ${longer} `.includes(` ${shorter} `) : longer.includes(shorter);
  return textLength(shorter, locale) >= min && padded;
}

/** What the model writes, checked for locales, moment indexes, time order and lengths (retried on failure). */
export function changelogResponseSchema(input: StoryboardInput) {
  const version = changelogPromptVersion(input);
  const v3 = version === 'v3';
  const moments = input.understanding.keyMoments;
  const primary = input.locales[0];
  const minChapters = moments.length >= 2 ? 2 : 1;
  const proof = proofMomentIndex(input);
  const chapterSchema = z.object({
    title: LocalizedTextSchema,
    description: LocalizedTextSchema,
    eyebrow: LocalizedTextSchema,
    moments: z.array(z.object({ momentIndex: z.int(), caption: LocalizedTextSchema })),
  });
  const v2Schema = z.object({
    title: LocalizedTextSchema,
    subtitle: LocalizedTextSchema,
    chapters: z.array(chapterSchema),
    cta: LocalizedTextSchema,
  });
  const v3Schema = v2Schema.extend({
    context: z.array(
      z.object({
        momentIndex: z.int(),
        eyebrow: LocalizedTextSchema,
        caption: LocalizedTextSchema,
      }),
    ),
  });
  const toDraft = (
    wire: z.infer<typeof v2Schema> & { context?: z.infer<typeof v3Schema>['context'] },
    ctx: z.RefinementCtx,
  ): ChangelogDraft => {
    const issue = (message: string, path: (string | number)[]): void => {
      ctx.addIssue({ code: 'custom', message, path });
    };
    const localized = (
      entries: readonly { locale: Locale; text: string }[],
      path: (string | number)[],
    ): Localized => {
      const out: Localized = {};
      for (const entry of entries) {
        const text = entry.text.trim();
        if (input.locales.includes(entry.locale) && text !== '') {
          out[entry.locale] = text;
        }
      }
      const missing = input.locales.filter((locale) => out[locale] === undefined);
      if (missing.length > 0) {
        issue(`missing text for locale(s): ${missing.join(', ')}`, path);
      }
      return out;
    };
    // v3 lengths: say how long the text is and the limit, so the retry can fix it.
    const limit = (
      text: Localized,
      bound: { readonly words: number; readonly characters: number },
      what: string,
      path: (string | number)[],
    ): void => {
      if (!v3) return;
      for (const locale of input.locales) {
        const value = text[locale];
        const max = locale === 'en' ? bound.words : bound.characters;
        if (value !== undefined && textLength(value, locale) > max) {
          issue(
            `${what} (${locale}) "${value}" is too long: at most ${String(max)} ${locale === 'en' ? 'words' : 'characters'}`,
            path,
          );
        }
      }
    };
    const readable = (caption: Localized, path: (string | number)[]): void => {
      for (const locale of input.locales) {
        if (needs([caption], [locale]) > FRAMES.showcase.max) {
          issue(`caption (${locale}) is too long to read in 6 seconds`, path);
        }
      }
    };
    if (wire.chapters.length < minChapters || wire.chapters.length > 3) {
      issue(`chapters needs ${String(minChapters)} to 3 entries`, ['chapters']);
    }
    const seen = new Set<number>();
    const distinct = (index: number, path: (string | number)[]): boolean => {
      const moment = moments[index];
      if (moment === undefined || seen.has(index)) {
        issue(`momentIndex must be a distinct index 0–${String(moments.length - 1)}`, path);
        return false;
      }
      seen.add(index);
      return true;
    };

    const subtitle = localized(wire.subtitle, ['subtitle']);
    limit(subtitle, V3_LIMITS.subtitle, 'subtitle', ['subtitle']);

    let last: { assetId: string; atMs: number } | undefined;
    let context: ChangelogDraft['context'];
    const wireContext = v3 ? (wire.context ?? []) : [];
    if (wireContext.length > 1) {
      issue('context has at most 1 entry', ['context']);
    }
    const firstContext = wireContext[0];
    if (firstContext !== undefined) {
      const path = ['context', 0];
      if (distinct(firstContext.momentIndex, [...path, 'momentIndex'])) {
        if (firstContext.momentIndex === proof) {
          issue(
            `the proof moment (key moment ${String(proof)}) belongs to the last chapter, not the context shot`,
            [...path, 'momentIndex'],
          );
        }
      }
      const shown = moments[firstContext.momentIndex];
      if (shown !== undefined) {
        last = { assetId: shown.assetId, atMs: shown.atMs };
      }
      const caption = localized(firstContext.caption, [...path, 'caption']);
      readable(caption, [...path, 'caption']);
      limit(caption, V3_LIMITS.label, 'context caption', [...path, 'caption']);
      context = {
        momentIndex: firstContext.momentIndex,
        eyebrow: localized(firstContext.eyebrow, [...path, 'eyebrow']),
        caption,
      };
    }

    const chapters = wire.chapters.map((chapter, c) => {
      if (chapter.moments.length < 1 || chapter.moments.length > 2) {
        issue('each chapter needs 1 or 2 moments', ['chapters', c, 'moments']);
      }
      // Footage plays forward and never replays (showcaseScenes): moments keep recording order across the video.
      const placed = chapter.moments.map((entry, m) => {
        const path = ['chapters', c, 'moments', m];
        const moment = moments[entry.momentIndex];
        if (
          distinct(entry.momentIndex, [...path, 'momentIndex']) &&
          moment !== undefined &&
          last?.assetId === moment.assetId &&
          moment.atMs < last.atMs
        ) {
          issue(
            'keep time order: every moment must come after the moments before it (footage plays forward)',
            [...path, 'momentIndex'],
          );
        }
        if (moment !== undefined) {
          last = { assetId: moment.assetId, atMs: moment.atMs };
        }
        const caption = localized(entry.caption, [...path, 'caption']);
        readable(caption, [...path, 'caption']);
        limit(caption, V3_LIMITS.label, 'caption', [...path, 'caption']);
        return { momentIndex: entry.momentIndex, caption };
      });
      const title = localized(chapter.title, ['chapters', c, 'title']);
      const description = localized(chapter.description, ['chapters', c, 'description']);
      if (v3 && needs([description], input.locales) > V3_CHAPTER_MAX + ENTRANCE) {
        issue('chapter description is too long to read in 4 seconds', [
          'chapters',
          c,
          'description',
        ]);
      } else if (!v3 && needs([title, description], input.locales) > FRAMES.chapter.max + 30) {
        issue('chapter title and description are too long to read in 3 seconds', ['chapters', c]);
      }
      limit(title, V3_LIMITS.chapterTitle, 'chapter title', ['chapters', c, 'title']);
      limit(description, V3_LIMITS.description, 'chapter description', [
        'chapters',
        c,
        'description',
      ]);
      return {
        title,
        description,
        eyebrow: localized(chapter.eyebrow, ['chapters', c, 'eyebrow']),
        moments: placed,
      };
    });

    if (v3) {
      // Payoff last: the brief's proof moment is a moment of the last chapter.
      const final = chapters.at(-1);
      if (
        proof !== undefined &&
        final !== undefined &&
        !final.moments.some((entry) => entry.momentIndex === proof)
      ) {
        issue(
          `the last chapter is the payoff: put the proof moment (key moment ${String(proof)}) in the last chapter`,
          ['chapters', chapters.length - 1, 'moments'],
        );
      }
      // Every text says something new: the subtitle, chapter titles and descriptions and the labels never repeat.
      const texts: { text: Localized; path: (string | number)[] }[] = [
        { text: subtitle, path: ['subtitle'] },
        ...(context === undefined
          ? []
          : [{ text: context.caption, path: ['context', 0, 'caption'] }]),
        ...chapters.flatMap((chapter, c) => [
          { text: chapter.title, path: ['chapters', c, 'title'] },
          { text: chapter.description, path: ['chapters', c, 'description'] },
          ...chapter.moments.map((entry, m) => ({
            text: entry.caption,
            path: ['chapters', c, 'moments', m, 'caption'],
          })),
        ]),
      ];
      for (const locale of input.locales) {
        texts.forEach((later, j) => {
          const earlier = texts.slice(0, j).find((item) => {
            const [a, b] = [item.text[locale], later.text[locale]];
            return a !== undefined && b !== undefined && repeatsText(a, b, locale);
          });
          const repeated = earlier?.text[locale];
          if (repeated !== undefined) {
            issue(
              `"${later.text[locale] ?? ''}" (${locale}) repeats "${repeated}": every text must say something new`,
              later.path,
            );
          }
        });
      }
    }

    const cta = localized(wire.cta, ['cta']);
    if (primary !== undefined) {
      // The confirmed brief wins for the primary locale.
      cta[primary] = input.brief.cta.label;
    }
    const title = localized(wire.title, ['title']);
    checkSceneFacts(input, 'title', title, ['title'], ctx);
    checkSceneFacts(input, 'subtitle', subtitle, ['subtitle'], ctx);
    if (context !== undefined) {
      checkSceneFacts(input, 'context eyebrow', context.eyebrow, ['context', 0, 'eyebrow'], ctx);
      checkSceneFacts(input, 'context caption', context.caption, ['context', 0, 'caption'], ctx);
    }
    chapters.forEach((chapter, c) => {
      checkSceneFacts(input, 'chapter title', chapter.title, ['chapters', c, 'title'], ctx);
      checkSceneFacts(
        input,
        'chapter description',
        chapter.description,
        ['chapters', c, 'description'],
        ctx,
      );
      checkSceneFacts(input, 'chapter eyebrow', chapter.eyebrow, ['chapters', c, 'eyebrow'], ctx);
      chapter.moments.forEach((entry, m) => {
        checkSceneFacts(
          input,
          'caption',
          entry.caption,
          ['chapters', c, 'moments', m, 'caption'],
          ctx,
        );
      });
    });
    checkSceneFacts(input, 'cta', withoutPrimary(cta, primary), ['cta'], ctx);
    return {
      title,
      subtitle,
      ...(context === undefined ? {} : { context }),
      chapters,
      cta,
    };
  };
  return v3 ? v3Schema.transform(toDraft) : v2Schema.transform(toDraft);
}

/** The product name for the brand line: given, else the CTA host's first label ("vela.an-tho.com" → "Vela"). */
export function brandName(input: StoryboardInput): string {
  const given = input.productName?.trim();
  if (given !== undefined && given !== '') {
    return given;
  }
  const url = input.brief.cta.url;
  if (url === undefined) {
    return '';
  }
  try {
    const labels = new URL(url).hostname.split('.');
    const label = labels.find((part) => !['www', 'app'].includes(part)) ?? labels[0] ?? '';
    return label.charAt(0).toUpperCase() + label.slice(1);
  } catch {
    return '';
  }
}

/**
 * The scene text from the draft (T16 `sceneLimits`): intro, chapter cards with their showcases, outro; 25–40 s at
 * 16:9. Lengths come from the generated text and are frozen with their limits: the brand line and the outro tagline
 * are not editable.
 */
export function changelogSceneLimits(
  draft: ChangelogDraft,
  input: StoryboardInput,
): SceneTextScene[] {
  const locales = input.locales;
  const moments = input.understanding.keyMoments;
  const v3 = changelogPromptVersion(input) === 'v3';
  // v3: the short title is a glance, the description is read; chapter 1 keeps 3 s so footage starts by 5 s.
  let chapters = draft.chapters.map((chapter, c) => ({
    ...chapter,
    moments: [...chapter.moments],
    frames: v3
      ? clamp(
          needs([chapter.description], locales),
          FRAMES.chapter.min,
          c === 0 ? FRAMES.chapter.max : V3_CHAPTER_MAX,
        )
      : clamp(
          needs([chapter.title, chapter.description], locales) - ENTRANCE,
          FRAMES.chapter.min,
          FRAMES.chapter.max,
        ),
  }));
  let context = draft.context;
  const plan = (
    entry: { readonly momentIndex: number; readonly caption: Localized },
    chapter: number,
    eyebrow: Localized,
  ): ShowcasePlan & { chapter: number; eyebrow: Localized; momentIndex: number } => {
    const moment = moments[entry.momentIndex];
    const asset = moment === undefined ? undefined : input.assets[moment.assetId];
    if (moment === undefined || asset === undefined) {
      throw new StoryboardError(`unknown key moment ${String(entry.momentIndex)}`);
    }
    return {
      id: '',
      moment,
      asset,
      frames: clamp(needs([entry.caption], locales), FRAMES.showcase.min, FRAMES.showcase.max),
      captions: entry.caption,
      chapter,
      eyebrow,
      momentIndex: entry.momentIndex,
    };
  };
  // The context shot is chapter 0: after the intro, before the first chapter card.
  const plans = (): (ShowcasePlan & {
    chapter: number;
    eyebrow: Localized;
    momentIndex: number;
  })[] => [
    ...(context === undefined ? [] : [plan(context, 0, context.eyebrow)]),
    ...chapters.flatMap((chapter, c) =>
      chapter.moments.map((entry) => plan(entry, c + 1, chapter.eyebrow)),
    ),
  ];
  const first = chapters[0]?.frames ?? FRAMES.chapter.min;
  const introFrames = clamp(
    needs([draft.title, draft.subtitle], locales) - ENTRANCE,
    FRAMES.intro.min,
    Math.min(FRAMES.intro.max, CHANGELOG_FIRST_FOOTAGE_MAX_FRAME - first),
  );
  const tagline = input.tagline;
  let outroFrames = clamp(
    needs([draft.cta], locales) + reading(tagline, locales[0] ?? 'en'),
    FRAMES.outro.min,
    FRAMES.outro.max,
  );

  // Too long for 40 s. v2: drop the last moment (and a chapter left empty) until it fits. v3 keeps the payoff: the
  // context shot goes first, then the last moment of the earliest chapter, and never the proof moment.
  let showcases = plans();
  const total = (): number =>
    introFrames +
    outroFrames +
    chapters.reduce((sum, chapter) => sum + chapter.frames, 0) +
    showcases.reduce((sum, plan) => sum + plan.frames, 0);
  const proof = proofMomentIndex(input);
  while (total() > VIDEO_MAX_FRAMES_WIDE && showcases.length > 1) {
    if (!v3) {
      const lastChapter = chapters.at(-1);
      if (lastChapter === undefined) break;
      lastChapter.moments.pop();
    } else if (context !== undefined) {
      context = undefined;
    } else {
      const earlier = chapters.slice(0, -1).find((chapter) => chapter.moments.length > 0);
      const final = chapters.at(-1);
      const spare = final?.moments.findLastIndex((entry) => entry.momentIndex !== proof) ?? -1;
      if (earlier !== undefined) {
        earlier.moments.pop();
      } else if (final !== undefined && spare >= 0 && final.moments.length > 1) {
        final.moments.splice(spare, 1);
      } else {
        break;
      }
    }
    chapters = chapters.filter((chapter) => chapter.moments.length > 0);
    showcases = plans();
  }
  // Too short for 25 s: stretch showcases (shortest first), then the outro.
  for (let guard = 0; total() < CHANGELOG_MIN_FRAMES && guard < 200; guard += 1) {
    const shortest = [...showcases].sort((a, b) => a.frames - b.frames)[0];
    if (shortest !== undefined && shortest.frames < FRAMES.showcase.stretch) {
      shortest.frames = Math.min(
        FRAMES.showcase.stretch,
        shortest.frames + (CHANGELOG_MIN_FRAMES - total()),
      );
    } else if (outroFrames < FRAMES.outro.stretch) {
      outroFrames = Math.min(FRAMES.outro.stretch, outroFrames + (CHANGELOG_MIN_FRAMES - total()));
    } else {
      break;
    }
  }

  const placed = showcases.map((plan, index) => ({ ...plan, id: `showcase-${String(index + 1)}` }));
  const footage = (entry: (typeof placed)[number]): PlannedScene => ({
    id: entry.id,
    kind: 'showcase',
    durationFrames: entry.frames,
    momentIndex: entry.momentIndex,
    // The context shot (chapter 0) belongs to no chapter.
    ...(entry.chapter === 0 ? {} : { chapter: entry.chapter }),
    captions: entry.captions,
    eyebrow: entry.eyebrow,
  });
  const brand = brandName(input);
  const scenes: PlannedScene[] = [
    {
      id: 'intro',
      kind: 'hook',
      durationFrames: introFrames,
      captions: draft.title,
      subtitle: draft.subtitle,
      ...(brand === ''
        ? {}
        : {
            eyebrow: Object.fromEntries(
              locales.map((locale) => [locale, `${brand} · ${CHANGELOG_WORD[locale]}`]),
            ),
          }),
    },
    ...placed.filter((item) => item.chapter === 0).map(footage),
  ];
  chapters.forEach((chapter, c) => {
    scenes.push({
      id: `chapter-${String(c + 1)}`,
      kind: 'chapter',
      chapter: c + 1,
      durationFrames: chapter.frames,
      captions: chapter.title,
      subtitle: chapter.description,
    });
    scenes.push(...placed.filter((entry) => entry.chapter === c + 1).map(footage));
  });
  scenes.push({
    id: 'cta',
    kind: 'cta',
    durationFrames: outroFrames,
    captions: draft.cta,
    ...(tagline === undefined
      ? {}
      : { subtitle: Object.fromEntries(locales.map((locale) => [locale, tagline])) }),
  });
  return withLimits(
    scenes,
    locales,
    (scene, field) =>
      field === 'captions' ||
      (field === 'subtitle' && scene.kind !== 'cta') ||
      (field === 'eyebrow' && scene.id !== 'intro'),
  );
}

/** Scene list from the draft (`changelogSceneLimits`, then the clips of `scenesFromText`), before guardrails. */
export function buildChangelogScenes(draft: ChangelogDraft, input: StoryboardInput): Scene[] {
  return scenesFromText(changelogSceneLimits(draft, input), input);
}

/** Calm, benchmark-like cuts: cards fade in; the intro cuts in; showcases keep their planned recipes. */
function changelogShots(scenes: readonly Scene[]): Scene[] {
  return scenes.map((scene, index) => {
    if (scene.shot === undefined) {
      return scene;
    }
    const transition: ShotChoice['transition'] =
      index === 0
        ? 'cut'
        : scene.kind === 'chapter' || scene.kind === 'cta'
          ? 'crossfade'
          : scenes[index - 1]?.kind === 'chapter'
            ? 'crossfade'
            : scene.shot.transition;
    return { ...scene, shot: { ...scene.shot, transition } };
  });
}

/** The input with the checked tagline, or without any. */
function withTagline(input: StoryboardInput, tagline: string | undefined): StoryboardInput {
  const { tagline: unchecked, ...rest } = input;
  return tagline === undefined || unchecked === undefined ? rest : { ...rest, tagline };
}

/** The scene text of a changelog storyboard (prompt storyboard/v3, or v2 when the input asks for it). */
export async function changelogSceneText(
  input: StoryboardInput,
  config: StepConfig,
  primary: Locale,
): Promise<StepResult<SceneText>> {
  const version = changelogPromptVersion(input);
  const proof = proofMomentIndex(input);
  const system = renderPrompt(await loadPrompt('storyboard', version), {
    ...(version === 'v3' ? { proofIndex: proof === undefined ? 'none' : String(proof) } : {}),
    facts:
      input.brief.userProvidedFacts.length === 0
        ? '(none: no quantitative or comparative statements are allowed)'
        : input.brief.userProvidedFacts.map((fact) => `- ${fact}`).join('\n'),
    locales: input.locales.map((locale) => `${locale} (${LANGUAGE_NAMES[locale]})`).join(', '),
    primaryLocale: primary,
    claim: input.brief.claim,
    ctaLabel: input.brief.cta.label,
    tone:
      (input.mode ?? 'close') === 'close'
        ? 'conservative and factual, no hype.'
        : 'bolder, still factual.',
  });
  const result = await config.client.complete({
    task: 'storyboard',
    promptVersion: version,
    role: 'writer',
    system,
    user: userContent(input),
    schema: changelogResponseSchema(input),
    ...(input.strictFacts === true && input.flagAfterRetries === true
      ? { fallback: changelogResponseSchema({ ...input, strictFacts: false }) }
      : {}),
    schemaName: 'changelog_text',
    maxTokens: 4000,
    fingerprint: {
      brief: { ...input.brief, flags: [] },
      understanding: input.understanding,
      updateText: input.updateText,
      templateId: input.templateId,
      locales: input.locales,
      mode: input.mode ?? 'close',
    },
  });

  const context = sceneGuardContext(input);
  // Q4: the site's own tagline is used only when it is a verbatim quote of the captured own-site text; guardrail 1
  // treats it as backed (founder 2026-10-23), every other rule still applies and any change or flag drops it.
  let tagline = input.tagline?.trim();
  const quoted =
    tagline !== undefined &&
    input.ownSiteText !== undefined &&
    isVerbatimIn(tagline, input.ownSiteText);
  const taglineFacts = (text: string | undefined): readonly string[] =>
    quoted && text !== undefined && text === tagline ? [...context.facts, text] : context.facts;
  if (tagline !== undefined && tagline !== '' && quoted) {
    const checked = applyTextGuardrails('tagline', tagline, {
      ...context,
      facts: taglineFacts(tagline),
      locale: primary,
    });
    if (checked.flags.length > 0 || checked.text !== tagline) {
      tagline = undefined;
    }
  } else {
    tagline = undefined;
  }
  const flags: OutputFlag[] = [];
  const guard = (
    scene: SceneTextScene,
    field: 'captions' | 'eyebrow' | 'subtitle',
  ): Localized | undefined => {
    const texts = scene[field];
    if (texts === undefined) {
      return undefined;
    }
    const out: Localized = {};
    for (const [locale, text] of Object.entries(texts) as [Locale, string][]) {
      const checked = applyTextGuardrails(`scenes.${scene.id}.${field}.${locale}`, text, {
        ...context,
        ...(scene.kind === 'cta' && field === 'subtitle' ? { facts: taglineFacts(text) } : {}),
        locale,
      });
      out[locale] = checked.text;
      flags.push(...checked.flags.map((flag) => ({ output: 'storyboard', ...flag })));
    }
    return out;
  };
  // Guardrail 3 (S7-W1.2): lines over their scene's limit are shortened before the other guardrails check them.
  const fitted = await fitSceneLines(
    changelogSceneLimits(result.data, withTagline(input, tagline)),
    config.client,
    primary,
  );
  const scenes = fitted.scenes.map((scene) => {
    const eyebrow = scene.id === 'intro' ? scene.eyebrow : guard(scene, 'eyebrow');
    const subtitle = guard(scene, 'subtitle');
    return {
      ...scene,
      captions: guard(scene, 'captions') ?? scene.captions,
      ...(eyebrow === undefined ? {} : { eyebrow }),
      ...(subtitle === undefined ? {} : { subtitle }),
      ...(scene.kind === 'cta' && tagline !== undefined && subtitle !== undefined
        ? { subtitleSource: 'own-site' as const }
        : {}),
    };
  });
  return {
    data: {
      templateId: 'changelog',
      promptVersion: `storyboard/${version}`,
      variant: input.mode ?? 'close',
      locales: [...input.locales],
      scenes,
      flags: [...flags, ...sceneLengthFlags(scenes)],
    },
    calls: [result.call, ...fitted.calls],
  };
}

/** The changelog storyboard of a scene text, in code: clips, calm cuts, shots and music seeded by kit and template. */
export function changelogFromText(text: SceneText, input: StoryboardInput): StoryboardResult {
  const random = seededRandom(`${input.kitId}:${input.templateId}`);
  const scenes = changelogShots(
    applyShots(scenesFromText(text.scenes, input), input, random, showcaseKeys(text.scenes, input)),
  );
  const track = input.music === undefined ? undefined : pickMusic(scenes, input.music, random);
  const board = StoryboardSchema.parse({
    kitId: input.kitId,
    version: input.version ?? 1,
    templateId: input.templateId,
    templateVersion: input.templateVersion,
    variant: input.mode ?? 'close',
    ...(input.style === undefined ? {} : { style: input.style }),
    brandKitId: input.brandKitId,
    scenes,
    ...(track === undefined ? {} : { audio: { musicTrackId: track.id, sfx: true } }),
    ...(input.release === undefined ? {} : { release: input.release }),
  });
  return { storyboard: board, flags: text.flags };
}
