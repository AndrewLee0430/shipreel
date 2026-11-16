import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import type { Browser, Locator } from 'playwright';
import { chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// One MOCK_LLM thread through the page (UX3 Step 9): the real `next dev` server, the real pipeline with replayed
// model answers and real Remotion renders, driven in Chromium. Excluded from `test:unit` (several minutes); run by
// `pnpm test`. No website is given, so nothing touches the internet. The kit lands in apps/web/out (git-ignored).
// Next 16 runs one dev server per app folder: stop `pnpm dev` before running this test.

const ROOT = resolve(import.meta.dirname, '../../..');
const PORT = 3100 + Math.floor(Math.random() * 400);
// localhost, not 127.0.0.1: Next dev serves HMR (and so hydration) only to allowed dev origins.
const BASE = `http://localhost:${String(PORT)}`;

let server: ChildProcess | undefined;
let browser: Browser | undefined;
let updateText: string;

async function waitForServer(): Promise<void> {
  for (let i = 0; i < 120; i += 1) {
    try {
      // Probe the IPv4 loopback: Node's fetch may try ::1 first, where the dev server does not listen.
      if ((await fetch(`http://127.0.0.1:${String(PORT)}/api/local/env`)).ok) {
        return;
      }
    } catch {
      // not up yet
    }
    await new Promise((done) => setTimeout(done, 1000));
  }
  throw new Error('next dev did not start');
}

const visible = (locator: Locator, timeout = 15_000): Promise<void> =>
  locator.first().waitFor({ state: 'visible', timeout });

/** The kit's step log, as the page polls it. */
async function kitLog(kitId: string): Promise<string[]> {
  const response = await fetch(
    `http://127.0.0.1:${String(PORT)}/api/local/kits/${encodeURIComponent(kitId)}`,
  );
  const job = (await response.json()) as { log: string[] };
  return job.log;
}

beforeAll(async () => {
  updateText = (
    await readFile(join(ROOT, 'fixtures', 'media', 'acme-export-demo.md'), 'utf8')
  ).trim();
  server = spawn(
    process.execPath,
    // The app's own start script: it loads the root .env and checks the Clerk keys the proxy needs (S7-W5).
    [join(ROOT, 'apps', 'web', 'scripts', 'dev.mjs'), '-p', String(PORT)],
    {
      cwd: join(ROOT, 'apps', 'web'),
      // eslint-disable-next-line no-restricted-properties -- the child server inherits this process's environment
      env: { ...process.env, MOCK_LLM: 'true', NEXT_TELEMETRY_DISABLED: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  await waitForServer();
  browser = await chromium.launch();
}, 180_000);

afterAll(async () => {
  await browser?.close();
  server?.kill();
});

describe('the thread (MOCK_LLM, real renders)', () => {
  it('creates a kit from the text and recording, then renders "More varied transitions" without re-running ingest or analyze', async () => {
    if (browser === undefined) {
      throw new Error('no browser');
    }
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto(`${BASE}/local`);
    await visible(page.getByRole('heading', { name: 'What did you ship?' }));
    // The MOCK banner is rendered after hydration and a fetch: once it shows, the composer is live.
    await visible(page.getByText(/Replaying recorded model answers/), 60_000);
    const create = page.getByRole('button', { name: /Create kit/ });
    expect(await create.isDisabled()).toBe(true);
    await page.getByLabel('What did you ship?').fill(updateText);
    expect(await create.isDisabled()).toBe(false);
    await page
      .getByLabel('Recording', { exact: true })
      .setInputFiles(join(ROOT, 'fixtures', 'media', 'acme-export-demo.webm'));
    // The chip appears once ffprobe validated the file (slow while the whole suite runs in parallel).
    await visible(page.getByText(/acme-export-demo\.webm · \d+\.\d s/), 90_000);
    expect(await page.getByRole('button', { name: '16:9', pressed: true }).count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Carousel PDF', pressed: true }).count()).toBe(1);
    await create.click();

    // The user bubble, then the assistant's status with the step names.
    await visible(page.getByText(/^Got it: 16:9 video \+ Carousel/), 60_000);
    await visible(page.getByText(/Preparing the footage|Picking the moments|Writing the brief/));

    // Real renders: a few minutes on a laptop.
    const videoCard = page.getByRole('region', { name: 'video 16:9' });
    await visible(videoCard, 420_000);
    expect(await page.locator('video').count()).toBe(1);
    await visible(videoCard.getByRole('link', { name: 'Download MP4' }));
    const carouselCard = page.getByRole('region', { name: 'carousel' });
    await visible(carouselCard.getByRole('link', { name: 'Download PDF' }));
    expect(await carouselCard.locator('img').count()).toBeGreaterThanOrEqual(3);
    await videoCard.getByRole('button', { name: 'What it says' }).click();
    await visible(videoCard.getByText(/^Claim:/));
    await visible(videoCard.getByRole('button', { name: 'Copy' }));
    await visible(page.getByText(/^Done in /));

    // "More varied transitions" (Q2): one more video card; the kit's log shows ingest, analyze, brief and storyboard reused.
    const src = (await page.locator('video').first().getAttribute('src')) ?? '';
    const kitId = decodeURIComponent(/\/api\/kits\/([^/]+)\//.exec(src)?.[1] ?? '');
    expect(kitId).not.toBe('');
    const logBefore = await kitLog(kitId);
    expect(logBefore.filter((line) => line.startsWith('▶ analyze'))).toHaveLength(1);
    await videoCard.getByRole('button', { name: 'More varied transitions' }).click();
    // The edit's status names the transition level while it renders, then when it is done.
    await visible(page.getByText(/^Transitions: more varied\. Re-rendering the video/), 60_000);
    await visible(
      page.getByText(
        /^Transitions: more varied\. Done in .*; reused ingest\.upload, analyze, brief, storyboard/,
      ),
      420_000,
    );
    expect(await page.locator('video').count()).toBe(2);
    const sources = await page
      .locator('video')
      .evaluateAll((videos) => videos.map((video) => video.getAttribute('src')));
    expect(new Set(sources).size).toBe(2);
    // The new card offers the way back.
    await visible(page.getByRole('button', { name: 'Default transitions' }));
    const logAfter = (await kitLog(kitId)).slice(logBefore.length);
    expect(
      logAfter.some((line) =>
        line.includes('Reusing saved steps: ingest.upload, analyze, brief, storyboard'),
      ),
    ).toBe(true);
    expect(logAfter.some((line) => /^▶ (ingest\.upload|analyze|brief|storyboard)/.test(line))).toBe(
      false,
    );
    expect(logAfter.some((line) => line.startsWith('▶ render'))).toBe(true);
    await page.close();
  }, 900_000);
});
