import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AiConfig } from '@shipreel/config';
import type { Brief, Frame, LlmRole, Locale, ProductUnderstanding } from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import { fixturePath } from './openrouter.js';
import { createLlmClient, DEFAULT_FIXTURES_DIR } from './replay.js';
import { analyze } from './steps/analyze.js';
import { brief } from './steps/brief.js';

// MOCK_LLM replay of the real S2 demo run (recorded by src/scripts/run-brief-demo.ts). No network.

const MOCK: AiConfig = {
  provider: 'openrouter',
  mock: true,
  apiKey: undefined,
  models: {},
  storyboardCritic: false,
  elevenLabsApiKey: undefined,
};

interface DemoRun {
  frames: Omit<Frame, 'path'>[];
  understanding: ProductUnderstanding;
  brief: Brief;
}

async function demoRun(locale: Locale): Promise<DemoRun> {
  return JSON.parse(
    await readFile(join(DEFAULT_FIXTURES_DIR, `demo-run-${locale}.json`), 'utf8'),
  ) as DemoRun;
}

describe.each(['en', 'zh-TW'] as const)('MOCK_LLM replay of the %s demo run', (locale) => {
  it('reproduces analyze and brief from recorded fixtures', async () => {
    const run = await demoRun(locale);
    const updateText = await readFile(
      new URL('../../../fixtures/media/acme-export-demo.md', import.meta.url),
      'utf8',
    );
    const client = createLlmClient(MOCK);
    const frames: Frame[] = run.frames.map((frame) => ({
      ...frame,
      path: 'not-read-in-mock-mode.jpg',
    }));
    const understanding = await analyze({ updateText, frames, locale }, { client });
    expect(understanding.data).toEqual(run.understanding);
    expect(understanding.calls[0]).toMatchObject({ mocked: true, costUsd: 0 });

    const result = await brief(
      {
        understanding: understanding.data,
        updateText,
        hookPlatforms: ['x', 'linkedin'],
        locale,
        userProvidedFacts: ['Exports handle up to 100,000 rows per report.'],
        ctaUrl: 'https://acme-demo.test/reports',
      },
      { client },
    );
    // Flags are recomputed by today's guardrails, so compare everything else with the recording.
    expect({ ...result.data, flags: [] }).toEqual({ ...run.brief, flags: [] });
    // The only number used is the user-provided 100,000, so nothing is flagged.
    expect(result.data.flags).toEqual([]);
  });
});

describe('recorded MOCK_LLM fixtures', () => {
  it('sit at the path their fingerprint replays from', async () => {
    const names = (await readdir(DEFAULT_FIXTURES_DIR, { recursive: true })).filter(
      (name) => name.endsWith('.json') && !name.startsWith('demo-run-'),
    );
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      const path = join(DEFAULT_FIXTURES_DIR, name);
      const fixture = JSON.parse(await readFile(path, 'utf8')) as {
        task: string;
        promptVersion: string;
        role: LlmRole;
        fingerprint: unknown;
      };
      expect(
        fixturePath(
          DEFAULT_FIXTURES_DIR,
          fixture.task,
          fixture.promptVersion,
          fixture.role,
          fixture.fingerprint,
        ),
      ).toBe(path);
    }
  });
});
