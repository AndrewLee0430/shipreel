import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

import { loadConfig } from '@shipreel/config';
import { extractFrames, normalizeRecording } from '@shipreel/media';
import type { Locale, LlmCall } from '@shipreel/schema';
import { LocaleSchema } from '@shipreel/schema';

import { createLlmClient, DEFAULT_FIXTURES_DIR } from '../replay.js';
import { analyze } from '../steps/analyze.js';
import { brief } from '../steps/brief.js';

// S2 exit check: from the demo recording to a brief with real OpenRouter calls, timed end to end
// (PRD F-4: < 60 s). Records the responses as MOCK_LLM fixtures and writes a summary used by the replay test.
// Run: node --env-file=.env packages/ai/dist/scripts/run-brief-demo.js [en|zh-TW]

const FIXTURES = fileURLToPath(new URL('../../../../fixtures/media/', import.meta.url));
export const DEMO_FACTS = ['Exports handle up to 100,000 rows per report.'];
export const DEMO_CTA_URL = 'https://acme-demo.test/reports';

async function main(): Promise<void> {
  const locale: Locale = LocaleSchema.parse(process.argv[2] ?? 'en');
  const { ai } = loadConfig(['ai']);
  const calls: LlmCall[] = [];
  const client = createLlmClient(ai, {
    recordDir: DEFAULT_FIXTURES_DIR,
    onCall: (call) => calls.push(call),
  });
  const updateText = await readFile(join(FIXTURES, 'acme-export-demo.md'), 'utf8');
  const work = await mkdtemp(join(tmpdir(), 'shipreel-brief-'));

  const t0 = Date.now();
  const normalized = join(work, 'normalized.mp4');
  await normalizeRecording(join(FIXTURES, 'acme-export-demo.webm'), normalized);
  const frames = await extractFrames(normalized, join(work, 'frames'), { assetId: 'demo-rec' });
  const t1 = Date.now();
  const understanding = await analyze({ updateText, frames, locale }, { client });
  const t2 = Date.now();
  const result = await brief(
    {
      understanding: understanding.data,
      updateText,
      hookPlatforms: ['x', 'linkedin'],
      locale,
      userProvidedFacts: DEMO_FACTS,
      ctaUrl: DEMO_CTA_URL,
    },
    { client },
  );
  const t3 = Date.now();

  const summary = {
    locale,
    timingsMs: { ingest: t1 - t0, analyze: t2 - t1, brief: t3 - t2, total: t3 - t0 },
    frames: frames.map(({ assetId, atMs, width, height, reason }) => ({
      assetId,
      atMs,
      width,
      height,
      reason,
    })),
    understanding: understanding.data,
    brief: result.data,
    calls,
    costUsd: Math.round(calls.reduce((sum, call) => sum + call.costUsd, 0) * 1e6) / 1e6,
  };
  await mkdir(DEFAULT_FIXTURES_DIR, { recursive: true });
  await writeFile(
    join(DEFAULT_FIXTURES_DIR, `demo-run-${locale}.json`),
    `${JSON.stringify(summary, null, 2)}\n`,
  );
  console.log(
    JSON.stringify(
      { locale, timingsMs: summary.timingsMs, costUsd: summary.costUsd, frames: frames.length },
      null,
      2,
    ),
  );
  console.log(JSON.stringify(result.data, null, 2));
}

await main();
