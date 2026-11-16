import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CapturedSiteText, LlmClient } from '@shipreel/ai';
import { ANGLES_NOTES_MAX_FRAMES, angles as anglesStep } from '@shipreel/ai';
import type { MediaTools } from '@shipreel/media';
import { DEFAULT_TOOLS, extractFrames } from '@shipreel/media';
import type { Frame, LaunchAngles, LlmCall, ReferenceCapture, UrlCapture } from '@shipreel/schema';
import { toStepOutput } from '@shipreel/schema';

import type { ResearchOptions } from './args.js';
import type { LlmTotals, StepTiming } from './cost.js';
import { llmTotals } from './cost.js';
import { KitStop } from './kit.js';

// `pnpm cli research` (PRD v1.8 F-4 Research mode; ARCHITECTURE §5 v1.7 `angles`): captures the product page, up to
// 3 competitor pages and an optional reference page with the ordinary capture rules (no bypass), runs the `angles`
// step once, and writes steps/angles.json plus cost.json. The web Research page wraps this runner.
// Without a product URL (UX3.1) nothing is captured: the angles come from the notes and the frames of a recording
// (read from a kit folder's saved ingest, or extracted from --recording) plus the logo, and say so.

/** Competitor pages: the home page plus one nav page is enough for taglines; the product gets the full capture. */
export const COMPETITOR_MAX_PAGES = 2;

export interface ResearchDeps {
  readonly client: LlmClient;
  readonly mockLlm: boolean;
  readonly log: (line: string) => void;
  readonly now: () => Date;
  /** Product and competitor capture (ingest.url); `maxPages` limits competitor captures. Not needed without a URL. */
  readonly capture?: (
    url: string,
    outDir: string,
    options?: { readonly maxPages?: number },
  ) => Promise<UrlCapture>;
  /** Reference capture (ingest.reference); absent when the config has no capture user agent. */
  readonly captureReference?: (url: string, outDir: string) => Promise<ReferenceCapture>;
  readonly onStep?: (step: 'ingest.url' | 'angles', state: 'start' | 'done') => void;
  /** ffmpeg and ffprobe, for frames of a --recording (default: the ones on PATH). */
  readonly tools?: MediaTools;
}

export interface ResearchCost {
  readonly kitId: string;
  readonly createdAt: string;
  readonly mockLlm: boolean;
  readonly wallSeconds: number;
  readonly steps: Readonly<Record<string, StepTiming>>;
  readonly llm: LlmTotals & { readonly models: readonly string[] };
  readonly usd: { readonly llm: number; readonly total: number };
}

export interface ResearchReport {
  readonly outDir: string;
  readonly angles: LaunchAngles;
  readonly cost: ResearchCost;
}

function siteText(url: string, capture: UrlCapture): CapturedSiteText {
  return capture.status === 'ok'
    ? {
        url,
        blocked: false,
        pages: capture.pages.map((page) => ({ title: page.title, text: page.text })),
      }
    : { url, blocked: true, pages: [] };
}

const round = (value: number): number => Math.round(value * 100) / 100;

const exists = async (path: string): Promise<boolean> => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};

/** Images the model can read (the gateway sends JPEG or PNG). */
const isRaster = (path: string): boolean =>
  ['.png', '.jpg', '.jpeg'].includes(extname(path).toLowerCase());

/** A kit folder's logo: the uploaded one, else the captured one, when it is a raster image. */
async function kitLogo(kitDir: string, logoUrl: string | undefined): Promise<string | undefined> {
  for (const name of ['logo-manual.png', 'logo-manual.jpg']) {
    const path = join(kitDir, 'work', name);
    if (await exists(path)) {
      return path;
    }
  }
  if (logoUrl?.startsWith('file:') === true) {
    const path = fileURLToPath(logoUrl);
    return isRaster(path) && (await exists(path)) ? path : undefined;
  }
  return undefined;
}

/** Notes mode inputs: the frames of a kit folder (saved by ingest.upload) or of the given recordings, and the logo. */
async function notesInputs(
  options: ResearchOptions,
  tools: MediaTools,
  workDir: string,
): Promise<{ frames: Frame[]; logoPath?: string }> {
  const frames: Frame[] = [];
  let logoPath =
    options.logoFile !== undefined && isRaster(options.logoFile) ? options.logoFile : undefined;
  if (options.kitDir !== undefined) {
    const path = join(options.kitDir, 'steps', 'ingest.upload.json');
    let saved: { data?: { frames?: Frame[]; brandKit?: { logoUrl?: string } } };
    try {
      saved = JSON.parse(await readFile(path, 'utf8')) as typeof saved;
    } catch {
      throw new KitStop(`--kit: ${path} is missing; the kit has no saved frames`, 2);
    }
    for (const frame of saved.data?.frames ?? []) {
      if (await exists(frame.path)) {
        frames.push(frame);
      }
    }
    logoPath ??= await kitLogo(options.kitDir, saved.data?.brandKit?.logoUrl);
  }
  for (const [index, recording] of (options.recordings ?? []).entries()) {
    frames.push(
      ...(await extractFrames(
        recording,
        join(workDir, 'frames'),
        { assetId: `rec-${String(index + 1)}`, maxFrames: ANGLES_NOTES_MAX_FRAMES },
        tools,
      )),
    );
  }
  return { frames, ...(logoPath === undefined ? {} : { logoPath }) };
}

export async function runResearch(
  options: ResearchOptions,
  deps: ResearchDeps,
): Promise<ResearchReport> {
  const started = performance.now();
  const createdAt = deps.now().toISOString();
  const workDir = join(options.outDir, 'work');
  const stepsDir = join(options.outDir, 'steps');
  await mkdir(workDir, { recursive: true });
  await mkdir(stepsDir, { recursive: true });
  const notes =
    options.notesFile === undefined
      ? undefined
      : (await readFile(options.notesFile, 'utf8')).trim();
  const timings: Record<string, StepTiming> = {};
  const productUrl = options.productUrl;
  if (productUrl === undefined) {
    const { frames, logoPath } = await notesInputs(options, deps.tools ?? DEFAULT_TOOLS, workDir);
    if ((notes ?? '') === '' && frames.length === 0) {
      throw new KitStop(
        'Angles without a website need your notes or a recording. Add your website for competitor research.',
        2,
      );
    }
    deps.log(
      `  No website: angles from your notes${frames.length === 0 ? '' : ` and ${String(frames.length)} recording frames`}${logoPath === undefined ? '' : ' and your logo'}; no competitor pages are read.`,
    );
    return finish(options, deps, {
      started,
      createdAt,
      stepsDir,
      timings,
      input: {
        competitors: [],
        locale: options.locale,
        frames,
        ...(logoPath === undefined ? {} : { logoPath }),
        ...(notes === undefined || notes === '' ? {} : { notes }),
      },
    });
  }
  if (deps.capture === undefined) {
    throw new KitStop(
      '--url needs CAPTURE_USER_AGENT in .env (an identifiable user agent with a contact URL)',
      2,
    );
  }
  const capture = deps.capture;

  deps.log('▶ ingest.url');
  deps.onStep?.('ingest.url', 'start');
  const t0 = performance.now();
  const product = siteText(productUrl, await capture(productUrl, join(workDir, 'product')));
  if (product.blocked) {
    deps.log(`  Product URL blocked; the report will say so (PRD F-2).`);
  }
  const competitors: CapturedSiteText[] = [];
  for (const [index, url] of options.competitorUrls.entries()) {
    const site = siteText(
      url,
      await capture(url, join(workDir, `competitor-${String(index + 1)}`), {
        maxPages: COMPETITOR_MAX_PAGES,
      }),
    );
    if (site.blocked) {
      deps.log(`  Competitor ${url} blocked; skipped (no bypass).`);
    }
    competitors.push(site);
  }
  let referenceText: string | undefined;
  if (options.referenceUrl !== undefined) {
    if (deps.captureReference === undefined) {
      throw new KitStop(
        '--reference needs CAPTURE_USER_AGENT in .env (an identifiable user agent with a contact URL)',
        2,
      );
    }
    const reference = await deps.captureReference(options.referenceUrl, join(workDir, 'reference'));
    if (reference.status === 'blocked') {
      deps.log(`  Reference URL blocked (${reference.reason}); continuing without it.`);
    } else {
      referenceText = reference.text;
    }
  }
  timings['ingest.url'] = { seconds: (performance.now() - t0) / 1000, reused: false };
  deps.onStep?.('ingest.url', 'done');
  if (product.blocked && competitors.every((site) => site.blocked)) {
    throw new KitStop(
      'Every URL was blocked or unreachable, so there is no page text to build angles from.',
      2,
    );
  }

  return finish(options, deps, {
    started,
    createdAt,
    stepsDir,
    timings,
    input: {
      product,
      competitors,
      locale: options.locale,
      ...(notes === undefined || notes === '' ? {} : { notes }),
      ...(referenceText === undefined ? {} : { referenceText }),
    },
  });
}

/** Runs the angles step and writes steps/angles.json and cost.json. */
async function finish(
  options: ResearchOptions,
  deps: ResearchDeps,
  run: {
    readonly started: number;
    readonly createdAt: string;
    readonly stepsDir: string;
    readonly timings: Record<string, StepTiming>;
    readonly input: Parameters<typeof anglesStep>[0];
  },
): Promise<ResearchReport> {
  const { started, createdAt, stepsDir, timings } = run;
  deps.log('▶ angles');
  deps.onStep?.('angles', 'start');
  const t0 = performance.now();
  const result = await anglesStep(run.input, { client: deps.client });
  timings.angles = { seconds: (performance.now() - t0) / 1000, reused: false };
  deps.onStep?.('angles', 'done');
  const calls: LlmCall[] = [...result.calls];
  await writeFile(
    join(stepsDir, 'angles.json'),
    `${JSON.stringify(
      toStepOutput({
        step: 'angles',
        kitId: options.kitId,
        createdAt,
        data: result.data,
        llmCalls: calls,
      }),
      null,
      2,
    )}\n`,
  );
  const totals = llmTotals(calls);
  const cost: ResearchCost = {
    kitId: options.kitId,
    createdAt,
    mockLlm: deps.mockLlm,
    wallSeconds: round((performance.now() - started) / 1000),
    steps: Object.fromEntries(
      Object.entries(timings).map(([step, timing]) => [
        step,
        { ...timing, seconds: round(timing.seconds) },
      ]),
    ),
    llm: { ...totals, models: [...new Set(calls.map((call) => call.model))] },
    usd: { llm: totals.usd, total: totals.usd },
  };
  await writeFile(join(options.outDir, 'cost.json'), `${JSON.stringify(cost, null, 2)}\n`);
  return { outDir: options.outDir, angles: result.data, cost };
}
