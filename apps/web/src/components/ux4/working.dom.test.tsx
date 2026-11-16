// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Brief, BriefFlag, OutputFlag, SceneText } from '@shipreel/schema';
import { readingLimit } from '@shipreel/schema';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { JobPreview, JobSnapshot } from '../../lib/jobs';
import { LanguageProvider } from '../ui';
import { EMPTY_BRAND, EMPTY_DRAFT, Ux4Provider } from './state';
import { WorkingScreen } from './WorkingScreen';

// The UX4 working page (PRD §6 製作中, F-5, D36) in jsdom with a stubbed fetch standing in for the job API: the 20 s
// preview, the countdown running out, an edit pausing it, live counts against the limits, a red-flagged line keeping
// Render now off until it is edited, an emptied claim refused, the early posts and carousel, and the file list.

const brief: Brief = {
  audience: 'existing_users',
  claim: 'Export any report to CSV',
  cta: { label: 'Try the CSV export', url: 'https://acme.example/reports' },
  hooks: {},
  userProvidedFacts: [],
  flags: [],
};

const scene = (
  id: string,
  kind: 'hook' | 'chapter' | 'showcase' | 'claim' | 'cta',
  frames: number,
  text: string,
): SceneText['scenes'][number] => ({
  id,
  kind,
  durationFrames: frames,
  captions: { en: text },
  limits: { captions: { en: readingLimit(frames, 'en') } },
});

const sceneText: SceneText = {
  templateId: 'changelog',
  promptVersion: 'storyboard/v3',
  variant: 'close',
  locales: ['en'],
  scenes: [
    scene('intro', 'hook', 60, 'Exports just got easy'),
    scene('chapter-1', 'chapter', 45, 'Export menu'),
    scene('showcase-1', 'showcase', 120, 'Open Export on any report'),
    scene('claim', 'claim', 90, 'Export any report to CSV'),
    scene('cta', 'cta', 75, 'Try the CSV export'),
  ],
  flags: [],
};

const preview = (overrides: Partial<JobPreview> = {}): JobPreview => ({
  state: 'counting',
  countdownMs: 20_000,
  remainingMs: 18_000,
  version: 1,
  editDistance: 0,
  brief,
  sceneText,
  blockers: [],
  rejected: [],
  ...overrides,
});

const job = (overrides: Partial<JobSnapshot> = {}): JobSnapshot => ({
  id: 'kit-1',
  state: 'running',
  step: 'previewing',
  preview: preview(),
  log: [],
  inputs: { uploads: [] },
  files: [],
  flags: [],
  spentUsd: 0,
  edits: [],
  skipped: [],
  masks: {},
  versions: [],
  startedAt: new Date(Date.now() - 36_000).toISOString(),
  ...overrides,
});

interface Call {
  readonly url: string;
  readonly body: unknown;
}

/**
 * GET /api/kits/kit-1 answers the snapshots in turn (the last one repeats); POST /preview and /render answer with
 * `onPost` (default: the posted edit leaves the preview paused, unflagged, with the edited text).
 */
function stubApi(
  snapshots: JobSnapshot[],
  onPost: (url: string, body: unknown) => unknown = () => preview({ state: 'paused' }),
): Call[] {
  const calls: Call[] = [];
  let index = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      calls.push({ url, body });
      const data =
        init?.method === 'POST'
          ? onPost(url, body)
          : snapshots[Math.min(index++, snapshots.length - 1)];
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(data) });
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount(pollMs = 20, language: 'en' | 'zh-TW' = 'en') {
  const navigate = vi.fn<(href: string) => void>();
  render(
    <LanguageProvider initial={language}>
      <Ux4Provider
        navigate={navigate}
        initialBrand={EMPTY_BRAND}
        initialDraft={EMPTY_DRAFT}
        persist={false}
      >
        <WorkingScreen id="kit-1" pollMs={pollMs} />
      </Ux4Provider>
    </LanguageProvider>,
  );
  return { navigate };
}

const renderNowButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Render now' });
const posts = (calls: readonly Call[], path: string) =>
  calls.filter((call) => call.url === `/api/kits/kit-1/${path}`);

describe('UX4 working page', () => {
  it('shows the 4 steps and the 20 s preview with the claim, the CTA and each scene with its limit', async () => {
    stubApi([job()]);
    mount(60_000);
    await screen.findByText('What your video will say');
    expect(screen.getByRole('timer').textContent).toBe('18');
    expect(screen.getByText('Your turn: check the wording')).toBeTruthy();
    expect(screen.getByText('Rendering starts in 18 s unless you edit')).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Claim' }).value).toBe(
      'Export any report to CSV',
    );
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Call to action' }).value).toBe(
      'Try the CSV export',
    );
    expect(screen.getByText('→ acme.example')).toBeTruthy();
    // The claim against PRD F-4: 5 of 10 words (S7-W1.2); the chapter card 10 / 25 characters (1.5 s).
    expect(screen.getByText('5 / 10 words')).toBeTruthy();
    expect(screen.getByText('10 / 25')).toBeTruthy();
    expect(screen.getByText('Uses the claim above')).toBeTruthy();
    expect(screen.getByText('Uses the call to action above')).toBeTruthy();
    expect(renderNowButton().disabled).toBe(false);
    expect(document.querySelector('[data-step="reading"]')?.getAttribute('data-status')).toBe(
      'done',
    );
    expect(document.querySelector('[data-step="planning"]')?.getAttribute('data-status')).toBe(
      'todo',
    );
  });

  it('goes on when the countdown runs out: the preview closes and the steps move to rendering', async () => {
    stubApi([
      job(),
      job({
        step: 'render',
        preview: preview({ state: 'closed' }),
        early: {
          posts: [
            { platform: 'x', locale: 'en', text: 'Export any report to CSV. Filters stay on.' },
          ],
          carousel: ['carousel-01.png'],
        },
      }),
    ]);
    mount();
    await screen.findByText('What your video will say');
    await waitFor(() => {
      expect(screen.queryByText('What your video will say')).toBeNull();
    });
    expect(document.querySelector('[data-step="rendering"]')?.getAttribute('data-status')).toBe(
      'running',
    );
    // The claim, the posts and the carousel show before the videos finish.
    const early = screen.getByTestId('early');
    expect(within(early).getByText('Export any report to CSV')).toBeTruthy();
    expect(within(early).getByText('Export any report to CSV. Filters stay on.')).toBeTruthy();
    expect(
      within(early)
        .getByRole<HTMLImageElement>('img', { name: 'Carousel page 1' })
        .getAttribute('src'),
    ).toBe('/api/kits/kit-1/files/carousel-01.png');
    expect(within(early).getByText('Videos are rendering…')).toBeTruthy();
  });

  it('pauses the countdown on the first keystroke, and updates the count at once (< 1 s)', async () => {
    const calls = stubApi([job()]);
    mount(60_000);
    const caption = await screen.findByRole<HTMLInputElement>('textbox', {
      name: 'Scene 3 · Caption',
    });
    const started = performance.now();
    fireEvent.change(caption, { target: { value: 'Open Export from the toolbar' } });
    expect(screen.getByText('24 / 68')).toBeTruthy();
    expect(performance.now() - started).toBeLessThan(1000);
    // Paused at once: the timer gives way to the paused badge, and an empty edit pauses the server's countdown.
    expect(screen.queryByRole('timer')).toBeNull();
    expect(screen.getByText('Paused')).toBeTruthy();
    await waitFor(() => {
      expect(posts(calls, 'preview')[0]?.body).toEqual({ edits: {} });
    });
    // Then the edit itself, as a new brief version.
    await waitFor(() => {
      expect(posts(calls, 'preview')[1]?.body).toEqual({
        edits: { scenes: { 'showcase-1': { captions: { en: 'Open Export from the toolbar' } } } },
      });
    });
  });

  it('marks an over-limit line and does not send it (the scene keeps its old line)', async () => {
    const calls = stubApi([job()]);
    mount(60_000);
    const chapter = await screen.findByRole<HTMLInputElement>('textbox', {
      name: 'Scene 2 · Caption',
    });
    fireEvent.change(chapter, { target: { value: 'Every export in one single menu now' } });
    expect(screen.getByText('29 / 25')).toBeTruthy();
    expect(
      screen.getByText('Too long to read in 1.5 s. Shorten it, or the scene keeps the old line.'),
    ).toBeTruthy();
    expect(chapter.getAttribute('aria-invalid')).toBe('true');
    await new Promise((done) => setTimeout(done, 700));
    expect(posts(calls, 'preview').map((call) => call.body)).toEqual([{ edits: {} }]);
  });

  it('counts the claim live against PRD F-4: words in English, characters in zh-TW (S7-W1.2)', async () => {
    stubApi([job()]);
    mount(60_000);
    const claim = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Claim' });
    const counter = () => document.querySelector('[data-count="claim"]');
    expect(counter()?.textContent).toBe('5 / 10 words');
    fireEvent.change(claim, {
      target: { value: 'Export any saved report to CSV with all of your filters' },
    });
    expect(counter()?.textContent).toBe('11 / 10 words');
    expect(counter()?.className).toContain('text-flag');
    expect(
      screen.getByText('A claim has at most 10 words. Shorten it, or the claim stays as it was.'),
    ).toBeTruthy();
    cleanup();

    const zhBrief = { ...brief, claim: '報表一鍵匯出 CSV' };
    const zhText: SceneText = { ...sceneText, locales: ['zh-TW'], scenes: [] };
    stubApi([job({ preview: preview({ brief: zhBrief, sceneText: zhText }) })]);
    mount(60_000, 'zh-TW');
    const zhClaim = await screen.findByRole<HTMLInputElement>('textbox', { name: '主張' });
    expect(zhClaim.value).toBe('報表一鍵匯出 CSV');
    expect(counter()?.textContent).toBe('7 / 15 字');
    fireEvent.change(zhClaim, { target: { value: '每一份報表現在都可以一鍵匯出成乾淨的檔案' } });
    expect(counter()?.textContent).toBe('20 / 15 字');
    expect(counter()?.className).toContain('text-flag');
  });

  it('shows a line generated over its limit as flagged, without promising an older line (S7-W1.2)', async () => {
    // Guardrail 3 could not shorten the intro's main line: it is saved over its 2 s limit, with a `length` flag.
    const generated = 'Export saved reports to CSV, with filters intact';
    const over: SceneText = {
      ...sceneText,
      scenes: sceneText.scenes.map((entry) =>
        entry.id === 'intro' ? { ...entry, captions: { en: generated } } : entry,
      ),
      flags: [
        {
          output: 'storyboard',
          field: 'scenes.intro.captions.en',
          text: '41 > 34',
          reason: 'length',
        },
      ],
    };
    const calls = stubApi([job({ preview: preview({ sceneText: over }) })]);
    mount(60_000);
    const intro = await screen.findByRole<HTMLInputElement>('textbox', {
      name: 'Scene 1 · Caption',
    });
    expect(intro.value).toBe(generated);
    expect(intro.getAttribute('aria-invalid')).toBe('true');
    expect(document.querySelector('[data-count="scenes.intro.captions"]')?.textContent).toBe(
      '41 / 34',
    );
    expect(
      screen.getByText(
        'Too long to read in 2 s. Shorten it, or the video shows the line as generated.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/keeps the old line/)).toBeNull();
    // Not a rule 1 / 2 flag: the countdown runs and Render now stays on (PRD §2.3).
    expect(screen.getByRole('timer').textContent).toBe('18');
    expect(renderNowButton().disabled).toBe(false);
    // A shortened line that fits is sent as usual.
    fireEvent.change(intro, { target: { value: 'CSV export, filters kept' } });
    expect(
      screen.queryByText(
        'Too long to read in 2 s. Shorten it, or the video shows the line as generated.',
      ),
    ).toBeNull();
    await waitFor(() => {
      expect(posts(calls, 'preview').at(-1)?.body).toEqual({
        edits: { scenes: { intro: { captions: { en: 'CSV export, filters kept' } } } },
      });
    });
  });

  it('keeps Render now off while a red-flagged line is open, until that line is edited (D36)', async () => {
    const flag: OutputFlag = {
      output: 'storyboard',
      field: 'scenes.chapter-1.captions.en',
      text: '3x',
      reason: 'unverified_number',
    };
    const flagged = preview({
      state: 'blocked',
      sceneText: {
        ...sceneText,
        scenes: sceneText.scenes.map((s) =>
          s.id === 'chapter-1' ? { ...s, captions: { en: 'Exports 3x faster' } } : s,
        ),
        flags: [flag],
      },
      blockers: [flag],
    });
    delete (flagged as { remainingMs?: number }).remainingMs;
    const calls = stubApi([job({ preview: flagged })], (_url, body) => {
      const edits = (body as { edits: { scenes?: Record<string, unknown> } }).edits;
      return edits.scenes === undefined
        ? flagged
        : preview({
            state: 'paused',
            version: 2,
            sceneText: {
              ...sceneText,
              scenes: sceneText.scenes.map((s) =>
                s.id === 'chapter-1' ? { ...s, captions: { en: 'Export menu' } } : s,
              ),
            },
          });
    });
    mount(60_000);
    await screen.findByText('What your video will say');
    expect(renderNowButton().disabled).toBe(true);
    expect(screen.queryByRole('timer')).toBeNull();
    expect(
      screen.getByText('This number is not in your text: “3x”. Edit the line to render.'),
    ).toBeTruthy();
    expect(screen.getByText('A line needs your edit before rendering can start.')).toBeTruthy();
    const chapter = screen.getByRole<HTMLInputElement>('textbox', { name: 'Scene 2 · Caption' });
    expect(chapter.getAttribute('aria-invalid')).toBe('true');

    fireEvent.change(chapter, { target: { value: 'Export menu' } });
    await waitFor(() => {
      expect(renderNowButton().disabled).toBe(false);
    });
    expect(screen.queryByText(/This number is not in your text/)).toBeNull();
    expect(posts(calls, 'preview').at(-1)?.body).toEqual({
      edits: { scenes: { 'chapter-1': { captions: { en: 'Export menu' } } } },
    });
    await act(async () => {
      fireEvent.click(renderNowButton());
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(posts(calls, 'render')).toHaveLength(1);
    });
  });

  it('refuses an emptied claim: it says so and never sends it', async () => {
    const calls = stubApi([job()]);
    mount(60_000);
    const claim = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Claim' });
    fireEvent.change(claim, { target: { value: '' } });
    expect(screen.getByText('This line cannot be empty: edit it instead.')).toBeTruthy();
    expect(claim.getAttribute('aria-invalid')).toBe('true');
    await new Promise((done) => setTimeout(done, 700));
    expect(
      posts(calls, 'preview').some(
        (call) => (call.body as { edits: { claim?: string } }).edits.claim !== undefined,
      ),
    ).toBe(false);
  });

  it('flags in the claim show on the claim row (brief flags and the claim scene alike)', async () => {
    const flag: BriefFlag = { field: 'claim', text: 'faster', reason: 'comparative' };
    stubApi([job({ preview: preview({ state: 'blocked', blockers: [flag] }) })]);
    mount(60_000);
    await screen.findByText('What your video will say');
    expect(
      screen.getByText(
        'This comparison is not backed by your text: “faster”. Edit the line to render.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Claim' }).getAttribute('aria-invalid')).toBe(
      'true',
    );
  });

  it('opens the results page when the kit is done, with the file list and a link meanwhile', async () => {
    stubApi([
      job({
        state: 'done',
        step: 'render',
        preview: preview({ state: 'closed' }),
        brief,
        files: [
          { name: 'video-16x9-abc.mp4' },
          { name: 'carousel-abc.pdf' },
          { name: 'copy-x-en.txt' },
        ],
      }),
    ]);
    const { navigate } = mount();
    const files = await screen.findByTestId('files');
    expect(within(files).getByText('Your kit is ready')).toBeTruthy();
    // The results page (S7-W2) opens on its own; the button is there in case it does not.
    expect(navigate).toHaveBeenCalledWith('/kits/kit-1/results');
    navigate.mockClear();
    fireEvent.click(within(files).getByRole('button', { name: 'See the results' }));
    expect(navigate).toHaveBeenCalledWith('/kits/kit-1/results');
    const links = within(files).getAllByRole<HTMLAnchorElement>('link', { name: 'Download' });
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/api/kits/kit-1/files/video-16x9-abc.mp4',
      '/api/kits/kit-1/files/carousel-abc.pdf',
      '/api/kits/kit-1/files/copy-x-en.txt',
    ]);
    expect(document.querySelector('[data-step="rendering"]')?.getAttribute('data-status')).toBe(
      'done',
    );
    fireEvent.click(within(files).getByRole('button', { name: 'Make another kit' }));
    expect(navigate).toHaveBeenCalledWith('/create');
  });
});

describe('services down (S7-W3)', () => {
  it('says what to start when the kit database cannot be read, and keeps trying', async () => {
    const down = {
      error:
        'This needs the local database and storage (docker compose up -d, then pnpm db:migrate): connect ECONNREFUSED',
    } as unknown as JobSnapshot;
    stubApi([down, job()]);
    mount(10);
    expect((await screen.findByRole('alert')).textContent).toContain('docker compose up -d');
    // The next poll reads the kit: the preview shows and the message goes.
    expect(await screen.findByTestId('preview')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
