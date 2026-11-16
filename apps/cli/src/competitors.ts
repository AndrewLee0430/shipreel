import { join } from 'node:path';

import type { LlmClient } from '@shipreel/ai';
import { loadPrompt } from '@shipreel/ai';
import type { UrlCapture } from '@shipreel/schema';
import { z } from 'zod';

// Experiment (S7-W4 C, not part of the pipeline): automatic competitor discovery. From a product URL, capture the
// product's own page, ask the writer model for 2–3 direct competitors grounded in a web search (OpenRouter's `web`
// plugin, Exa engine), then capture each competitor's home page under the same capture rules as everything else
// (identifiable user agent, robots.txt, a blocked page stays blocked). The founder judges the result
// (evals/experiments/competitor-discovery.md); nothing here feeds a kit.

// v1 sent the captured page as the user message; the search then found only the product's own pages (run 1,
// evals/experiments/competitor-discovery-v1.md). v2 puts the page in the instructions, makes the user message the
// search ("alternatives to …") and excludes the product's own domain from the results.
export const COMPETITORS_PROMPT_VERSION = 'v2';

/** Search results the model reads (Exa: up to 10 per request at one price). */
export const SEARCH_RESULTS = 8;

const CompetitorsSchema = z.object({
  competitors: z
    .array(
      z.object({
        name: z.string().min(1),
        url: z.string().regex(/^https?:\/\//),
        evidence: z.string().min(1),
        source: z.string(),
      }),
    )
    .max(3),
  /** Fewer than 2 found, or anything the founder should know. */
  note: z.string(),
});

export interface FoundCompetitor {
  readonly name: string;
  readonly url: string;
  readonly evidence: string;
  readonly source: string;
  /** The home page capture: its title, or why it was blocked. */
  readonly capture:
    { readonly ok: true; readonly title: string } | { readonly ok: false; readonly reason: string };
}

export interface DiscoveryRun {
  readonly productUrl: string;
  /** The product page's title, or why its capture was blocked (the search then reads only the domain). */
  readonly product:
    { readonly ok: true; readonly title: string } | { readonly ok: false; readonly reason: string };
  readonly competitors: readonly FoundCompetitor[];
  readonly note: string;
  readonly seconds: number;
  readonly usd: number;
  readonly model: string;
}

export interface DiscoveryDeps {
  readonly client: LlmClient;
  readonly capture: (
    url: string,
    outDir: string,
    options: { readonly maxPages: number },
  ) => Promise<UrlCapture>;
  readonly log: (line: string) => void;
}

/** The text of a capture the model reads: title, description, headings, then the page text, cut short. */
function pageText(capture: UrlCapture & { status: 'ok' }): string {
  const page = capture.pages[0];
  if (page === undefined) {
    return '';
  }
  return [
    `Title: ${page.title}`,
    ...(page.description === undefined ? [] : [`Description: ${page.description}`]),
    ...((page.headings ?? []).length === 0
      ? []
      : [`Headings: ${(page.headings ?? []).join(' | ')}`]),
    '',
    page.text.slice(0, 4000),
  ].join('\n');
}

/** A capture, or the error it threw (a Playwright timeout on an unstable logo, …): the run goes on without it. */
type Captured = UrlCapture | { readonly status: 'error'; readonly reason: string };

async function tryCapture(deps: DiscoveryDeps, url: string, outDir: string): Promise<Captured> {
  try {
    return await deps.capture(url, outDir, { maxPages: 1 });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { status: 'error', reason: message.split('\n')[0] ?? message };
  }
}

const outcome = (capture: Captured): FoundCompetitor['capture'] => {
  if (capture.status === 'ok') {
    return { ok: true, title: capture.pages[0]?.title ?? '' };
  }
  if (capture.status === 'error') {
    return { ok: false, reason: `capture failed: ${capture.reason}` };
  }
  return {
    ok: false,
    reason: `blocked: ${capture.reason}${capture.title === undefined ? '' : ` (${capture.title})`}`,
  };
};

/** One product: capture it, find its competitors with a web search, capture their home pages. */
export async function discoverCompetitors(
  productUrl: string,
  workDir: string,
  deps: DiscoveryDeps,
): Promise<DiscoveryRun> {
  const started = performance.now();
  deps.log(`▶ ${productUrl}`);
  const product = await tryCapture(deps, productUrl, join(workDir, 'product'));
  const text =
    product.status === 'ok'
      ? pageText(product)
      : `(The page could not be captured: ${product.reason}. Search by its domain.)`;
  const instructions = await loadPrompt('competitors', COMPETITORS_PROMPT_VERSION);
  const host = new URL(productUrl).hostname.replace(/^www\./, '');
  const name = product.status === 'ok' ? (product.pages[0]?.title ?? host) : host;
  const query = `Direct competitors and alternatives to ${name} (${host})`;
  const result = await deps.client.complete({
    task: 'competitors',
    promptVersion: COMPETITORS_PROMPT_VERSION,
    role: 'writer',
    system: `${instructions}\nProduct URL: ${productUrl}\n\nCaptured page:\n"""\n${text}\n"""\n`,
    user: [{ type: 'text', text: query }],
    schema: CompetitorsSchema,
    schemaName: 'competitors',
    maxTokens: 2000,
    fingerprint: { productUrl, text, query },
    webSearch: {
      engine: 'exa',
      maxResults: SEARCH_RESULTS,
      excludeDomains: [host, `www.${host}`],
    },
  });
  const competitors: FoundCompetitor[] = [];
  for (const [index, found] of result.data.competitors.entries()) {
    const home = new URL(found.url).origin;
    const capture = await tryCapture(deps, home, join(workDir, `competitor-${String(index + 1)}`));
    competitors.push({ ...found, url: home, capture: outcome(capture) });
    deps.log(`  ${found.name} ${home} ${capture.status}`);
  }
  return {
    productUrl,
    product: outcome(product),
    competitors,
    note: result.data.note,
    seconds: Math.round((performance.now() - started) / 100) / 10,
    usd: result.call.costUsd,
    model: result.call.model,
  };
}

/** evals/experiments/competitor-discovery.md: per product what was found, for the founder to judge. */
export function discoveryReport(runs: readonly DiscoveryRun[], date: string): string {
  const total = runs.reduce((sum, run) => sum + run.usd, 0);
  const lines = [
    '# Experiment: automatic competitor discovery (S7-W4 C)',
    '',
    `Run ${date} with \`pnpm cli experiment competitors\`. For each product: its home page captured, the writer model`,
    `asked for 2–3 direct competitors grounded in an OpenRouter web search (\`web\` plugin, Exa engine, up to`,
    `${String(SEARCH_RESULTS)} results, the query "Direct competitors and alternatives to <page title> (<domain>)", the product's own`,
    `domain excluded, prompt \`competitors/${COMPETITORS_PROMPT_VERSION}\`), then each competitor's home page captured`,
    'under the usual capture rules (identifiable user agent, robots.txt, a blocked page stays blocked). Not part of',
    'the pipeline. **The founder judges it** (target: ≥ 4 of 5 products with correct competitors); this report',
    'gives no verdict. Times include the captures; US$ is the call cost OpenRouter reported (tokens and search).',
    '',
    'Run 1 (prompt `competitors/v1`, the captured page as the search input, no domain excluded) is kept in',
    '`competitor-discovery-v1.md`: its search returned only the products’ own pages (the model’s notes say so for all',
    'four), US$0.1147. A first v2 run stopped on ragic.com when a capture threw (the logo screenshot timed out); its two',
    'calls (plausible.io, usefathom.com) cost about US$0.05 (the same two calls cost US$0.0511 below) and their',
    'results are not kept. Captures that throw are now reported as "capture failed" and the run goes on. All three',
    'runs: about US$0.29.',
    '',
    `Model: ${[...new Set(runs.map((run) => run.model))].join(', ')} · Total US$${total.toFixed(4)}`,
    '',
  ];
  for (const run of runs) {
    lines.push(
      `## ${run.productUrl}`,
      '',
      `${run.product.ok ? `Captured: “${run.product.title}”` : `Product page not captured (${run.product.reason})`} · ${run.seconds.toFixed(1)} s · US$${run.usd.toFixed(4)}`,
      '',
      '| Competitor | Home page | Evidence (one line) | Capture | Correct? |',
      '|---|---|---|---|---|',
      ...run.competitors.map(
        (found) =>
          `| ${found.name} | ${found.url} | ${found.evidence.replace(/\|/g, '/')}${found.source === '' ? '' : ` ([source](${found.source}))`} | ${found.capture.ok ? `ok: ${found.capture.title.replace(/\|/g, '/')}` : found.capture.reason.replace(/\|/g, '/')} | |`,
      ),
      ...(run.note.trim() === '' ? [] : ['', `Note: ${run.note.trim()}`]),
      '',
    );
  }
  return `${lines.join('\n')}\n`;
}

/** The products the founder named (task S7-W4). */
export const EXPERIMENT_PRODUCTS = [
  'https://plausible.io',
  'https://usefathom.com',
  'https://ragic.com',
  'https://typefully.com',
];
