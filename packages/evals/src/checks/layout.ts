import type { LayoutIssue } from '@shipreel/compositions';
import {
  carouselPageLayout,
  checkLayout,
  layoutFor,
  planCarousel,
  TEMPLATE_VERSIONS,
  templateName,
} from '@shipreel/compositions';
import type {
  CompositionProps,
  OutputSelection,
  OutputSpec,
  PlanId,
  RenderAssets,
} from '@shipreel/schema';
import { renderQualityForPlan } from '@shipreel/schema';

import type { KitArtifacts } from '../artifacts.js';

// The layout export for A04–A06 (EVALS §3 item 4): the same layout functions the compositions render, per selected
// video ratio and locale and per carousel page, checked by `checkLayout` from packages/compositions.

/** The selection a kit was asked for (the case's chips with the kit's locale), else what it ran with. */
export const expectedSelection = (kit: KitArtifacts): OutputSelection | undefined =>
  kit.eval?.expected ?? kit.selection;

function assetsOf(kit: KitArtifacts): RenderAssets {
  const assets: RenderAssets = {};
  for (const asset of kit.ingest?.assets ?? []) {
    assets[asset.id] = {
      kind: asset.kind,
      src: `https://assets.invalid/${asset.id}`,
      width: asset.width,
      height: asset.height,
      durationMs: asset.durationMs,
    };
  }
  return assets;
}

export interface LabelledIssue extends LayoutIssue {
  /** e.g. `video 9:16 zh-TW`, `carousel page 3`. */
  readonly output: string;
}

/**
 * Layout issues of every selected video ratio × locale and every carousel page, or why there are none to read: no
 * storyboard, or a storyboard made for another template version than this build lays out (an imported older kit).
 */
export function kitLayoutIssues(
  kit: KitArtifacts,
  plan: PlanId,
): { issues: LabelledIssue[] } | { skip: string } {
  const storyboard = kit.storyboard;
  const selection = expectedSelection(kit);
  if (storyboard === undefined || selection === undefined || kit.ingest === undefined) {
    return { skip: 'no storyboard (text-only kit or the run stopped)' };
  }
  if (storyboard.templateId === 'kinetic-text') {
    return { skip: 'kinetic-text has no layout yet (Phase 1.5)' };
  }
  const current = TEMPLATE_VERSIONS[templateName(storyboard.templateId)];
  if (storyboard.templateVersion !== current) {
    return {
      skip: `storyboard made for template ${storyboard.templateVersion}; this build lays out ${current}`,
    };
  }
  const quality = renderQualityForPlan(plan);
  const assets = assetsOf(kit);
  const props = (spec: OutputSpec): CompositionProps => ({
    storyboard,
    brandKit: kit.ingest?.brandKit ?? {
      id: 'brand',
      colors: [],
      font: { family: 'Inter', source: 'fallback' },
      origin: 'manual',
    },
    spec,
    assets,
  });
  const issues: LabelledIssue[] = [];
  for (const locale of selection.locales) {
    for (const ratio of selection.videoRatios) {
      const layout = layoutFor(props({ kind: 'video', ratio, locale, ...quality }));
      issues.push(
        ...checkLayout(layout).map((issue) => ({ ...issue, output: `video ${ratio} ${locale}` })),
      );
    }
    if (selection.carousel) {
      const base = props({ kind: 'carousel', ratio: '4:5', locale, ...quality });
      planCarousel(storyboard).forEach((page, index) => {
        issues.push(
          ...checkLayout(carouselPageLayout(base, page)).map((issue) => ({
            ...issue,
            output: `carousel page ${String(index + 1)} ${locale}`,
          })),
        );
      });
    }
  }
  return { issues };
}
