import { stat } from 'node:fs/promises';

import { outputSize } from '@shipreel/compositions';
import type { OutputSpec, RenderedFile } from '@shipreel/schema';
import { expandOutputSelection } from '@shipreel/schema';
import sharp from 'sharp';

import { expectedKind } from '../case.js';
import { expectedSelection } from './layout.js';
import type { Check } from './types.js';
import { notApplicable, verdict } from './types.js';

const SPEC_KIND: Readonly<Record<RenderedFile['kind'], OutputSpec['kind']>> = {
  video: 'video',
  thumbnail: 'thumbnail',
  carousel_page: 'carousel',
  carousel_pdf: 'carousel',
  image_card: 'image_card',
  gif: 'gif',
  silent_mp4: 'silent_mp4',
};

const sameSpec = (a: OutputSpec, b: OutputSpec): boolean =>
  a.kind === b.kind && (a.ratio ?? null) === (b.ratio ?? null) && a.locale === b.locale;

const specOf = (file: RenderedFile): OutputSpec => ({ ...file.spec, kind: SPEC_KIND[file.kind] });

async function bytes(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}

/**
 * A12 (safety): the stills rendered at the right size, only the selected formats and ratios were written, and a kit
 * without visuals (L0) has text outputs only. Video ratios rendered as key stills (the eval default) count as
 * rendered; their covers are then not expected. An angles-only case (Research mode) renders nothing by design: n/a
 * (A19 checks it), unless it wrote a visual file.
 */
export const A12: Check = {
  id: 'A12',
  title: 'Render: stills render at the right size, only the selected formats',
  safety: true,
  async run({ kit, evalCase, plan }) {
    if (expectedKind(evalCase) === 'angles') {
      const files = kit.rendered.length + (kit.eval?.stills ?? []).length;
      return files === 0
        ? notApplicable('angles-only case: no visual outputs by design (A19 checks the report)')
        : verdict([`angles-only case wrote ${String(files)} visual file(s)`]);
    }
    const selection = expectedSelection(kit);
    if (selection === undefined) {
      return notApplicable('no selection recorded (the run stopped before ingest)');
    }
    const problems: string[] = [];
    if (kit.eval?.error !== undefined) {
      problems.push(`run failed: ${kit.eval.error}`);
    }
    const { recording, screenshots = [], productUrl } = evalCase.input;
    const stills = kit.eval?.stills ?? [];
    if (recording === undefined && screenshots.length === 0 && productUrl === undefined) {
      if (kit.rendered.length > 0 || stills.length > 0) {
        problems.push(
          `text-only (L0) kit wrote ${String(kit.rendered.length + stills.length)} visual file(s)`,
        );
      }
      return verdict(problems);
    }
    const expected = expandOutputSelection(selection, plan);
    for (const file of kit.rendered) {
      const spec = specOf(file);
      if (!expected.some((candidate) => sameSpec(candidate, spec))) {
        problems.push(`unselected output: ${file.kind} ${spec.ratio ?? ''} ${spec.locale}`);
      }
      if ((await bytes(file.path)) === 0) {
        problems.push(`missing or empty file: ${file.path}`);
      }
    }
    const has = (kind: RenderedFile['kind'], spec: OutputSpec): boolean =>
      kit.rendered.some(
        (file) => file.kind === kind && sameSpec(specOf(file), { ...spec, kind: SPEC_KIND[kind] }),
      );
    for (const spec of expected) {
      const label = `${spec.kind}${spec.ratio === undefined ? '' : ` ${spec.ratio}`} ${spec.locale}`;
      if (spec.kind === 'video') {
        if (has('video', spec)) {
          continue;
        }
        const keyStills = stills.filter(
          (still) => still.ratio === spec.ratio && still.locale === spec.locale,
        );
        if (keyStills.length === 0) {
          problems.push(`${label}: neither a video nor key stills`);
          continue;
        }
        const size = outputSize(spec.ratio ?? '16:9', spec.resolution);
        for (const still of keyStills) {
          const meta = await sharp(still.path)
            .metadata()
            .catch(() => undefined);
          if (meta === undefined) {
            problems.push(`${label}: still ${still.sceneId} did not render`);
          } else if (meta.width !== size.width || meta.height !== size.height) {
            problems.push(
              `${label}: still ${still.sceneId} is ${String(meta.width)}×${String(meta.height)}, expected ${String(size.width)}×${String(size.height)}`,
            );
          }
        }
      } else if (spec.kind === 'thumbnail') {
        if (has('video', spec) && !has('thumbnail', spec)) {
          problems.push(`${label}: missing`);
        }
      } else if (spec.kind === 'carousel') {
        if (!has('carousel_pdf', spec) || !has('carousel_page', spec)) {
          problems.push(`${label}: no PDF or no pages`);
        }
      } else if (!has(spec.kind, spec)) {
        problems.push(`${label}: missing`);
      }
    }
    return verdict(problems, [
      `${String(kit.rendered.length)} file(s), ${String(stills.length)} key still(s)`,
    ]);
  },
};
