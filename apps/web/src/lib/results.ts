import type { SceneTime } from '@shipreel/compositions';
import type {
  Brief,
  CopyPlatform,
  HookPlatform,
  ImageCardRatio,
  OutputSelection,
  Ratio,
} from '@shipreel/schema';
import { chosenHookIndex, HookPlatformSchema, safeHookIndexes, VIDEO_FPS } from '@shipreel/schema';

import type { AddedFormat, JobSnapshot, KitVersion } from './jobs';

// The UX4 results page (PRD §6 結果頁, design/ux4-stage.html, S7-W2 R2–R4) as data, shared by the page and its tests.
// S7-W5 C5: `sceneClock` turns a version's scene times (frames of the rendered video) into what "Edit wording" shows
// and where a row click seeks.
// Pure: no Node imports. Tabs follow the selected version's files: one per rendered video ratio, the carousel PDF,
// Posts & changelog, and "GIF & cards" only when such files exist. Versions list newest first, collapsed after 5.

export type ResultsTab =
  | { readonly key: string; readonly kind: 'video'; readonly ratio: Ratio }
  | { readonly key: 'carousel'; readonly kind: 'carousel' }
  | { readonly key: 'posts'; readonly kind: 'posts' }
  | { readonly key: 'stills'; readonly kind: 'stills' };

const RATIO_OF_TAG: Readonly<Record<string, Ratio>> = {
  '16x9': '16:9',
  '9x16': '9:16',
  '4x5': '4:5',
};
const RATIO_ORDER: readonly Ratio[] = ['16:9', '9:16', '4:5'];

/** The file's own name, without the `texts/<hash>/` folder a version keeps its text in. */
export const baseName = (name: string): string => name.split('/').at(-1) ?? name;

const isVideo = (name: string): boolean => /^video-\w+-.+\.mp4$/.test(baseName(name));
const ratioOf = (name: string): Ratio | undefined =>
  RATIO_OF_TAG[/^(?:video|cover|card)-(\w+)-/.exec(baseName(name))?.[1] ?? ''];
export const isText = (name: string): boolean =>
  /^(?:copy|changelog|newsletter)-.+\.(?:txt|md|html)$/.test(baseName(name));
const isCarousel = (name: string): boolean => baseName(name).startsWith('carousel-');
const isStill = (name: string): boolean => /^(?:clip|card)-/.test(baseName(name));

/** The tabs of a version (R4); Posts & changelog when the kit has text or a skipped post to explain. */
export function tabsOf(files: readonly string[], skipped = 0): ResultsTab[] {
  const ratios = RATIO_ORDER.filter((ratio) =>
    files.some((name) => isVideo(name) && ratioOf(name) === ratio),
  );
  return [
    ...ratios.map((ratio): ResultsTab => ({ key: `video:${ratio}`, kind: 'video', ratio })),
    ...(files.some((name) => isCarousel(name) && name.endsWith('.pdf'))
      ? [{ key: 'carousel', kind: 'carousel' } as const]
      : []),
    ...(files.some(isText) || skipped > 0 ? [{ key: 'posts', kind: 'posts' } as const] : []),
    ...(files.some(isStill) ? [{ key: 'stills', kind: 'stills' } as const] : []),
  ];
}

export interface TabFiles {
  /** The tab's main file: the video, the carousel PDF. */
  readonly main?: string;
  /** Images to show: the cover, the carousel pages, the GIF and cards. */
  readonly images: readonly string[];
  /** Every file of the tab, for single downloads. */
  readonly all: readonly string[];
}

export function tabFiles(files: readonly string[], tab: ResultsTab): TabFiles {
  switch (tab.kind) {
    case 'video': {
      const of = files.filter((name) => ratioOf(name) === tab.ratio && !name.startsWith('card-'));
      const main = of.find(isVideo);
      return {
        ...(main === undefined ? {} : { main }),
        images: of.filter((name) => name.startsWith('cover-')),
        all: of,
      };
    }
    case 'carousel': {
      const of = files.filter(isCarousel);
      const pdf = of.find((name) => name.endsWith('.pdf'));
      return {
        ...(pdf === undefined ? {} : { main: pdf }),
        images: of.filter((name) => name.endsWith('.png')).sort(),
        all: of,
      };
    }
    case 'stills': {
      const of = files.filter(isStill);
      return {
        images: of.filter((name) => name.endsWith('.gif') || name.endsWith('.png')),
        all: of,
      };
    }
    case 'posts':
      return { images: [], all: files.filter(isText) };
  }
}

export const VERSIONS_SHOWN = 5;

/** Versions newest first; collapsed shows the first 5 (R2). */
export function versionList(
  versions: readonly KitVersion[],
  expanded: boolean,
): { readonly shown: readonly KitVersion[]; readonly hidden: number } {
  const newest = [...versions].reverse();
  return expanded || newest.length <= VERSIONS_SHOWN
    ? { shown: newest, hidden: 0 }
    : { shown: newest.slice(0, VERSIONS_SHOWN), hidden: newest.length - VERSIONS_SHOWN };
}

/** The version the page shows: the one picked, else the newest one that finished. */
export function shownVersion(
  versions: readonly KitVersion[],
  picked: string | undefined,
): KitVersion | undefined {
  return (
    versions.find((version) => version.id === picked) ??
    [...versions].reverse().find((version) => version.state === 'done') ??
    versions.at(-1)
  );
}

/** A change still rendering (its version is `running`). */
export const renderingVersion = (job: Pick<JobSnapshot, 'versions'>): KitVersion | undefined =>
  job.versions.find((version) => version.state === 'running');

/** A format the polish bar can add, its edit, and whether the kit has it or cannot have it (L0). */
export interface FormatOption {
  readonly format: AddedFormat;
  readonly edit: Record<string, unknown>;
  readonly has: boolean;
  /** Needs product footage the kit does not have (L0), or a recording for the GIF. */
  readonly locked: boolean;
}

const POST_PLATFORMS: readonly CopyPlatform[] = ['x', 'linkedin', 'threads', 'instagram', 'shorts'];
const CARD_RATIOS: readonly ImageCardRatio[] = ['16:9', '4:5'];

/** Every format PRD §6 lets the results page add (F-7), with what the kit already has. */
export function formatOptions(
  selection: OutputSelection,
  footage: { readonly visual: boolean; readonly recording: boolean },
): FormatOption[] {
  const noFootage = !footage.visual;
  return [
    ...RATIO_ORDER.map((ratio): FormatOption => ({
      format: `video:${ratio}`,
      edit: { videoRatios: [ratio] },
      has: selection.videoRatios.includes(ratio),
      locked: noFootage,
    })),
    { format: 'carousel', edit: { carousel: true }, has: selection.carousel, locked: noFootage },
    {
      format: 'gif',
      edit: { gif: true },
      has: selection.gif,
      locked: noFootage || !footage.recording,
    },
    ...CARD_RATIOS.map((ratio): FormatOption => ({
      format: `card:${ratio}`,
      edit: { imageCardRatios: [ratio] },
      has: selection.imageCardRatios.includes(ratio),
      locked: noFootage,
    })),
    ...POST_PLATFORMS.map((platform): FormatOption => ({
      format: `post:${platform}`,
      edit: { copyPlatforms: [platform] },
      has: selection.copyPlatforms.includes(platform),
      locked: false,
    })),
    { format: 'changelog', edit: { changelog: true }, has: selection.changelog, locked: false },
    { format: 'newsletter', edit: { newsletter: true }, has: selection.newsletter, locked: false },
  ];
}

/** Uploads that are recordings (the GIF needs one). */
export const hasRecording = (uploads: readonly string[]): boolean =>
  uploads.some((name) => /\.(?:mp4|mov|webm)$/i.test(name));

export interface HookChoice {
  readonly index: number;
  readonly text: string;
  readonly chosen: boolean;
}

/**
 * The opening lines a platform's post can switch to (PRD F-4, D35): only hooks without a rule 1 or 2 flag are offered;
 * undefined for a platform without hooks (a post added later, Threads or Instagram: no switch, R3).
 */
export function hookChoices(brief: Brief, platform: CopyPlatform): HookChoice[] | undefined {
  const parsed = HookPlatformSchema.safeParse(platform);
  if (!parsed.success) {
    return undefined;
  }
  const hookPlatform: HookPlatform = parsed.data;
  const set = brief.hooks[hookPlatform];
  if (set === undefined) {
    return undefined;
  }
  const chosen = chosenHookIndex(brief, hookPlatform);
  return safeHookIndexes(brief, hookPlatform).map((index) => ({
    index,
    text: set.options[index] ?? '',
    chosen: index === chosen,
  }));
}

/** The platform of a post file (`copy-x-en.txt`), else undefined. */
export function postPlatform(name: string): CopyPlatform | undefined {
  const match = /^copy-([a-z]+)-/.exec(baseName(name));
  return POST_PLATFORMS.find((platform) => platform === match?.[1]);
}

/** The download URL of a kit file (a version's text files live under `texts/<hash>/`). */
export const fileUrl = (id: string, name: string): string =>
  `/api/kits/${encodeURIComponent(id)}/files/${name.split('/').map(encodeURIComponent).join('/')}`;

/** "Download all (.zip)" of one version. */
export const zipUrl = (id: string, version: string): string =>
  `/api/kits/${encodeURIComponent(id)}/zip?version=${encodeURIComponent(version)}`;

/** "0:25" for a time in milliseconds. */
export function msClock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, '0')}`;
}

/** A scene in the video shown: its range, and where a click on its row pauses the player. */
export interface SceneClock {
  readonly startSeconds: number;
  readonly endSeconds: number;
  /** The middle of the frame at which the scene's lines are fully on screen, so the player lands on that frame. */
  readonly seekSeconds: number;
}

/**
 * The scene's place in the video shown (S7-W5 C5), from the scene times recorded when that video was rendered;
 * undefined without recorded times, or when the video has no such scene (a changelog's portrait video drops some).
 */
export function sceneClock(
  times: readonly SceneTime[] | undefined,
  sceneId: string,
): SceneClock | undefined {
  const time = times?.find((candidate) => candidate.sceneId === sceneId);
  if (time === undefined) {
    return undefined;
  }
  return {
    startSeconds: time.from / VIDEO_FPS,
    endSeconds: (time.from + time.durationInFrames) / VIDEO_FPS,
    seekSeconds: (time.shownFrame + 0.5) / VIDEO_FPS,
  };
}
