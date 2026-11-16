// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Brief, OutputSelection, SceneKind, SceneText } from '@shipreel/schema';
import { readingLimit } from '@shipreel/schema';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { JobSnapshot, KitVersion } from '../../lib/jobs';
import { LanguageProvider } from '../ui';
import { ResultsScreen } from './ResultsScreen';
import { EMPTY_BRAND, EMPTY_DRAFT, Ux4Provider } from './state';

// The UX4 results page (PRD §6 結果頁, S7-W2 R2/R4) in jsdom with a stubbed fetch standing in for the kit API: the tabs
// of the selected version, the versions list (newest first, collapsed after 5, selecting one), Download all (.zip) of
// the selected version, the music end-of-range message offering None, text Apply within the preview's limits, the hook
// switch and the no_safe_hook message.

const brief: Brief = {
  audience: 'existing_users',
  claim: 'Export any report to CSV',
  cta: { label: 'Try the CSV export', url: 'https://acme.example/reports' },
  proofMoment: {
    assetId: 'rec',
    atMs: 25_000,
    box: [0.1, 0.1, 0.3, 0.2],
    reason: 'filtering by country',
  },
  hooks: {
    x: {
      options: ['Exports are 3x faster.', 'Your report, now a spreadsheet.', 'CSV in one click.'],
      chosen: 0,
    },
    linkedin: { options: ['Beats Acme.', 'Better than Rival.', 'Faster than ever.'] },
  },
  userProvidedFacts: [],
  flags: [
    { field: 'hooks.x.0', text: '3x', reason: 'unverified_number' },
    { field: 'hooks.linkedin.0', text: 'Acme', reason: 'competitor_name' },
    { field: 'hooks.linkedin.1', text: 'Better than', reason: 'comparative' },
    { field: 'hooks.linkedin.2', text: 'Faster than', reason: 'comparative' },
  ],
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

const V1_FILES = [
  'video-16x9-en-aaa.mp4',
  'cover-16x9-en-aaa.png',
  'video-9x16-en-aaa.mp4',
  'carousel-en-aaa-01.png',
  'carousel-en-aaa-02.png',
  'carousel-en-aaa.pdf',
  'texts/1111111111/copy-x-en.txt',
];

const version = (number: number, overrides: Partial<KitVersion> = {}): KitVersion => ({
  id: `v${String(number)}`,
  number,
  change: number === 1 ? { kind: 'created' } : { kind: 'transitions', level: 'varied' },
  state: 'done',
  createdAt: '2026-11-09T10:00:00.000Z',
  files: V1_FILES,
  ...overrides,
});

/** The rendered videos' scene times (frames): 16:9 with a longer intro than the text's, 9:16 without the chapter card. */
const time = (sceneId: string, kind: SceneKind, from: number, durationInFrames: number) => ({
  sceneId,
  kind,
  from,
  durationInFrames,
  shownFrame: from + Math.min(durationInFrames - 1, 44),
});
const SCENE_TIMES: NonNullable<KitVersion['sceneTimes']> = {
  '16:9': [
    time('intro', 'hook', 0, 75),
    time('chapter-1', 'chapter', 75, 45),
    time('showcase-1', 'showcase', 120, 120),
    time('claim', 'claim', 240, 90),
    time('cta', 'cta', 330, 75),
  ],
  '9:16': [
    time('intro', 'hook', 0, 60),
    time('showcase-1', 'showcase', 60, 120),
    time('claim', 'claim', 180, 90),
    time('cta', 'cta', 270, 75),
  ],
};

const SELECTION: OutputSelection = {
  videoRatios: ['16:9', '9:16'],
  carousel: true,
  imageCardRatios: [],
  gif: false,
  copyPlatforms: ['x', 'linkedin'],
  changelog: false,
  newsletter: false,
  locales: ['en'],
};

const job = (overrides: Partial<JobSnapshot> = {}): JobSnapshot => ({
  id: 'kit-1',
  state: 'done',
  log: [],
  brief,
  sceneText,
  briefVersion: 1,
  storyboard: { scenes: [] } as unknown as JobSnapshot['storyboard'],
  selection: SELECTION,
  transitions: 'default',
  music: { mood: 'upbeat', trackId: 'funky', trackTitle: 'Funky House', energy: 'upbeat' },
  inputs: { uploads: ['demo.webm'] },
  files: [],
  flags: [],
  spentUsd: 0,
  edits: [],
  skipped: [{ platform: 'linkedin', reason: 'no_safe_hook' }],
  masks: {},
  versions: [version(1)],
  startedAt: '2026-11-09T10:00:00.000Z',
  ...overrides,
});

interface Call {
  readonly url: string;
  readonly body: unknown;
}

/** GET /api/kits/kit-1 answers the snapshot; file GETs answer text; POST /edits answers `onPost` with its status. */
function stubApi(
  snapshot: () => JobSnapshot,
  onPost: (body: unknown) => { status: number; data: unknown } = () => ({
    status: 202,
    data: { ok: true, editId: 'edit-1', versionId: 'v2' },
  }),
): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      calls.push({ url, body });
      if (init?.method === 'POST') {
        const answer = onPost(body);
        return Promise.resolve({
          ok: answer.status < 300,
          status: answer.status,
          json: () => Promise.resolve(answer.data),
        });
      }
      if (url.includes('/files/')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          text: () => Promise.resolve(`Text of ${decodeURIComponent(url.split('/').at(-1) ?? '')}`),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(snapshot()) });
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount() {
  const navigate = vi.fn<(href: string) => void>();
  render(
    <LanguageProvider initial="en">
      <Ux4Provider
        navigate={navigate}
        initialBrand={EMPTY_BRAND}
        initialDraft={EMPTY_DRAFT}
        persist={false}
      >
        <ResultsScreen id="kit-1" pollMs={20} />
      </Ux4Provider>
    </LanguageProvider>,
  );
  return { navigate };
}

const posts = (calls: readonly Call[]) =>
  calls.filter((call) => call.url === '/api/kits/kit-1/edits').map((call) => call.body);

describe('results page (S7-W2)', () => {
  it('shows a tab per rendered ratio, the carousel and posts; GIF & cards only when such files exist', async () => {
    stubApi(() => job());
    mount();
    const tabs = await screen.findAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      '16:9 video',
      '9:16 video',
      'Carousel PDF',
      'Posts & changelog',
    ]);
    expect(screen.getByRole('heading', { name: 'Export any report to CSV' })).toBeTruthy();
    expect(screen.getByText('Version 1 · English')).toBeTruthy();
    // The player plays the rendered file and names the track.
    const video = screen.getByLabelText<HTMLVideoElement>('16:9 video');
    expect(video.getAttribute('src')).toBe('/api/kits/kit-1/files/video-16x9-en-aaa.mp4');
    expect(screen.getByTestId('track').textContent).toBe('Music: Funky House');
    // The brief card, read-only.
    const card = screen.getByTestId('brief');
    expect(within(card).getByText('Existing users')).toBeTruthy();
    expect(within(card).getByText('0:25 · filtering by country')).toBeTruthy();
    expect(within(card).getByText('Try the CSV export')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Carousel PDF' }));
    expect(screen.getByAltText('Carousel page 2').getAttribute('src')).toBe(
      '/api/kits/kit-1/files/carousel-en-aaa-02.png',
    );
    cleanup();

    stubApi(() =>
      job({ versions: [version(1, { files: [...V1_FILES, 'clip-abc.gif', 'clip-abc.mp4'] })] }),
    );
    mount();
    expect(await screen.findByRole('tab', { name: 'GIF & cards' })).toBeTruthy();
  });

  it('lists versions newest first, collapsed after 5; selecting one shows its files and zips that version', async () => {
    const versions = [1, 2, 3, 4, 5, 6, 7].map((n) =>
      version(
        n,
        n === 2 ? { files: ['video-16x9-en-bbb.mp4', 'texts/2222222222/copy-x-en.txt'] } : {},
      ),
    );
    stubApi(() => job({ versions }));
    mount();
    const list = await screen.findByTestId('versions');
    const chips = () =>
      within(list)
        .getAllByRole('button')
        .filter((button) => button.dataset.version !== undefined);
    expect(chips().map((chip) => chip.dataset.version)).toEqual(['v7', 'v6', 'v5', 'v4', 'v3']);
    expect(chips()[0]?.getAttribute('aria-pressed')).toBe('true');
    expect(chips()[0]?.textContent).toBe('v7 · Varied transitions');
    expect(screen.getByTestId('zip').getAttribute('href')).toBe('/api/kits/kit-1/zip?version=v7');
    fireEvent.click(within(list).getByRole('button', { name: 'Show 2 more' }));
    expect(chips().map((chip) => chip.dataset.version)).toEqual([
      'v7',
      'v6',
      'v5',
      'v4',
      'v3',
      'v2',
      'v1',
    ]);
    expect(chips().at(-1)?.textContent).toBe('v1 · Original');
    fireEvent.click(within(list).getByRole('button', { name: /^v2 ·/ }));
    expect(screen.getByText('Version 2 · English')).toBeTruthy();
    expect(screen.getByTestId('zip').getAttribute('href')).toBe('/api/kits/kit-1/zip?version=v2');
    // Version 2 has one ratio and its own post text.
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      '16:9 video',
      'Posts & changelog',
    ]);
    expect(screen.getByLabelText<HTMLVideoElement>('16:9 video').getAttribute('src')).toBe(
      '/api/kits/kit-1/files/video-16x9-en-bbb.mp4',
    );
    fireEvent.click(within(list).getByRole('button', { name: 'Show fewer' }));
    expect(chips()).toHaveLength(5);
  });

  it('a running change keeps the shown version downloadable and opens the new one when it is done', async () => {
    let current = job({ versions: [version(1), version(2, { state: 'running' })] });
    stubApi(() => current);
    mount();
    expect(await screen.findByRole('status')).toBeTruthy();
    expect(screen.getByText(/Version 2 is rendering/)).toBeTruthy();
    expect(screen.getByTestId('zip').getAttribute('href')).toBe('/api/kits/kit-1/zip?version=v1');
    current = job({ versions: [version(1), version(2)] });
    await waitFor(() => {
      expect(screen.getByTestId('zip').getAttribute('href')).toBe('/api/kits/kit-1/zip?version=v2');
    });
  });

  it('music at the end of the range says so and offers None', async () => {
    const calls = stubApi(
      () => job(),
      (body) =>
        (body as { music?: string }).music === 'calm'
          ? {
              status: 202,
              data: {
                ok: true,
                editId: 'edit-1',
                music: { mood: 'calm', trackTitle: 'Slow Morning', unchanged: 'calmest' },
              },
            }
          : { status: 202, data: { ok: true, editId: 'edit-2', versionId: 'v2' } },
    );
    mount();
    const polish = await screen.findByTestId('polish');
    expect(within(polish).getByTestId('music-now').textContent).toBe(
      'Now: Funky House · fades out over the last scene',
    );
    expect(
      within(polish).getByRole('button', { name: 'Upbeat' }).getAttribute('aria-pressed'),
    ).toBe('true');
    fireEvent.click(within(polish).getByRole('button', { name: 'Calmer' }));
    const status = await within(polish).findByRole('status');
    expect(status.textContent).toContain(
      '“Slow Morning” is already the calmest track that fits this video. Choose None for no music.',
    );
    fireEvent.click(within(status).getByRole('button', { name: 'Use no music' }));
    await waitFor(() => {
      expect(posts(calls)).toEqual([{ music: 'calm' }, { music: 'none' }]);
    });
  });

  it('transitions and added formats post one change each; the text-only kit gets the recording hint', async () => {
    const calls = stubApi(() => job());
    mount();
    const polish = await screen.findByTestId('polish');
    fireEvent.click(within(polish).getByRole('button', { name: 'Varied' }));
    await waitFor(() => {
      expect(posts(calls)).toEqual([{ transitions: 'varied' }]);
    });
    const formats = within(polish).getByTestId('formats');
    expect(within(formats).getByRole('button', { name: '✓ 16:9 video' })).toHaveProperty(
      'disabled',
      true,
    );
    expect(
      within(formats)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual([
      '✓ 16:9 video',
      '✓ 9:16 video',
      '+ 4:5 video',
      '✓ Carousel PDF',
      '+ GIF',
      '+ 16:9 image card',
      '+ 4:5 image card',
      '✓ X post',
      '✓ LinkedIn post',
      '+ Threads post',
      '+ Instagram post',
      '+ Shorts / TikTok title',
      '+ Changelog entry',
      '+ Newsletter blurb',
    ]);
    await waitFor(() => {
      expect(within(formats).getByRole('button', { name: '+ GIF' })).toHaveProperty(
        'disabled',
        false,
      );
    });
    fireEvent.click(within(formats).getByRole('button', { name: '+ GIF' }));
    await waitFor(() => {
      expect(posts(calls)).toEqual([{ transitions: 'varied' }, { gif: true }]);
    });
    cleanup();

    // A text-only (L0) kit: no storyboard, no scene text.
    const text = job({
      versions: [version(1, { files: ['texts/1111111111/copy-x-en.txt'] })],
      selection: { ...SELECTION, videoRatios: [], carousel: false },
    });
    delete (text as { storyboard?: unknown }).storyboard;
    delete (text as { sceneText?: unknown }).sceneText;
    stubApi(() => text);
    mount();
    const l0 = await screen.findByTestId('polish');
    expect(
      within(l0).getByText(
        'This kit is text only. Upload a recording or screenshots for videos, a carousel and a GIF: the kit gets much better.',
      ),
    ).toBeTruthy();
    expect(within(l0).queryByRole('button', { name: '+ 4:5 video' })).toBeNull();
    expect(within(l0).getByRole('button', { name: '+ Changelog entry' })).toBeTruthy();
    expect(within(l0).queryByRole('group', { name: 'Music' })).toBeNull();
  });

  it('Edit wording is collapsed by default, under the versions, and out of Quick polish (S7-W4 U4)', async () => {
    stubApi(() => job());
    mount();
    const section = await screen.findByTestId('edit-wording');
    const toggle = within(section).getByRole('button', { name: /Edit wording/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(within(section).queryByRole('textbox')).toBeNull();
    // Quick polish keeps music, transitions, formats and masks, and no text field.
    const polish = screen.getByTestId('polish');
    expect(within(polish).queryByRole('textbox')).toBeNull();
    expect(within(polish).queryByRole('button', { name: /^Apply/ })).toBeNull();
    // Full width after the versions.
    expect(
      screen.getByTestId('versions').compareDocumentPosition(section) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(
      within(section).getByText(
        'Each line must be readable in its scene’s time, so a longer scene allows a longer line.',
      ),
    ).toBeTruthy();
  });

  it('shows the claim and CTA, then one row per scene with its lines labelled side by side', async () => {
    stubApi(() => job());
    mount();
    const section = await screen.findByTestId('edit-wording');
    fireEvent.click(within(section).getByRole('button', { name: /Edit wording/ }));
    expect(within(section).getByLabelText<HTMLInputElement>('Claim').value).toBe(
      'Export any report to CSV',
    );
    expect(within(section).getByLabelText<HTMLInputElement>('Call to action').value).toBe(
      'Try the CSV export',
    );
    const rows = [...section.querySelectorAll<HTMLElement>('[data-scene]')];
    expect(rows.map((row) => row.dataset.scene)).toEqual([
      'intro',
      'chapter-1',
      'showcase-1',
      'claim',
      'cta',
    ]);
    const chapter = rows[1] ?? section;
    // Number, kind and time range, as on the working page; the line has its field label.
    expect(within(chapter).getByText('2')).toBeTruthy();
    expect(within(chapter).getByRole('button', { name: 'Show scene 2 at 0:02' }).textContent).toBe(
      'Chapter0:02–0:03',
    );
    expect(within(chapter).getByText('Caption')).toBeTruthy();
    expect(within(chapter).getByLabelText('Scene 2 · Caption')).toBeTruthy();
    expect(within(rows[3] ?? section).getByText('Uses the claim above')).toBeTruthy();
  });

  it('counts are quiet until near the limit; Apply counts the changed lines and is off with none', async () => {
    const calls = stubApi(
      () => job(),
      () => ({
        status: 202,
        data: {
          ok: true,
          editId: 'edit-1',
          versionId: 'v2',
          rejected: [{ field: 'cta', reason: 'over_limit' }],
        },
      }),
    );
    mount();
    const section = await screen.findByTestId('edit-wording');
    fireEvent.click(within(section).getByRole('button', { name: /Edit wording/ }));
    const apply = () => within(section).getByRole('button', { name: /^Apply/ });
    expect(apply().textContent).toBe('Apply');
    expect(apply()).toHaveProperty('disabled', true);
    // Scene 2 is 1.5 s: 25 characters. Its 10-character line shows no count.
    const chapter = within(section).getByLabelText('Scene 2 · Caption');
    expect(section.querySelector('[data-count="scenes.chapter-1.captions"]')).toBeNull();
    fireEvent.change(chapter, { target: { value: 'Export menu, everywhere' } });
    // 21 of 25: near the limit, so the count shows.
    expect(section.querySelector('[data-count="scenes.chapter-1.captions"]')?.textContent).toBe(
      '21 / 25',
    );
    expect(apply().textContent).toBe('Apply 1 change');
    expect(apply()).toHaveProperty('disabled', false);
    const intro = within(section).getByLabelText('Scene 1 · Caption');
    fireEvent.change(intro, { target: { value: 'Exports got easy' } });
    expect(apply().textContent).toBe('Apply 2 changes');
    // A line over its limit is shown red and not counted.
    fireEvent.change(intro, {
      target: { value: 'Exports just got a whole lot easier for everyone' },
    });
    expect(within(section).getByText(/Too long to read in 2 s/)).toBeTruthy();
    expect(apply().textContent).toBe('Apply 1 change');
    fireEvent.change(intro, { target: { value: 'Exports just got easy' } });
    fireEvent.change(within(section).getByLabelText('Claim'), { target: { value: '' } });
    expect(within(section).getByText('This line cannot be empty: edit it instead.')).toBeTruthy();
    expect(apply().textContent).toBe('Apply 1 change');
    fireEvent.click(apply());
    await waitFor(() => {
      expect(posts(calls)).toEqual([
        { text: { scenes: { 'chapter-1': { captions: { en: 'Export menu, everywhere' } } } } },
      ]);
    });
    expect(
      await within(section).findByText('Applied. The carousel re-renders first, then the videos.'),
    ).toBeTruthy();
  });

  it("clicking a scene pauses the video on the frame where the scene's lines are fully shown, from any tab (C5)", async () => {
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    stubApi(() => job({ versions: [version(1, { sceneTimes: SCENE_TIMES })] }));
    mount();
    const section = await screen.findByTestId('edit-wording');
    fireEvent.click(within(section).getByRole('button', { name: /Edit wording/ }));
    const video = screen.getByLabelText<HTMLVideoElement>('16:9 video');
    // The ranges are the rendered video's (the varied plan made the intro longer than the text's 2 s).
    const rows = [...section.querySelectorAll<HTMLElement>('[data-scene]')];
    expect(rows.map((row) => within(row).getAllByText(/–|Not in/)[0]?.textContent)).toEqual([
      '0:00–0:02',
      '0:02–0:04',
      '0:04–0:08',
      '0:08–0:11',
      '0:11–0:13',
    ]);
    // Scene 3 starts at frame 120; its lines are fully on screen at frame 164: the player pauses on that frame.
    fireEvent.click(within(section).getByRole('button', { name: 'Show scene 3 at 0:05' }));
    expect(pause).toHaveBeenCalledTimes(1);
    expect(video.currentTime).toBeCloseTo(164.5 / 30, 6);
    expect(Math.floor(video.currentTime * 30)).toBe(164);
    // The same row again seeks again (the user scrubbed away meanwhile).
    video.currentTime = 1;
    fireEvent.click(within(section).getByRole('button', { name: 'Show scene 3 at 0:05' }));
    expect(Math.floor(video.currentTime * 30)).toBe(164);
    expect(pause).toHaveBeenCalledTimes(2);

    // From the carousel tab it opens the first video tab, pauses and seeks there.
    fireEvent.click(screen.getByRole('tab', { name: 'Carousel PDF' }));
    expect(screen.queryByLabelText('16:9 video')).toBeNull();
    fireEvent.click(within(section).getByRole('button', { name: 'Show scene 4 at 0:09' }));
    const reopened = await screen.findByLabelText<HTMLVideoElement>('16:9 video');
    await waitFor(() => {
      expect(Math.floor(reopened.currentTime * 30)).toBe(284);
    });
    expect(screen.getByRole('tab', { name: '16:9 video' }).getAttribute('aria-selected')).toBe(
      'true',
    );
    pause.mockRestore();
  });

  it("the portrait tab shows the portrait video's own times; a scene it dropped says so and seeks nowhere (C5)", async () => {
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    stubApi(() => job({ versions: [version(1, { sceneTimes: SCENE_TIMES })] }));
    mount();
    const section = await screen.findByTestId('edit-wording');
    fireEvent.click(within(section).getByRole('button', { name: /Edit wording/ }));
    fireEvent.click(screen.getByRole('tab', { name: '9:16 video' }));
    const video = await screen.findByLabelText<HTMLVideoElement>('9:16 video');
    const chapter = section.querySelector<HTMLElement>('[data-scene="chapter-1"]') ?? section;
    expect(within(chapter).getByText('Not in this video')).toBeTruthy();
    expect(within(chapter).queryByRole('button', { name: /Show scene/ })).toBeNull();
    // The showcase starts right after the intro here (frame 60), so it is fully shown at frame 104.
    fireEvent.click(within(section).getByRole('button', { name: 'Show scene 3 at 0:03' }));
    expect(Math.floor(video.currentTime * 30)).toBe(104);
    expect(pause).toHaveBeenCalledTimes(1);
    pause.mockRestore();
  });

  it("a version made before scene times were recorded keeps the text's own ranges and seeks to the scene start", async () => {
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    stubApi(() => job());
    mount();
    const section = await screen.findByTestId('edit-wording');
    fireEvent.click(within(section).getByRole('button', { name: /Edit wording/ }));
    const video = screen.getByLabelText<HTMLVideoElement>('16:9 video');
    fireEvent.click(within(section).getByRole('button', { name: 'Show scene 3 at 0:03' }));
    expect(video.currentTime).toBe(3.5);
    expect(pause).toHaveBeenCalledTimes(1);
    pause.mockRestore();
  });

  it('the Posts tab offers only safe hooks, switches one with a change, and says why a platform has no post', async () => {
    const calls = stubApi(() => job());
    mount();
    fireEvent.click(await screen.findByRole('tab', { name: 'Posts & changelog' }));
    const panel = await screen.findByTestId('posts');
    expect(await within(panel).findByText('Text of copy-x-en.txt')).toBeTruthy();
    // Hook 1 has an unbacked number: never offered. Hook 2 is in use (the first safe one).
    expect(panel.querySelector('[data-hook="x-0"]')).toBeNull();
    const second = panel.querySelector<HTMLElement>('[data-hook="x-1"]');
    expect(second?.textContent).toContain('In use');
    const third = panel.querySelector<HTMLElement>('[data-hook="x-2"]');
    fireEvent.click(within(third ?? panel).getByRole('button', { name: 'Use this opening' }));
    await waitFor(() => {
      expect(posts(calls)).toEqual([{ hooks: { x: 2 } }]);
    });
    expect(panel.querySelector('[data-skipped="linkedin"]')?.textContent).toBe(
      'No LinkedIn post: each of its opening lines had a number, comparison or name your notes do not back.',
    );
  });
});
