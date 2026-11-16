import { readFile, writeFile } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';

import type { KitAsset, RenderKitDeps, TemplateName } from '@shipreel/compositions';
import { renderKit, TEMPLATE_VERSIONS } from '@shipreel/compositions';
import type { IngestedAsset, MediaTools } from '@shipreel/media';
import { probeMedia } from '@shipreel/media';
import type { BrandKit, Locale } from '@shipreel/schema';
import { LocaleSchema, StoryboardSchema } from '@shipreel/schema';

import type { MatrixOptions } from './args.js';

// `pnpm cli matrix` (Stage map S5 exit: 3 templates × 3 ratios × 3 fixtures render). Re-renders the saved,
// confirmed storyboard of each kit folder under every template and ratio — the same switch the storyboard
// editor offers (PRD §2 principle 1) — so no LLM call is made. Each video is checked with ffprobe.

export interface MatrixRow {
  readonly kit: string;
  readonly template: TemplateName;
  readonly ratio: string;
  readonly file: string;
  readonly width: number;
  readonly height: number;
  readonly durationMs: number;
  readonly seconds: number;
  readonly reused: boolean;
}

export interface MatrixDeps {
  readonly render: RenderKitDeps;
  readonly tools: MediaTools;
  readonly log: (line: string) => void;
  /** Reads a rendered video's size and length (default: ffprobe). */
  readonly probe?: (path: string) => Promise<{ width: number; height: number; durationMs: number }>;
}

async function readStep(kitDir: string, step: string): Promise<unknown> {
  const envelope = JSON.parse(await readFile(join(kitDir, 'steps', `${step}.json`), 'utf8')) as {
    data: unknown;
  };
  return envelope.data;
}

/** Bundles once for the whole matrix instead of once per renderKit call. */
function bundleOnce(deps: RenderKitDeps): RenderKitDeps {
  let bundled: Promise<string> | undefined;
  return {
    ...deps,
    bundle: () => {
      bundled ??= deps.bundle();
      return bundled;
    },
  };
}

export async function runMatrix(options: MatrixOptions, deps: MatrixDeps): Promise<MatrixRow[]> {
  const render = bundleOnce(deps.render);
  const rows: MatrixRow[] = [];
  for (const kitDir of options.kitDirs) {
    const kit = basename(kitDir);
    const ingest = (await readStep(kitDir, 'ingest.upload')) as {
      assets: IngestedAsset[];
      brandKit: BrandKit;
    };
    const saved = (await readStep(kitDir, 'storyboard')) as { storyboard: unknown };
    const storyboard = StoryboardSchema.parse(saved.storyboard);
    const locale: Locale = LocaleSchema.parse(
      Object.keys(storyboard.scenes[0]?.captions ?? {})[0] ?? 'en',
    );
    const assets: Record<string, KitAsset> = Object.fromEntries(
      ingest.assets.map((asset) => [
        asset.id,
        {
          path: asset.path,
          kind: asset.kind,
          width: asset.width,
          height: asset.height,
          durationMs: asset.durationMs,
        },
      ]),
    );
    for (const template of options.templates) {
      deps.log(`▶ ${kit} · ${template}`);
      const result = await renderKit(
        {
          storyboard: {
            ...storyboard,
            templateId: template,
            templateVersion: TEMPLATE_VERSIONS[template],
          },
          brandKit: ingest.brandKit,
          selection: {
            videoRatios: [...options.ratios],
            carousel: false,
            imageCardRatios: [],
            gif: false,
            copyPlatforms: [],
            changelog: false,
            newsletter: false,
            locales: [locale],
          },
          plan: options.plan,
          assets,
          assetRoot: join(kitDir, 'work'),
          outDir: join(options.outDir, kit, template),
          workDir: join(options.outDir, '.work'),
        },
        render,
      );
      for (const file of result.files.filter((candidate) => candidate.kind === 'video')) {
        const probe = await (deps.probe ?? ((path: string) => probeMedia(path, deps.tools)))(
          file.path,
        );
        rows.push({
          kit,
          template,
          ratio: file.spec.ratio ?? '',
          file: relative(options.outDir, file.path).replaceAll('\\', '/'),
          width: probe.width,
          height: probe.height,
          durationMs: probe.durationMs,
          seconds: Math.round(file.seconds * 10) / 10,
          reused: file.reused,
        });
      }
    }
  }
  const table = [
    '| Kit | Template | Ratio | Size | Duration | Render s |',
    '|---|---|---|---|---|---|',
    ...rows.map(
      (row) =>
        `| ${row.kit} | ${row.template} | ${row.ratio} | ${String(row.width)}×${String(row.height)} | ${(row.durationMs / 1000).toFixed(1)} s | ${row.reused ? 'reused' : row.seconds.toFixed(1)} |`,
    ),
  ];
  await writeFile(join(options.outDir, 'matrix.json'), `${JSON.stringify(rows, null, 2)}\n`);
  await writeFile(join(options.outDir, 'matrix.md'), `${table.join('\n')}\n`);
  return rows;
}
