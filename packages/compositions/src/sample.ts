import type { CompositionProps, Locale, Ratio, Resolution, Storyboard } from '@shipreel/schema';
import { CompositionPropsSchema } from '@shipreel/schema';

import type { TemplateName } from './layout.js';
import { TEMPLATE_VERSIONS } from './layout.js';

// A valid four-scene storyboard (hook → showcase → claim → CTA) used as Remotion default props and by tests.

export const SAMPLE_ASSET_ID = 'sample-rec';

export interface SampleOptions {
  readonly template?: TemplateName;
  readonly ratio?: Ratio;
  readonly locale?: Locale;
  readonly resolution?: Resolution;
  readonly watermark?: boolean;
  readonly assetSrc?: string;
  readonly logoUrl?: string;
  /** Size of the sample recording. */
  readonly assetSize?: { width: number; height: number; durationMs: number };
}

/** The changelog sample (Q3): intro, two chapters of one full-bleed showcase each, outro. */
function sampleChangelog(): Storyboard {
  const showcase = (
    id: string,
    chapter: number,
    startMs: number,
    box: [number, number, number, number],
  ) => ({
    id,
    kind: 'showcase' as const,
    chapter,
    durationFrames: 120,
    source: { assetId: SAMPLE_ASSET_ID, startMs, endMs: startMs + 4000 },
    zoom: {
      keyframes: [
        { atMs: 0, box: [0, 0, 1, 1] as [number, number, number, number] },
        { atMs: 1500, box },
      ],
    },
    shot: {
      entrance: 'settle' as const,
      text: 'blur-rise' as const,
      transition: 'crossfade' as const,
      camera: 'breath' as const,
      framing: 'bleed' as const,
      captionBand: 'bottom' as const,
    },
  });
  const card = {
    entrance: 'settle' as const,
    text: 'mask-rise' as const,
    transition: 'crossfade' as const,
  };
  return {
    kitId: 'kit_sample',
    version: 1,
    templateId: 'changelog',
    templateVersion: TEMPLATE_VERSIONS.changelog,
    variant: 'close',
    brandKitId: 'brand_sample',
    release: { year: 2026, month: 10 },
    scenes: [
      {
        id: 'intro',
        kind: 'hook',
        durationFrames: 75,
        captions: { en: "What's new", 'zh-TW': '本月更新' },
        eyebrow: { en: 'Acme · CHANGELOG', 'zh-TW': 'Acme · 更新日誌' },
        subtitle: {
          en: 'Exports and alerts, now one click away.',
          'zh-TW': '匯出與提醒，一鍵就到。',
        },
        shot: { ...card, transition: 'cut' },
      },
      {
        id: 'chapter-1',
        kind: 'chapter',
        chapter: 1,
        durationFrames: 54,
        captions: { en: 'CSV export', 'zh-TW': 'CSV 匯出' },
        subtitle: { en: 'Any report, one click to a file.', 'zh-TW': '任一報表一鍵存成檔案。' },
        shot: card,
      },
      {
        ...showcase('showcase-1', 1, 1000, [0.55, 0.05, 0.4, 0.3]),
        eyebrow: { en: 'Export', 'zh-TW': '匯出' },
        captions: { en: 'Pick Export as CSV in any report', 'zh-TW': '在報表中選擇匯出為 CSV' },
      },
      {
        id: 'chapter-2',
        kind: 'chapter',
        chapter: 2,
        durationFrames: 54,
        captions: { en: 'Slack alerts', 'zh-TW': 'Slack 提醒' },
        subtitle: { en: 'Hear about changes where you work.', 'zh-TW': '在工作的地方收到變動。' },
        shot: card,
      },
      {
        ...showcase('showcase-2', 2, 4000, [0.1, 0.3, 0.5, 0.4]),
        eyebrow: { en: 'Alerts', 'zh-TW': '提醒' },
        captions: { en: 'Alerts land in your channel', 'zh-TW': '提醒直接送到頻道' },
      },
      {
        id: 'cta',
        kind: 'cta',
        durationFrames: 90,
        captions: { en: 'Try the new export', 'zh-TW': '試用新的匯出' },
        subtitle: { en: 'Reports your team actually reads', 'zh-TW': '團隊真的會看的報表' },
        shot: card,
      },
    ],
  };
}

export function sampleStoryboard(template: TemplateName = 'feature-drop'): Storyboard {
  if (template === 'changelog') {
    return sampleChangelog();
  }
  return {
    kitId: 'kit_sample',
    version: 1,
    templateId: template,
    templateVersion: TEMPLATE_VERSIONS[template],
    variant: 'close',
    brandKitId: 'brand_sample',
    scenes: [
      {
        id: 'hook',
        kind: 'hook',
        durationFrames: 60,
        captions: { en: 'Reports, now one click from CSV', 'zh-TW': '報表一鍵匯出 CSV' },
      },
      {
        id: 'showcase-1',
        kind: 'showcase',
        durationFrames: 120,
        source: { assetId: SAMPLE_ASSET_ID, startMs: 1000, endMs: 5000 },
        zoom: {
          keyframes: [
            { atMs: 0, box: [0, 0, 1, 1] },
            { atMs: 1500, box: [0.55, 0.05, 0.4, 0.3] },
          ],
        },
        masks: [[0.8, 0.02, 0.15, 0.05]],
        captions: {
          en: 'Open any report and pick Export as CSV',
          'zh-TW': '打開任一報表，選擇匯出為 CSV',
        },
      },
      {
        id: 'claim',
        kind: 'claim',
        durationFrames: 90,
        captions: { en: 'Export any report to CSV in one click', 'zh-TW': '報表一鍵匯出為 CSV' },
      },
      {
        id: 'cta',
        kind: 'cta',
        durationFrames: 90,
        captions: { en: 'Try the new export', 'zh-TW': '試用新的匯出' },
      },
    ],
  };
}

export function sampleProps(options: SampleOptions = {}): CompositionProps {
  const size = options.assetSize ?? { width: 1280, height: 720, durationMs: 8000 };
  return CompositionPropsSchema.parse({
    storyboard: sampleStoryboard(options.template),
    brandKit: {
      id: 'brand_sample',
      ...(options.logoUrl === undefined ? {} : { logoUrl: options.logoUrl }),
      colors: ['#4f46e5', '#f59e0b'],
      font: { family: 'Inter', source: 'google' },
      origin: 'url',
    },
    spec: {
      kind: 'video',
      ratio: options.ratio ?? '16:9',
      locale: options.locale ?? 'en',
      resolution: options.resolution ?? '1080p',
      watermark: options.watermark ?? false,
    },
    assets: {
      [SAMPLE_ASSET_ID]: {
        kind: 'recording',
        src: options.assetSrc ?? 'https://assets.invalid/sample.mp4',
        width: size.width,
        height: size.height,
        durationMs: size.durationMs,
      },
    },
  });
}
