// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Brief, OutputSelection } from '@shipreel/schema';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { JobSnapshot, KitFrames } from '../../lib/jobs';
import { LanguageProvider } from '../ui';
import { ResultsScreen } from './ResultsScreen';
import { EMPTY_BRAND, EMPTY_DRAFT, Ux4Provider } from './state';

// Review masks on the results page (PRD F-5, S7-W2 R1) in jsdom: the dialog loads the kit's frames and boxes, shows the
// reminder that masks are a help, not a guarantee, draws a box by dragging on the frame (one set per recording, so it
// shows on every frame), removes one with its ×, and Apply sends only the changed asset as one mask edit.

const brief: Brief = {
  audience: 'existing_users',
  claim: 'Export any report to CSV',
  cta: { label: 'Try the CSV export' },
  hooks: {},
  userProvidedFacts: [],
  flags: [],
};

const selection: OutputSelection = {
  videoRatios: ['16:9'],
  carousel: true,
  imageCardRatios: [],
  gif: false,
  copyPlatforms: [],
  changelog: false,
  newsletter: false,
  locales: ['en'],
};

const job: JobSnapshot = {
  id: 'kit-1',
  state: 'done',
  log: [],
  brief,
  storyboard: { scenes: [] } as unknown as JobSnapshot['storyboard'],
  selection,
  transitions: 'default',
  music: { mood: 'none' },
  inputs: { uploads: ['demo.webm', 'settings.png'] },
  files: [],
  flags: [],
  spentUsd: 0,
  edits: [],
  skipped: [],
  masks: { rec: [[0.5, 0.5, 0.2, 0.1]] },
  versions: [
    {
      id: 'v1',
      number: 1,
      change: { kind: 'created' },
      state: 'done',
      createdAt: '2026-11-09T10:00:00.000Z',
      files: ['video-16x9-en-aaa.mp4'],
    },
  ],
  startedAt: '2026-11-09T10:00:00.000Z',
};

const frames: KitFrames = {
  assets: [
    {
      id: 'rec',
      kind: 'recording',
      name: 'demo.webm',
      frames: [
        { index: 0, atMs: 0, width: 768, height: 432 },
        { index: 1, atMs: 2000, width: 768, height: 432 },
        { index: 2, atMs: 4000, width: 768, height: 432 },
      ],
    },
    {
      id: 'shot',
      kind: 'screenshot',
      name: 'settings.png',
      frames: [{ index: 3, atMs: 0, width: 768, height: 480 }],
    },
  ],
  masks: { rec: [[0.5, 0.5, 0.2, 0.1]] },
};

interface Call {
  readonly url: string;
  readonly body: unknown;
}

function stubApi(): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      calls.push({ url, body });
      const data =
        init?.method === 'POST'
          ? { ok: true, editId: 'edit-1', versionId: 'v2' }
          : url.endsWith('/frames')
            ? frames
            : job;
      return Promise.resolve({
        ok: true,
        status: init?.method === 'POST' ? 202 : 200,
        json: () => Promise.resolve(data),
      });
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openDialog(): Promise<HTMLElement> {
  render(
    <LanguageProvider initial="en">
      <Ux4Provider
        navigate={vi.fn()}
        initialBrand={EMPTY_BRAND}
        initialDraft={EMPTY_DRAFT}
        persist={false}
      >
        <ResultsScreen id="kit-1" pollMs={20} />
      </Ux4Provider>
    </LanguageProvider>,
  );
  const polish = await screen.findByTestId('polish');
  expect(within(polish).getByTestId('mask-count').textContent).toBe(
    '1 box on your footage. Add or remove boxes on any frame.',
  );
  fireEvent.click(within(polish).getByRole('button', { name: 'Review masks' }));
  const dialog = await screen.findByRole('dialog', { name: 'Review masks' });
  await within(dialog).findByTestId('mask-canvas');
  return dialog;
}

/** The canvas as a 400 × 225 box at the page's origin, so a client point maps to a fraction of the frame. */
function sized(canvas: HTMLElement): void {
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    width: 400,
    height: 225,
    right: 400,
    bottom: 225,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
}

const posts = (calls: readonly Call[]) =>
  calls.filter((call) => call.url === '/api/kits/kit-1/edits').map((call) => call.body);

describe('Review masks (S7-W2)', () => {
  it('loads the frames with the reminder; a box drawn on one frame shows on every frame; Apply sends it', async () => {
    const calls = stubApi();
    const dialog = await openDialog();
    expect(calls.some((call) => call.url === '/api/kits/kit-1/frames')).toBe(true);
    expect(within(dialog).getByRole('note').textContent).toBe(
      'Masks are a help, not a guarantee: check every frame yourself before you post (emails, names, amounts).',
    );
    expect(within(dialog).getByAltText('Frame at 0:00').getAttribute('src')).toBe(
      '/api/kits/kit-1/frames/0',
    );
    expect(within(dialog).getByTestId('mask-boxes').textContent).toBe('1 boxes on this recording');
    const apply = within(dialog).getByRole('button', { name: 'Apply masks' });
    expect(apply).toHaveProperty('disabled', true);

    const canvas = within(dialog).getByTestId('mask-canvas');
    sized(canvas);
    fireEvent.mouseDown(canvas, { clientX: 40, clientY: 45 });
    fireEvent.mouseMove(canvas, { clientX: 120, clientY: 90 });
    expect(within(dialog).getByTestId('mask-draft')).toBeTruthy();
    fireEvent.mouseUp(canvas, { clientX: 120, clientY: 90 });
    expect(within(dialog).getByTestId('mask-boxes').textContent).toBe('2 boxes on this recording');
    // A click is not a box.
    fireEvent.mouseDown(canvas, { clientX: 200, clientY: 100 });
    fireEvent.mouseUp(canvas, { clientX: 201, clientY: 100 });
    expect(within(dialog).getByTestId('mask-boxes').textContent).toBe('2 boxes on this recording');

    // Another frame of the same recording carries the same boxes.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Frame at 0:04' }));
    expect(within(dialog).getByAltText('Frame at 0:04').getAttribute('src')).toBe(
      '/api/kits/kit-1/frames/2',
    );
    expect(dialog.querySelectorAll('[data-box]')).toHaveLength(2);

    fireEvent.click(apply);
    await waitFor(() => {
      expect(posts(calls)).toEqual([
        {
          masks: {
            rec: [
              [0.5, 0.5, 0.2, 0.1],
              [0.1, 0.2, 0.2, 0.2],
            ],
          },
        },
      ]);
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('removes a box with its ×; a screenshot is its own frame; Cancel sends nothing', async () => {
    const calls = stubApi();
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove box 1' }));
    expect(within(dialog).getByTestId('mask-boxes').textContent).toBe('0 boxes on this recording');
    // The screenshot asset: one frame, its own boxes (none).
    fireEvent.click(within(dialog).getByRole('button', { name: 'settings.png' }));
    expect(within(dialog).getByAltText('Frame at 0:00').getAttribute('src')).toBe(
      '/api/kits/kit-1/frames/3',
    );
    expect(dialog.querySelectorAll('[data-box]')).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply masks' }));
    // Only the recording changed: its boxes were all removed.
    await waitFor(() => {
      expect(posts(calls)).toEqual([{ masks: { rec: [] } }]);
    });
    cleanup();

    const again = stubApi();
    const second = await openDialog();
    fireEvent.click(within(second).getByRole('button', { name: 'Remove box 1' }));
    fireEvent.click(within(second).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(posts(again)).toEqual([]);
  });
});
