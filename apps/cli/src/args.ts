import { basename, extname, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import type { TemplateName } from '@shipreel/compositions';
import { TEMPLATE_VERSIONS } from '@shipreel/compositions';
import type {
  AnglePrefill,
  AssetMasks,
  HookPlatform,
  Locale,
  MusicMood,
  OutputSelection,
  PlanId,
  Ratio,
  StyleMode,
  TransitionLevel,
} from '@shipreel/schema';
import {
  COMPETITOR_URLS_MAX,
  CopyPlatformSchema,
  defaultOutputSelection,
  HexColorSchema,
  HOOK_OPTIONS_PER_PLATFORM,
  HookPlatformSchema,
  HttpUrlSchema,
  ImageCardRatioSchema,
  inputLevel,
  LocaleSchema,
  MusicMoodSchema,
  outputSelectionSchemaFor,
  PlanIdSchema,
  RatioSchema,
  TransitionLevelSchema,
  UPLOAD_LIMITS,
} from '@shipreel/schema';
import type { z } from 'zod';

import type { SkillAgent, SkillTarget } from './skill.js';
import { SKILL_AGENTS } from './skill.js';

// Command-line arguments → validated options. Pure: no file reads; paths are resolved against `cwd`.

export class ArgsError extends Error {
  override readonly name = 'ArgsError';
}

/** Steps a run can resume from; earlier steps are loaded from `<out>/steps/*.json` (EVALS §3.3). */
/** `ingest.upload` reuses only a saved `steps/intent.json` (a UI that ran the router itself, UX3). */
export const RESUME_STEPS = [
  'ingest.upload',
  'analyze',
  'brief',
  'storyboard',
  'render',
  'copy',
] as const;
export type ResumeStep = (typeof RESUME_STEPS)[number];

export interface KitUpload {
  readonly id: string;
  readonly path: string;
  readonly kind: 'recording' | 'screenshot';
}

export interface KitOptions {
  readonly kitId: string;
  readonly updateFile: string;
  readonly uploads: readonly KitUpload[];
  readonly productUrl?: string;
  /** Reference site: style only, never its logo, text or images (PRD F-15). */
  readonly referenceUrl?: string;
  readonly ctaUrl?: string;
  readonly facts: readonly string[];
  readonly competitorUrls: readonly string[];
  readonly masksFile?: string;
  /** Uploaded logo (png or svg); overrides the captured logo (PRD v1.8 F-1). */
  readonly logoFile?: string;
  /** Tone hints for the brief and copy prompts when the run does not parse them itself (re-renders). */
  readonly toneHints?: readonly string[];
  /** "Use this angle" (UX4, T30): the chosen angle, a typed input of brief and copy. Never a fact source. */
  readonly angle?: AnglePrefill;
  /** Overrides the brand colors inferred from the frames or the product URL (PRD F-1: the brand kit is editable). */
  readonly brandColors?: readonly string[];
  readonly selection: OutputSelection;
  /** Absent: changelog for a 16:9 video with ≥ 2 key moments, else feature-drop (Q3, `defaultTemplate`). */
  readonly template?: TemplateName;
  /**
   * The selection the default template rule reads when it differs from `selection` (absent: `selection`). The eval
   * runner renders key stills instead of videos, so it drops the video ratios but keeps the case's chips here.
   */
  readonly templateSelection?: OutputSelection;
  /** 'creative' picks bolder shots (PRD F-15; MVP since PRD v1.7). */
  readonly mode: StyleMode;
  readonly plan: PlanId;
  readonly outDir: string;
  /** Pre-confirms the brief and storyboard; red flags still stop the run (`--yes`). */
  readonly yes: boolean;
  /**
   * Render directly (PRD v1.8 principle 3, `--autopilot`): no confirmation stops, no preview stills; the brief is
   * strict about facts and red flags are reported with the result instead of stopping.
   */
  readonly autopilot: boolean;
  /**
   * Read the output request out of the update text with the `intent` step (`--intent`, PRD v1.8 F-2). The explicit
   * flags listed here override what the text says; `selection`, `template`, `mode` and `locales` hold them.
   */
  readonly intent?: {
    /** `--locales` was given, so the router's locale does not apply. */
    readonly locales: boolean;
  };
  /** Music chip (UX3): which library pool the storyboard picks from; `none` leaves the video without music. */
  readonly musicMood?: MusicMood;
  /**
   * A music edit on a saved storyboard (UX3.1, `--music` with `--from render`), relative to its current track:
   * `calm` = one step calmer, `upbeat` = one step livelier, `none` = silent. Never repeats the current track; at the
   * calm (or lively) end the track stays and the log says so. Other resumed runs keep the saved track.
   */
  readonly musicChange?: MusicMood;
  /**
   * Whole-video transition level (Q2, `--transitions`): 'varied' re-times cuts onto the beat with bolder recipes and
   * the whole transition pool, 'fewer' keeps cuts and short crossfades, at render time; 'default' is the saved
   * storyboard as it is. Unset keeps the saved storyboard's level.
   */
  readonly transitions?: TransitionLevel;
  /**
   * Mask changes per asset from the results page (S7-W2 R1): each asset given gets this set, the others keep the
   * kit's saved masks (`masks.json`). `masksFile` (`--masks`) replaces the whole set instead.
   */
  readonly masks?: AssetMasks;
  /** A storyboard rebuilt in code keeps the saved storyboard's track and sound effects (results-page Apply, masks). */
  readonly keepAudio?: boolean;
  /** The kit's current GIF (relative to the kit folder), for a copy-only re-run to embed (S7-W2). */
  readonly gifFile?: string;
  readonly from?: ResumeStep;
  /** Save LLM responses as MOCK_LLM fixtures (real runs only). */
  readonly record: boolean;
  /**
   * Who answers the AI steps (`--brain`, D48): OpenRouter (default; MOCK_LLM replays as before) or the user's own agent
   * through request / answer files in `<out>/handoff/` (ARCHITECTURE §9.3; no LLM_API_KEY). Absent: openrouter.
   */
  readonly brain?: Brain;
  /** One JSON result on stdout, every log line on stderr (T42 `--json`; its schema: `pnpm cli schema result`). */
  readonly json?: boolean;
  /** Key stills of each rendered video and one contact sheet in `<out>/stills/` (T42 `--stills`). */
  readonly stills?: boolean;
}

export const BRAINS = ['openrouter', 'agent'] as const;
export type Brain = (typeof BRAINS)[number];

/**
 * `pnpm cli edit` (T44, I18): a text edit or hook switch on a finished kit folder, with the 20 s preview's and the results
 * page's rules (PRD F-4, F-5). No edit flag: list the kit's editable lines and hooks.
 */
export interface EditOptions {
  readonly kitDir: string;
  readonly claim?: string;
  readonly cta?: string;
  /** A scene's line in the primary locale, by scene id (`--caption <sceneId>=<text>`). */
  readonly captions: readonly { readonly sceneId: string; readonly text: string }[];
  /** The hook a platform's post opens with, 1–3 as listed (`--hook <platform>=<n>`). */
  readonly hooks: readonly { readonly platform: HookPlatform; readonly option: number }[];
  /** Absent: the brain the kit was made with. */
  readonly brain?: Brain;
  readonly json: boolean;
}

export interface ResearchOptions {
  readonly kitId: string;
  /** Absent: angles from the notes and the recording only (UX3.1; no capture, no competitors). */
  readonly productUrl?: string;
  readonly notesFile?: string;
  /** Without a website: recordings to read frames from (`--recording`). */
  readonly recordings?: readonly string[];
  /** Without a website: a kit folder whose saved frames and logo are reused (`--kit`). */
  readonly kitDir?: string;
  /** Without a website: a logo image (png or jpg). */
  readonly logoFile?: string;
  readonly competitorUrls: readonly string[];
  readonly referenceUrl?: string;
  readonly locale: Locale;
  readonly outDir: string;
  readonly record: boolean;
}

export interface MatrixOptions {
  readonly kitDirs: readonly string[];
  readonly outDir: string;
  readonly plan: PlanId;
  readonly templates: readonly TemplateName[];
  readonly ratios: readonly Ratio[];
}

export const USAGE = `ShipReel CLI: a release kit from a screen recording and your notes, on this machine

Usage:
  pnpm cli kit --update <notes.md> [--recording <file>]... [--screenshot <file>]... [options]
  pnpm cli edit --kit <dir> [--claim <text>] [--cta <text>] [--caption <sceneId>=<text>]...
                [--hook <platform>=<1-3>]... [--brain openrouter|agent] [--json]
                (change a finished kit's text, then re-render what it shows; no edit flag: list the lines)
  pnpm cli matrix --kit <kit dir>... [--out <dir>] [--plan free] [--templates a,b] [--ratios 16:9,9:16,4:5]
  pnpm cli research --url <product url> [--notes <file>] [--competitor <url>]... [--reference <url>] [--locale en|zh-TW] [--out <dir>]
  pnpm cli doctor [--brain openrouter|agent] [--json]   (can this machine make a kit? set / missing, never values)
  pnpm cli schema <name> | --list   (JSON Schema of a handoff answer, a step file, the --json result or doctor)
  pnpm cli skill install (--claude | --codex | --all) (--project <dir> | --user) [--force]
                         (copy skills/shipreel into the agent's skills folder, this clone's path written in)
  pnpm cli disk [--prune [--yes]]   (also: pnpm disk)
  pnpm cli experiment competitors [--url <product url>]...   (S7-W4 experiment: live calls, writes evals/experiments/competitor-discovery.md)

kit inputs:
  --update <file>        Update text (markdown or plain text, at most 5,000 characters)
  --recording <file>     Screen recording (mp4, mov, webm; at most 90 s); repeatable
  --screenshot <file>    Screenshot (png, jpg); repeatable, at most 10
  --url <url>            Product URL to capture (public pages only; blocked pages are skipped)
  --reference <url>      Reference site whose style (font class, light/dark, radius, density) the templates follow
  --cta <url>            Call-to-action link (defaults to --url)
  --fact <text>          A fact the copy may state (numbers, comparisons) that the notes do not hold; repeatable.
                         Every sentence of the notes with a number or comparison is a fact already
  --competitor <url>     Competitor URL, used only to keep its name out; repeatable, at most 3
  --masks <file>         Mask boxes: {"assetFile", "masks": [[x, y, w, h]]} or an array of them
  --brand-color <hex>    Brand color, e.g. #4f46e5; repeatable, at most 3 (default: inferred)
  --logo <file>          Logo (png or svg); overrides the logo captured from --url

kit outputs (no format flag = 16:9 video + carousel + X and LinkedIn copy):
  --video <ratios>       16:9,9:16,4:5 (or none)
  --carousel             Carousel PNG pages + PDF
  --card <ratios>        Image cards: 16:9,4:5
  --gif                  GIF + silent MP4 of the proof moment (needs a recording)
  --copy <platforms>     x,linkedin,threads,instagram,shorts
  --changelog            Changelog entry
  --newsletter           Newsletter blurb
  --locales <list>       en, zh-TW or en,zh-TW (default en; the first is primary)
  --template <name>      feature-drop | improvements | integration | changelog (default: changelog when a 16:9
                         video is asked for and the recording has 2+ key moments, else feature-drop)
  --creative             Bolder shots from the shot library (default: calm shots only)
  --transitions <level>  fewer | default | varied: fewer = cuts and short crossfades, gentle camera moves;
                         varied = cuts on the music beat, bolder moves, a different transition at every cut
                         (render-time; with --from render it re-renders the videos only)
  --plan <plan>          free | single_kit | team | studio (default team; free = 720p + watermark)

kit run control:
  --intent               Route the update text with the cheap model (locale and verbatim facts); formats always
                         come from the flags (UX3: chips are authoritative)
  --music <mood>         upbeat | calm | none: the library pool the storyboard picks from (default: every track);
                         with --from render, one step livelier | calmer than the saved track, or silent
  --autopilot            Render directly (PRD v1.8 principle 3): no confirmation and no preview stills before the
                         render (--stills still writes key stills after it); flags are reported
  --out <dir>            Output folder (default out/<kit id>)
  --kit-id <id>          Kit id (default: the update file name)
  --yes, -y              Pre-confirm the brief and storyboard; red-flagged claims still stop the run
  --from <step>          Reuse saved steps before <step>: ingest.upload | analyze | brief | storyboard | render | copy
  --record               Save LLM responses as MOCK_LLM fixtures (with MOCK_LLM=false)
  --brain <brain>        openrouter (default; MOCK_LLM=true replays fixtures) | agent: no model call and no
                         LLM_API_KEY; each AI step writes <out>/handoff/<task>-<n>.request.json for your own coding
                         agent, the run stops with exit code 5, the agent writes <task>-<n>.answer.json and re-runs
                         the printed command. Answers pass the same schemas and guardrails; the frames and text go
                         to your agent's model provider (ARCHITECTURE §9.3)
  --json                 Print one JSON result on stdout (logs go to stderr): status, exitCode, files, pending
                         requests and the continue command on exit 5, flags, stills, cost (pnpm cli schema result).
                         Use pnpm -s cli, or node apps/cli/dist/main.js, so pnpm adds nothing to stdout
  --stills               After the render: the key stills of each video (every scene with its lines fully shown)
                         and one contact sheet in <out>/stills/; no terminal needed

research (PRD F-4 Research mode: a Launch angles report; URLs without a scheme get https://):
  --url <url>            Product URL (captured with the ordinary rules, blocked pages are skipped); without it
                         the angles come from --notes and --recording / --kit only (no competitors)
  --notes <file>         Your notes: the only source of numbers and comparisons in the angles
  --competitor <url>     Competitor URL; repeatable, at most 3; only its public pages are read
  --reference <url>      Reference site for tone (its wording is never reused)
  --locale <locale>      en or zh-TW (default en)
  --recording <file>     Without --url: a screen recording to read frames from; repeatable
  --kit <dir>            Without --url: reuse a kit folder's frames and logo
  --logo <file>          Without --url: the logo (png or jpg)
  --out <dir>            Output folder (default out/research-<host>)
  --kit-id <id>          Id for the report (default research-<host>)
  --record               Save LLM responses as MOCK_LLM fixtures (with MOCK_LLM=false)

exit codes: 0 done or declined · 1 failure · 2 bad arguments or input · 3 red flags under --yes · 4 OpenRouter
  credit limit · 5 answer needed (--brain agent: answer the request files, then re-run)

edit (the 20 s preview's and the results page's rules, PRD F-4, F-5; each change is a new version in steps/brief.json):
  --kit <dir>            A kit folder written by pnpm cli kit (it reads the kit's arguments from <dir>/kit-args.json)
  --claim <text>         The claim; --cta <text>: the call to action (the button text, not the link)
  --caption <id>=<text>  A scene's line in the kit's first locale, by scene id (no edit flag lists them with their
                         limits); repeatable. A line over its limit, or emptied where it may not be, is refused (exit 2)
  --hook <platform>=<n>  Write that platform's post again, opening with its hook n (1-3, as listed); a hook with a red
                         flag cannot be chosen
  --brain <brain>        Who translates the edit into the kit's other locales and writes the post again (default: the
                         brain the kit was made with); one-locale text edits make no model call
  --json                 One JSON result on stdout (pnpm cli schema edit)
  A number typed in the edit is the user's own and counts as a fact; a comparison or a competitor name in the new
  line is refused (exit 3) and nothing is saved. After a text edit the videos, the carousel, the cards and the GIF are
  rendered again from the edited text (no posts are rewritten); after a hook switch only that post is written again.
  Run the same edit again to finish one that stopped (exit 5 or a failure): files already up to date are reused.

skill install (the agent skill, skills/shipreel/SKILL.md):
  --claude               Claude Code: <project>/.claude/skills/shipreel or ~/.claude/skills/shipreel
  --codex                Codex: <project>/.agents/skills/shipreel or ~/.agents/skills/shipreel
  --all                  Every agent above
  --project <dir>        Install into that project folder; --user: into your home folder (every project)
  --force                Replace a folder that holds something else (another skill, an older copy); without it
                         such a folder stops the install (exit 1) and nothing is written

disk (P0-4: where the disk goes):
  --prune                Delete stale Remotion / ShipReel temp folders (older than 1 day), older bundles, the webpack
                         cache, kit render copies older than 14 days and the MP4s of all but the two newest eval
                         runs (imported benchmarks keep theirs), after a confirmation listing them. Kit outputs
                         and eval reports are never deleted.
  --yes, -y              Delete without asking
`;

function list(value: string | undefined): string[] {
  if (value === undefined || value.trim() === '' || value.trim() === 'none') {
    return [];
  }
  return value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
}

function parseEach<T>(values: readonly string[], schema: z.ZodType<T>, flag: string): T[] {
  return values.map((value) => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      throw new ArgsError(`${flag}: "${value}" is not allowed`);
    }
    return parsed.data;
  });
}

function oneOf<T extends string>(
  value: string | undefined,
  allowed: readonly T[],
  fallback: T,
  flag: string,
): T {
  if (value === undefined) {
    return fallback;
  }
  if (!(allowed as readonly string[]).includes(value)) {
    throw new ArgsError(`${flag} must be one of: ${allowed.join(', ')}`);
  }
  return value as T;
}

/** Adds https:// to a URL typed without a scheme (PRD v1.8 F-2). */
export function withScheme(value: string): string {
  const trimmed = value.trim();
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

function url(value: string | undefined, flag: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const candidate = withScheme(value);
  if (!HttpUrlSchema.safeParse(candidate).success) {
    throw new ArgsError(`${flag} must be an http(s) URL`);
  }
  return candidate;
}

/** Kit id from a file name: lowercase letters, digits and dashes. */
export function slug(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned === '' ? 'kit' : cleaned;
}

const TEMPLATES = Object.keys(TEMPLATE_VERSIONS) as TemplateName[];

/** Runs node:util parseArgs, turning its errors (unknown option, missing value) into ArgsError. */
function guarded<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    throw new ArgsError(error instanceof Error ? error.message : String(error));
  }
}

export function parseKitArgs(argv: readonly string[], cwd: string): KitOptions {
  const { values, positionals } = guarded(() =>
    parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        update: { type: 'string' },
        recording: { type: 'string', multiple: true },
        screenshot: { type: 'string', multiple: true },
        url: { type: 'string' },
        reference: { type: 'string' },
        cta: { type: 'string' },
        fact: { type: 'string', multiple: true },
        competitor: { type: 'string', multiple: true },
        masks: { type: 'string' },
        'brand-color': { type: 'string', multiple: true },
        logo: { type: 'string' },
        video: { type: 'string' },
        carousel: { type: 'boolean' },
        card: { type: 'string' },
        gif: { type: 'boolean' },
        copy: { type: 'string' },
        changelog: { type: 'boolean' },
        newsletter: { type: 'boolean' },
        locales: { type: 'string' },
        template: { type: 'string' },
        creative: { type: 'boolean' },
        music: { type: 'string' },
        transitions: { type: 'string' },
        plan: { type: 'string' },
        out: { type: 'string' },
        'kit-id': { type: 'string' },
        from: { type: 'string' },
        yes: { type: 'boolean', short: 'y' },
        autopilot: { type: 'boolean' },
        intent: { type: 'boolean' },
        record: { type: 'boolean' },
        brain: { type: 'string' },
        json: { type: 'boolean' },
        stills: { type: 'boolean' },
      },
    }),
  );
  if (positionals.length > 0) {
    throw new ArgsError(`Unexpected argument: ${positionals.join(' ')}`);
  }
  if (values.update === undefined) {
    throw new ArgsError('--update <file> is required');
  }

  const recordings = (values.recording ?? []).map((path) => resolve(cwd, path));
  const screenshots = (values.screenshot ?? []).map((path) => resolve(cwd, path));
  const extension = (path: string): string => extname(path).slice(1).toLowerCase();
  for (const path of recordings) {
    if (!(UPLOAD_LIMITS.recordingExtensions as readonly string[]).includes(extension(path))) {
      throw new ArgsError(`--recording ${basename(path)}: use an mp4, mov or webm file`);
    }
  }
  for (const path of screenshots) {
    if (!(UPLOAD_LIMITS.screenshotExtensions as readonly string[]).includes(extension(path))) {
      throw new ArgsError(`--screenshot ${basename(path)}: use a png or jpg file`);
    }
  }
  const uploads: KitUpload[] = [
    ...recordings.map((path, i) => ({
      id: `rec-${String(i + 1)}`,
      path,
      kind: 'recording' as const,
    })),
    ...screenshots.map((path, i) => ({
      id: `shot-${String(i + 1)}`,
      path,
      kind: 'screenshot' as const,
    })),
  ];

  const productUrl = url(values.url, '--url');
  const referenceUrl = url(values.reference, '--reference');
  const ctaUrl = url(values.cta, '--cta');
  const competitorUrls = (values.competitor ?? []).map((value) => url(value, '--competitor') ?? '');
  if (competitorUrls.length > COMPETITOR_URLS_MAX) {
    throw new ArgsError(`--competitor: at most ${String(COMPETITOR_URLS_MAX)} URLs (PRD F-4)`);
  }

  const brandColors = parseEach(values['brand-color'] ?? [], HexColorSchema, '--brand-color');
  if (brandColors.length > 3) {
    throw new ArgsError('--brand-color: at most 3 colors (PRD F-1)');
  }

  const locales: Locale[] = parseEach(list(values.locales ?? 'en'), LocaleSchema, '--locales');
  const [primary] = locales;
  if (primary === undefined) {
    throw new ArgsError('--locales needs at least one locale');
  }
  const level = inputLevel({
    assetIds: uploads.map((upload) => upload.id),
    ...(productUrl === undefined ? {} : { productUrl }),
  });
  const formatFlags = [
    values.video,
    values.carousel,
    values.card,
    values.gif,
    values.copy,
    values.changelog,
    values.newsletter,
  ];
  const withIntent = values.intent === true;
  const chosen: OutputSelection = formatFlags.every((flag) => flag === undefined)
    ? { ...defaultOutputSelection({ locale: primary, level }), locales }
    : {
        videoRatios: parseEach(list(values.video), RatioSchema, '--video'),
        carousel: values.carousel ?? false,
        imageCardRatios: parseEach(list(values.card), ImageCardRatioSchema, '--card'),
        gif: values.gif ?? false,
        copyPlatforms: parseEach(list(values.copy), CopyPlatformSchema, '--copy'),
        changelog: values.changelog ?? false,
        newsletter: values.newsletter ?? false,
        locales,
      };
  const selection = outputSelectionSchemaFor(level).safeParse(chosen);
  if (!selection.success) {
    throw new ArgsError(selection.error.issues.map((issue) => issue.message).join('; '));
  }
  if (selection.data.gif && recordings.length === 0) {
    throw new ArgsError('--gif needs a screen recording (--recording)');
  }

  const logoFile = values.logo === undefined ? undefined : resolve(cwd, values.logo);
  if (logoFile !== undefined && !['png', 'svg'].includes(extension(logoFile))) {
    throw new ArgsError(`--logo ${basename(logoFile)}: use a png or svg file`);
  }
  const kitId = slug(values['kit-id'] ?? basename(values.update, extname(values.update)));
  const explicit: NonNullable<KitOptions['intent']> | undefined = withIntent
    ? { locales: values.locales !== undefined }
    : undefined;
  return {
    kitId,
    updateFile: resolve(cwd, values.update),
    uploads,
    ...(productUrl === undefined ? {} : { productUrl }),
    ...(referenceUrl === undefined ? {} : { referenceUrl }),
    ...(ctaUrl === undefined ? {} : { ctaUrl }),
    facts: (values.fact ?? []).map((fact) => fact.trim()).filter((fact) => fact !== ''),
    competitorUrls,
    ...(values.masks === undefined ? {} : { masksFile: resolve(cwd, values.masks) }),
    ...(logoFile === undefined ? {} : { logoFile }),
    ...(brandColors.length === 0
      ? {}
      : { brandColors: brandColors.map((color) => color.toLowerCase()) }),
    selection: selection.data,
    ...(values.template === undefined
      ? {}
      : { template: oneOf(values.template, TEMPLATES, 'feature-drop', '--template') }),
    mode: values.creative === true ? 'creative' : 'close',
    plan: oneOf(values.plan, PlanIdSchema.options, 'team', '--plan'),
    outDir: resolve(cwd, values.out ?? `out/${kitId}`),
    yes: values.yes ?? false,
    autopilot: values.autopilot ?? false,
    ...(explicit === undefined ? {} : { intent: explicit }),
    ...musicOptions(values.music, values.from),
    ...(values.transitions === undefined
      ? {}
      : {
          transitions: oneOf(
            values.transitions,
            TransitionLevelSchema.options,
            'default',
            '--transitions',
          ),
        }),
    ...(values.from === undefined
      ? {}
      : { from: oneOf(values.from, RESUME_STEPS, 'analyze', '--from') }),
    record: values.record ?? false,
    brain: oneOf(values.brain, BRAINS, 'openrouter', '--brain'),
    ...(values.json === true ? { json: true } : {}),
    ...(values.stills === true ? { stills: true } : {}),
  };
}

export interface DoctorOptions {
  readonly brain: Brain;
  readonly json: boolean;
}

export function parseDoctorArgs(argv: readonly string[]): DoctorOptions {
  const { values, positionals } = guarded(() =>
    parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: { json: { type: 'boolean' }, brain: { type: 'string' } },
    }),
  );
  if (positionals.length > 0) {
    throw new ArgsError(`Unexpected argument: ${positionals.join(' ')}`);
  }
  return {
    brain: oneOf(values.brain, BRAINS, 'openrouter', '--brain'),
    json: values.json === true,
  };
}

/** Splits `<key>=<text>` at the first `=`; the text may hold more. */
function keyed(value: string, flag: string, shape: string): [string, string] {
  const at = value.indexOf('=');
  const key = at < 0 ? '' : value.slice(0, at).trim();
  if (key === '') {
    throw new ArgsError(`${flag} "${value}": write it as ${shape}`);
  }
  return [key, value.slice(at + 1)];
}

/** `pnpm cli edit --kit <dir> …` (T44). */
export function parseEditArgs(argv: readonly string[], cwd: string): EditOptions {
  const { values, positionals } = guarded(() =>
    parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        kit: { type: 'string' },
        claim: { type: 'string' },
        cta: { type: 'string' },
        caption: { type: 'string', multiple: true },
        hook: { type: 'string', multiple: true },
        brain: { type: 'string' },
        json: { type: 'boolean' },
      },
    }),
  );
  if (positionals.length > 0) {
    throw new ArgsError(`Unexpected argument: ${positionals.join(' ')}`);
  }
  if (values.kit === undefined) {
    throw new ArgsError('--kit <dir> is required (a folder written by `pnpm cli kit`)');
  }
  const captions = (values.caption ?? []).map((value) => {
    const [sceneId, text] = keyed(value, '--caption', '<sceneId>=<text>');
    return { sceneId, text };
  });
  const sceneIds = captions.map((caption) => caption.sceneId);
  const twice = sceneIds.find((id, index) => sceneIds.indexOf(id) !== index);
  if (twice !== undefined) {
    throw new ArgsError(`--caption ${twice}: one line per scene`);
  }
  const hooks = (values.hook ?? []).map((value) => {
    const [name, number] = keyed(value, '--hook', '<platform>=<1-3>');
    const platform = HookPlatformSchema.safeParse(name);
    if (!platform.success) {
      throw new ArgsError(
        `--hook ${name}: posts with hooks are ${HookPlatformSchema.options.join(', ')}`,
      );
    }
    const option = Number(number.trim());
    if (!Number.isInteger(option) || option < 1 || option > HOOK_OPTIONS_PER_PLATFORM) {
      throw new ArgsError(
        `--hook ${name}=${number}: the hook is a number from 1 to ${String(HOOK_OPTIONS_PER_PLATFORM)}`,
      );
    }
    return { platform: platform.data, option };
  });
  const platforms = hooks.map((hook) => hook.platform);
  const again = platforms.find((platform, index) => platforms.indexOf(platform) !== index);
  if (again !== undefined) {
    throw new ArgsError(`--hook ${again}: one hook per platform`);
  }
  return {
    kitDir: resolve(cwd, values.kit),
    ...(values.claim === undefined ? {} : { claim: values.claim }),
    ...(values.cta === undefined ? {} : { cta: values.cta }),
    captions,
    hooks,
    ...(values.brain === undefined
      ? {}
      : { brain: oneOf(values.brain, BRAINS, 'openrouter', '--brain') }),
    json: values.json === true,
  };
}

export interface SkillOptions {
  readonly agents: readonly SkillAgent[];
  readonly target: SkillTarget;
  readonly force: boolean;
}

/** `pnpm cli skill install …` (T43). */
export function parseSkillArgs(argv: readonly string[], cwd: string): SkillOptions {
  const { values, positionals } = guarded(() =>
    parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        claude: { type: 'boolean' },
        codex: { type: 'boolean' },
        cursor: { type: 'boolean' },
        all: { type: 'boolean' },
        project: { type: 'string' },
        user: { type: 'boolean' },
        force: { type: 'boolean' },
      },
    }),
  );
  const [action, ...extra] = positionals;
  if (action !== 'install' || extra.length > 0) {
    throw new ArgsError(
      action === undefined || action === 'install'
        ? `Unexpected argument: ${extra.join(' ')}`
        : `Unknown skill action "${action}"; the one action is: pnpm cli skill install`,
    );
  }
  if (values.cursor === true) {
    throw new ArgsError(
      '--cursor: not offered. Its skills folder could not be confirmed in the Cursor docs (they redirect to another product); copy skills/shipreel by hand into the folder your Cursor version documents',
    );
  }
  const agents: SkillAgent[] =
    values.all === true
      ? [...SKILL_AGENTS]
      : SKILL_AGENTS.filter((agent) => values[agent] === true);
  if (agents.length === 0) {
    throw new ArgsError('Name the agent: --claude, --codex or --all');
  }
  if ((values.project === undefined) === (values.user !== true)) {
    throw new ArgsError(
      'Choose where: --project <dir> (that project only) or --user (your home folder, every project)',
    );
  }
  return {
    agents,
    target:
      values.project === undefined
        ? { kind: 'user' }
        : { kind: 'project', dir: resolve(cwd, values.project) },
    force: values.force === true,
  };
}

export interface SchemaOptions {
  /** Absent with `--list`. */
  readonly name?: string;
  readonly list: boolean;
}

export function parseSchemaArgs(argv: readonly string[]): SchemaOptions {
  const { values, positionals } = guarded(() =>
    parseArgs({ args: [...argv], allowPositionals: true, options: { list: { type: 'boolean' } } }),
  );
  if (positionals.length > 1) {
    throw new ArgsError(`Unexpected argument: ${positionals.slice(1).join(' ')}`);
  }
  const [name] = positionals;
  if (name === undefined && values.list !== true) {
    throw new ArgsError('pnpm cli schema <name> prints one schema; --list names them all');
  }
  return { ...(name === undefined ? {} : { name }), list: values.list === true };
}

/** `--music` picks the pool for a new storyboard; with `--from render` it changes the saved track (UX3.1). */
function musicOptions(
  music: string | undefined,
  from: string | undefined,
): Pick<KitOptions, 'musicMood' | 'musicChange'> {
  if (music === undefined) {
    return {};
  }
  const mood = oneOf(music, MusicMoodSchema.options, 'upbeat', '--music');
  return from === 'render' ? { musicMood: mood, musicChange: mood } : { musicMood: mood };
}

export function parseResearchArgs(argv: readonly string[], cwd: string): ResearchOptions {
  const { values, positionals } = guarded(() =>
    parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        url: { type: 'string' },
        notes: { type: 'string' },
        competitor: { type: 'string', multiple: true },
        reference: { type: 'string' },
        locale: { type: 'string' },
        out: { type: 'string' },
        'kit-id': { type: 'string' },
        record: { type: 'boolean' },
        recording: { type: 'string', multiple: true },
        kit: { type: 'string' },
        logo: { type: 'string' },
      },
    }),
  );
  if (positionals.length > 0) {
    throw new ArgsError(`Unexpected argument: ${positionals.join(' ')}`);
  }
  const productUrl = url(values.url, '--url');
  const recordings = (values.recording ?? []).map((file) => resolve(cwd, file));
  if (
    productUrl === undefined &&
    values.notes === undefined &&
    recordings.length === 0 &&
    values.kit === undefined
  ) {
    throw new ArgsError(
      '--url <product url> is required, or --notes / --recording / --kit for angles without a website',
    );
  }
  if (productUrl !== undefined && (recordings.length > 0 || values.kit !== undefined)) {
    throw new ArgsError('--recording and --kit are for angles without a website; drop --url');
  }
  const competitorUrls = (values.competitor ?? []).map((value) => url(value, '--competitor') ?? '');
  if (competitorUrls.length > COMPETITOR_URLS_MAX) {
    throw new ArgsError(`--competitor: at most ${String(COMPETITOR_URLS_MAX)} URLs (PRD F-4)`);
  }
  const referenceUrl = url(values.reference, '--reference');
  const locale = oneOf(values.locale, LocaleSchema.options, 'en', '--locale');
  const kitId = slug(
    values['kit-id'] ??
      (productUrl === undefined ? 'research-notes' : `research-${new URL(productUrl).hostname}`),
  );
  return {
    kitId,
    ...(productUrl === undefined ? {} : { productUrl }),
    ...(values.notes === undefined ? {} : { notesFile: resolve(cwd, values.notes) }),
    ...(recordings.length === 0 ? {} : { recordings }),
    ...(values.kit === undefined ? {} : { kitDir: resolve(cwd, values.kit) }),
    ...(values.logo === undefined ? {} : { logoFile: resolve(cwd, values.logo) }),
    competitorUrls,
    ...(referenceUrl === undefined ? {} : { referenceUrl }),
    locale,
    outDir: resolve(cwd, values.out ?? `out/${kitId}`),
    record: values.record ?? false,
  };
}

export function parseMatrixArgs(argv: readonly string[], cwd: string): MatrixOptions {
  const { values, positionals } = guarded(() =>
    parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        kit: { type: 'string', multiple: true },
        out: { type: 'string' },
        plan: { type: 'string' },
        templates: { type: 'string' },
        ratios: { type: 'string' },
      },
    }),
  );
  if (positionals.length > 0) {
    throw new ArgsError(`Unexpected argument: ${positionals.join(' ')}`);
  }
  const kitDirs = (values.kit ?? []).map((dir) => resolve(cwd, dir));
  if (kitDirs.length === 0) {
    throw new ArgsError('--kit <kit dir> is required (a folder written by `pnpm cli kit`)');
  }
  const templates = list(values.templates ?? TEMPLATES.join(','));
  for (const template of templates) {
    oneOf(template, TEMPLATES, 'feature-drop', '--templates');
  }
  return {
    kitDirs,
    outDir: resolve(cwd, values.out ?? 'out/matrix'),
    plan: oneOf(values.plan, PlanIdSchema.options, 'free', '--plan'),
    templates: templates as TemplateName[],
    ratios: parseEach(list(values.ratios ?? '16:9,9:16,4:5'), RatioSchema, '--ratios'),
  };
}

export interface DiskOptions {
  readonly prune: boolean;
  readonly yes: boolean;
}

export function parseDiskArgs(argv: readonly string[]): DiskOptions {
  const { values, positionals } = guarded(() =>
    parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        prune: { type: 'boolean' },
        yes: { type: 'boolean', short: 'y' },
      },
    }),
  );
  if (positionals.length > 0) {
    throw new ArgsError(`Unexpected argument: ${positionals.join(' ')}`);
  }
  if (values.yes === true && values.prune !== true) {
    throw new ArgsError('--yes only goes with --prune');
  }
  return { prune: values.prune === true, yes: values.yes === true };
}
