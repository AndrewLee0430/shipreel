import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import type { KitOptions, ResearchOptions } from '@shipreel/cli';
import type { Intent, LlmCall, MusicMood, Ratio, TransitionLevel } from '@shipreel/schema';
import {
  MusicMoodSchema,
  RatioSchema,
  toStepOutput,
  TransitionLevelSchema,
} from '@shipreel/schema';

import { pipeline } from './pipeline';
import type { UploadRecord } from './uploads';
import { uploadPath } from './uploads';

// A thread turn → the CLI's argument parser (the one place that validates inputs), so the web and the CLI accept
// exactly the same kits. Uploads were validated when their chips appeared (`uploads.ts`); here they are copied into
// the kit folder. Chips are authoritative for the formats and the music; the router's locale and facts ride along
// as `--locales` and `--fact`, and its result is saved as `steps/intent.json` (UX3 Step 3).

/** Browsers submit textarea values with CRLF line endings; the pipeline (and its fixtures) use LF. */
export const text = (value: FormDataEntryValue | null): string =>
  typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';

const lines = (value: FormDataEntryValue | null): string[] =>
  text(value)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

const list = (form: FormData, field: string): string[] =>
  form
    .getAll(field)
    .filter((entry): entry is string => typeof entry === 'string')
    .flatMap((entry) => entry.split(',').map((item) => item.trim()))
    .filter((item) => item !== '');

export class FormError extends Error {
  override readonly name = 'FormError';
}

/** The composer's chips, read from a turn form. */
export interface TurnChips {
  readonly videoRatios: readonly Ratio[];
  readonly carousel: boolean;
  readonly music: MusicMood;
}

export function chipsFromForm(form: FormData): TurnChips {
  const ratios = list(form, 'video').map((value) => {
    const parsed = RatioSchema.safeParse(value);
    if (!parsed.success) {
      throw new FormError(`${value} is not a ratio we make. Pick 16:9, 9:16 or 4:5.`);
    }
    return parsed.data;
  });
  const music = MusicMoodSchema.safeParse(text(form.get('music')) || 'upbeat');
  if (!music.success) {
    throw new FormError('Pick Upbeat, Calm or None for the music.');
  }
  return { videoRatios: ratios, carousel: form.get('carousel') === 'on', music: music.data };
}

/** Kit id: a timestamp plus the first words of the text, unique per second. */
export async function kitIdFor(updateText: string, now: Date): Promise<string> {
  const { slug } = await pipeline();
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, '')
    .replace('T', '-');
  const words = updateText.split(/\s+/).slice(0, 4).join(' ');
  return `${stamp}-${slug(words).slice(0, 32) || 'kit'}`;
}

export interface TurnInputs {
  readonly text: string;
  readonly productUrl: string;
  readonly referenceUrl: string;
  readonly ctaUrl: string;
  readonly language: string;
  readonly uploads: readonly UploadRecord[];
  readonly logo?: UploadRecord;
  readonly chips: TurnChips;
  /** The thread's transition level (Q2: kept for later create turns); default when absent. */
  readonly transitions: TransitionLevel;
}

/** Reads a turn form: text, URLs, chips and the uploads by id. Unknown upload ids are refused. */
export function turnInputs(form: FormData, store?: Map<string, UploadRecord>): TurnInputs {
  const uploads: UploadRecord[] = [];
  let logo: UploadRecord | undefined;
  for (const id of list(form, 'uploadIds')) {
    const record = uploadPath(id, store);
    if (record === undefined) {
      throw new FormError('One of the attached files is gone. Attach it again.');
    }
    if (record.kind === 'logo') {
      logo = record;
    } else {
      uploads.push(record);
    }
  }
  return {
    text: text(form.get('text')),
    productUrl: text(form.get('productUrl')),
    referenceUrl: text(form.get('referenceUrl')),
    ctaUrl: text(form.get('ctaUrl')),
    language: text(form.get('language')) || 'auto',
    uploads,
    ...(logo === undefined ? {} : { logo }),
    chips: chipsFromForm(form),
    transitions: TransitionLevelSchema.safeParse(text(form.get('transitions'))).data ?? 'default',
  };
}

/**
 * Writes the kit folder (text, copies of the uploads, the router's `steps/intent.json`) and builds the CLI options
 * for a "create" turn. Throws `ArgsError` (from `parseKitArgs`) or `FormError` for anything that cannot run.
 */
export async function kitOptionsFromTurn(
  inputs: TurnInputs,
  intent: Intent | undefined,
  outRoot: string,
  now: Date = new Date(),
  routerCalls: readonly LlmCall[] = [],
): Promise<KitOptions> {
  const { ArgsError, parseKitArgs } = await pipeline();
  if (inputs.text === '' && inputs.uploads.length === 0 && inputs.productUrl === '') {
    throw new ArgsError('Write what you shipped, or attach a recording, or add your website.');
  }
  const kitId = await kitIdFor(inputs.text || 'kit', now);
  const kitDir = join(outRoot, kitId);
  const inputDir = join(kitDir, 'input');
  await mkdir(inputDir, { recursive: true });
  await mkdir(join(kitDir, 'steps'), { recursive: true });
  await writeFile(join(inputDir, 'update.md'), `${inputs.text}\n`);
  if (intent !== undefined) {
    await writeFile(
      join(kitDir, 'steps', 'intent.json'),
      `${JSON.stringify(
        toStepOutput({
          step: 'intent',
          kitId,
          createdAt: now.toISOString(),
          data: intent,
          llmCalls: routerCalls,
        }),
        null,
        2,
      )}\n`,
    );
  }
  const argv: string[] = [
    '--update',
    'input/update.md',
    '--kit-id',
    kitId,
    '--out',
    '.',
    '--autopilot',
  ];
  if (intent !== undefined) {
    // The router already ran for this turn: the run loads `steps/intent.json` (its call counts in cost.json).
    argv.push('--intent', '--from', 'ingest.upload');
  }
  for (const [index, upload] of inputs.uploads.entries()) {
    const name = `${String(index + 1)}-${basename(upload.path)}`;
    await copyFile(upload.path, join(inputDir, name));
    argv.push(upload.kind === 'recording' ? '--recording' : '--screenshot', `input/${name}`);
  }
  if (inputs.logo !== undefined) {
    const name = `logo-${basename(inputs.logo.path)}`;
    await copyFile(inputs.logo.path, join(inputDir, name));
    argv.push('--logo', `input/${name}`);
  }
  if (inputs.productUrl !== '') {
    argv.push('--url', inputs.productUrl);
  }
  if (inputs.referenceUrl !== '') {
    argv.push('--reference', inputs.referenceUrl);
  }
  if (inputs.ctaUrl !== '') {
    argv.push('--cta', inputs.ctaUrl);
  }
  // Chips are authoritative. No video and no carousel means a text-only kit with the default copy.
  argv.push('--video', inputs.chips.videoRatios.join(',') || 'none');
  if (inputs.chips.carousel) {
    argv.push('--carousel');
  }
  argv.push('--copy', 'x,linkedin');
  argv.push('--music', inputs.chips.music);
  if (inputs.transitions !== 'default') {
    argv.push('--transitions', inputs.transitions);
  }
  // The kit follows the language of the text (the router's locale, or the text's own script without a router).
  const locale =
    inputs.language !== 'auto'
      ? inputs.language
      : (intent?.locale ?? (await pipeline()).detectLocale(inputs.text));
  argv.push('--locales', locale);
  for (const fact of intent?.userProvidedFacts ?? []) {
    argv.push('--fact', fact);
  }
  return parseKitArgs(argv, kitDir);
}

/**
 * Without a website, what "Find angles" reads instead (UX3.1): notes (the turn's text, else the last kit's update
 * text) and frames (recordings attached to this turn, else the last kit's saved frames and logo).
 */
export interface NotesSource {
  readonly notes?: string;
  readonly recordings?: readonly string[];
  readonly kitDir?: string;
}

/**
 * "Find angles": the thread's website, the text as notes, the competitors typed in the text or the field. Without a
 * website, the notes and recording only (no capture, no competitors).
 */
export async function researchOptionsFromTurn(
  inputs: Pick<TurnInputs, 'text' | 'productUrl' | 'referenceUrl' | 'language'>,
  competitorUrls: readonly string[],
  outRoot: string,
  now: Date = new Date(),
  source: NotesSource = {},
): Promise<ResearchOptions> {
  const { ArgsError, parseResearchArgs, slug } = await pipeline();
  const notes = inputs.text || (source.notes ?? '');
  const recordings = source.recordings ?? [];
  if (
    inputs.productUrl === '' &&
    notes === '' &&
    recordings.length === 0 &&
    source.kitDir === undefined
  ) {
    throw new ArgsError(
      'Write what you shipped or attach a recording first, or add your website for competitor research.',
    );
  }
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, '')
    .replace('T', '-');
  const host =
    inputs.productUrl === ''
      ? 'notes'
      : (inputs.productUrl.replace(/^[a-z]+:\/\//i, '').split('/')[0] ?? 'site');
  const id = `${stamp}-research-${slug(host).slice(0, 32)}`;
  const dir = join(outRoot, id);
  await mkdir(join(dir, 'input'), { recursive: true });
  const argv = ['--kit-id', id, '--out', '.'];
  if (inputs.productUrl !== '') {
    argv.push('--url', inputs.productUrl);
    for (const competitor of competitorUrls.slice(0, 3)) {
      argv.push('--competitor', competitor);
    }
  } else {
    for (const recording of recordings) {
      argv.push('--recording', recording);
    }
    if (source.kitDir !== undefined) {
      argv.push('--kit', source.kitDir);
    }
  }
  if (notes !== '') {
    await writeFile(join(dir, 'input', 'notes.md'), `${notes}\n`);
    argv.push('--notes', 'input/notes.md');
  }
  if (inputs.referenceUrl !== '') {
    argv.push('--reference', inputs.referenceUrl);
  }
  if (inputs.language !== 'auto') {
    argv.push('--locale', inputs.language);
  } else {
    argv.push('--locale', (await pipeline()).detectLocale(notes));
  }
  return parseResearchArgs(argv, dir);
}

/** Competitor URLs mentioned in a text: bare domains and http(s) links other than the product's own. */
export function competitorsIn(textValue: string, productUrl: string): string[] {
  const own =
    productUrl
      .replace(/^[a-z]+:\/\//i, '')
      .split('/')[0]
      ?.toLowerCase() ?? '';
  const found = new Set<string>();
  for (const match of textValue.matchAll(
    /\b(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?:\/\S*)?/giu,
  )) {
    const host = (match[1] ?? '').toLowerCase();
    if (host !== '' && host !== own && !host.endsWith(`.${own}`)) {
      found.add(`https://${host}`);
    }
  }
  return [...found].slice(0, 3);
}

/** Lines of a textarea field as URLs. */
export { lines as linesOf };
