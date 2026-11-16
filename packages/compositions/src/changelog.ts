import type { Locale, Ratio, Scene, Storyboard } from '@shipreel/schema';
import { VIDEO_MAX_FRAMES } from '@shipreel/schema';

import type { Rect } from './geometry.js';
import { rect } from './geometry.js';
import { safeRect } from './safe-areas.js';
import type { Theme } from './theme.js';
import { contrastRatio, mix, MIN_CONTRAST } from './theme.js';

// The "changelog" template (Q3), modelled on the founder's Opus benchmark (an Opus-agent edit of the eval case c008 recording): an
// intro card (eyebrow "<brand> · CHANGELOG", title, one-line subtitle, "<Month YYYY> release" pill), then per
// chapter a card (numeral, title, one-line description) and its full-bleed showcases with a lower third (eyebrow =
// chapter name), then an outro ("Live now", the site's own tagline, CTA pill). Cards sit on the deep brand colour
// with a soft accent glow. 16:9 runs 25–40 s; 9:16 and 4:5 condense to ≤ 30 s with fewer chapter cards.

/** The outro title, per locale (template copy, not a claim). */
export const LIVE_NOW: Readonly<Record<Locale, string>> = { en: 'Live now', 'zh-TW': '現已上線' };

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

/** The intro pill from the kit's release month (fixed tables, no locale-dependent formatting). */
export function releaseLabel(release: Storyboard['release'], locale: Locale): string | undefined {
  if (release === undefined) {
    return undefined;
  }
  return locale === 'zh-TW'
    ? `${String(release.year)} 年 ${String(release.month)} 月版本`
    : `${MONTHS[release.month - 1] ?? ''} ${String(release.year)} release`;
}

/** "01", "02", … for chapter cards. */
export const numeral = (chapter: number): string => String(chapter).padStart(2, '0');

/** Eyebrow colour on a background: a light tint of the accent when it reads, else the plain text colour. */
export function eyebrowColor(theme: Theme, background: string, text: string): string {
  for (const amount of [0.45, 0.65, 0.8]) {
    const tint = mix(theme.accent, '#ffffff', amount);
    if (contrastRatio(tint, background) >= MIN_CONTRAST) {
      return tint;
    }
  }
  return text;
}

/** Muted body text (subtitles, descriptions) that still passes the contrast minimum. */
export function mutedColor(text: string, background: string): string {
  const muted = mix(text, background, 0.22);
  return contrastRatio(muted, background) >= MIN_CONTRAST ? muted : text;
}

export interface CardRegions {
  readonly eyebrow: Rect;
  readonly title: Rect;
  readonly subtitle: Rect;
  readonly pill: Rect;
  readonly logo: Rect;
  readonly numeral: Rect;
  readonly chapterTitle: Rect;
  readonly chapterBody: Rect;
  readonly outroTitle: Rect;
  readonly outroBody: Rect;
  readonly outroPill: Rect;
  readonly outroLogo: Rect;
  readonly align: 'left' | 'center';
  readonly fonts: {
    readonly eyebrow: number;
    readonly title: number;
    readonly subtitle: number;
    readonly pill: number;
    readonly numeral: number;
    readonly chapterTitle: number;
  };
}

/** Card regions per ratio: left-aligned at 16:9 like the benchmark, centred and stacked in portrait. */
export function cardRegions(ratio: Ratio, watermark: boolean): CardRegions {
  const s = safeRect(ratio);
  const bottom = s.y + s.height - (watermark ? 80 : 0);
  if (ratio === '16:9') {
    const x = s.x + s.width * 0.04;
    const w = s.width * 0.8;
    return {
      eyebrow: rect(x, s.y + s.height * 0.2, w, 44),
      title: rect(x, s.y + s.height * 0.2 + 56, w, s.height * 0.26),
      subtitle: rect(x, s.y + s.height * 0.48 + 56, w, s.height * 0.12),
      pill: rect(x, s.y + s.height * 0.64 + 56, 520, 64),
      logo: rect(s.x, bottom - 64, 220, 56),
      numeral: rect(x, s.y + s.height * 0.3, s.width * 0.2, s.height * 0.3),
      chapterTitle: rect(x + s.width * 0.22, s.y + s.height * 0.28, s.width * 0.66, s.height * 0.2),
      chapterBody: rect(x + s.width * 0.22, s.y + s.height * 0.5, s.width * 0.6, s.height * 0.16),
      outroTitle: rect(s.x + s.width * 0.1, s.y + s.height * 0.24, s.width * 0.8, s.height * 0.22),
      outroBody: rect(s.x + s.width * 0.15, s.y + s.height * 0.48, s.width * 0.7, s.height * 0.1),
      outroPill: rect(s.x + s.width * 0.3, s.y + s.height * 0.62, s.width * 0.4, 88),
      outroLogo: rect(s.x + s.width / 2 - 110, s.y, 220, 64),
      align: 'left',
      fonts: { eyebrow: 30, title: 132, subtitle: 44, pill: 28, numeral: 220, chapterTitle: 104 },
    };
  }
  const tall = ratio === '9:16';
  const x = s.x;
  const w = s.width;
  const h = bottom - s.y;
  // The intro stacks eyebrow, title, subtitle and pill with fixed gaps.
  const eyebrowY = s.y + h * (tall ? 0.24 : 0.16);
  const titleY = eyebrowY + 56;
  const subtitleY = titleY + h * 0.2 + 16;
  const pillY = subtitleY + h * 0.1 + 24;
  return {
    eyebrow: rect(x, eyebrowY, w, 44),
    title: rect(x, titleY, w, h * 0.2),
    subtitle: rect(x, subtitleY, w, h * 0.1),
    pill: rect(x + w / 2 - 240, pillY, 480, 64),
    logo: rect(x + w / 2 - 110, bottom - 64, 220, 56),
    numeral: rect(x, s.y + h * (tall ? 0.2 : 0.14), w, h * 0.18),
    chapterTitle: rect(x, s.y + h * (tall ? 0.4 : 0.36), w, h * 0.18),
    chapterBody: rect(x, s.y + h * (tall ? 0.6 : 0.58), w, h * 0.12),
    outroTitle: rect(x, s.y + h * 0.3, w, h * 0.16),
    outroBody: rect(x, s.y + h * 0.48, w, h * 0.1),
    outroPill: rect(x + w * 0.1, s.y + h * 0.62, w * 0.8, 88),
    outroLogo: rect(x + w / 2 - 110, s.y, 220, 64),
    align: 'center',
    fonts: { eyebrow: 28, title: 104, subtitle: 40, pill: 26, numeral: 160, chapterTitle: 88 },
  };
}

/** Chapter cards in a condensed (portrait) video: shorter, and dropped from the end while the video is too long. */
const CONDENSED_CHAPTER_FRAMES = 45;
const CONDENSED_INTRO_FRAMES = 75;
const MIN_CONDENSED_SHOWCASE_FRAMES = 90;

/**
 * The storyboard a video of `ratio` renders: changelog 9:16 and 4:5 condense to ≤ 30 s (Q3: 16:9 may run 40 s).
 * Chapter cards shrink to 1.5 s and, while too long, drop from the first (Q4: the last chapter is the payoff); then
 * showcases shorten (≥ 3 s) and, last, drop: the context shot, then from the earliest chapter, the last chapter's
 * only at the end. Every other template and ratio renders the storyboard as it is.
 */
export function videoForRatio(storyboard: Storyboard, ratio: Ratio): Storyboard {
  if (storyboard.templateId !== 'changelog' || ratio === '16:9') {
    return storyboard;
  }
  let scenes: Scene[] = storyboard.scenes.map((scene) =>
    scene.kind === 'chapter'
      ? { ...scene, durationFrames: Math.min(scene.durationFrames, CONDENSED_CHAPTER_FRAMES) }
      : scene.kind === 'hook'
        ? { ...scene, durationFrames: Math.min(scene.durationFrames, CONDENSED_INTRO_FRAMES) }
        : scene,
  );
  const total = (): number => scenes.reduce((sum, scene) => sum + scene.durationFrames, 0);
  const chapterCards = (): number => scenes.filter((scene) => scene.kind === 'chapter').length;
  while (total() > VIDEO_MAX_FRAMES && chapterCards() > 1) {
    const first = scenes.findIndex((scene) => scene.kind === 'chapter');
    scenes = scenes.filter((_, index) => index !== first);
  }
  const showcases = (): Scene[] => scenes.filter((scene) => scene.kind === 'showcase');
  for (let guard = 0; total() > VIDEO_MAX_FRAMES && guard < 200; guard += 1) {
    const longest = [...showcases()].sort((a, b) => b.durationFrames - a.durationFrames)[0];
    if (longest === undefined || longest.durationFrames <= MIN_CONDENSED_SHOWCASE_FRAMES) break;
    const cut = Math.min(
      longest.durationFrames - MIN_CONDENSED_SHOWCASE_FRAMES,
      total() - VIDEO_MAX_FRAMES,
    );
    scenes = scenes.map((scene) =>
      scene === longest ? { ...scene, durationFrames: scene.durationFrames - cut } : scene,
    );
  }
  const finalChapter = Math.max(0, ...scenes.map((scene) => scene.chapter ?? 0));
  while (total() > VIDEO_MAX_FRAMES && showcases().length > 1) {
    // The context shot (no chapter), else the last showcase of the earliest chapter, else the payoff's last one.
    const context = scenes.findIndex(
      (scene) => scene.kind === 'showcase' && scene.chapter === undefined,
    );
    const earliest = Math.min(
      ...showcases()
        .map((scene) => scene.chapter ?? finalChapter)
        .filter((c) => c < finalChapter),
    );
    const earlier = scenes.findLastIndex(
      (scene) => scene.kind === 'showcase' && scene.chapter === earliest,
    );
    const drop =
      context >= 0
        ? context
        : earlier >= 0
          ? earlier
          : scenes.map((scene) => scene.kind).lastIndexOf('showcase');
    scenes = scenes.filter((_, index) => index !== drop);
  }
  if (total() > VIDEO_MAX_FRAMES) {
    scenes = scenes.filter((scene) => scene.kind !== 'chapter');
  }
  // A trimmed clip still ends where its scene ends.
  return {
    ...storyboard,
    scenes: scenes.map((scene) =>
      scene.source === undefined || scene.source.endMs === scene.source.startMs
        ? scene
        : {
            ...scene,
            source: {
              ...scene.source,
              endMs: Math.min(
                scene.source.endMs,
                scene.source.startMs + Math.round((scene.durationFrames / 30) * 1000),
              ),
            },
          },
    ),
  };
}
