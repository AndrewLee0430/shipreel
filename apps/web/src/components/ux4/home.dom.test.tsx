// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { UploadChip } from '../../lib/uploads';
import { LanguageProvider } from '../ui';
import { BrandBar } from './BrandBar';
import { HomeScreen } from './HomeScreen';
import type { BrandDraft, HomeDraft } from './state';
import { EMPTY_BRAND, EMPTY_DRAFT, Ux4Provider } from './state';
import { TooltipProvider } from './ui/tooltip';

// The UX4 home (PRD §6 首頁) in jsdom with the English strings and a stubbed fetch: the L0 chip lock, the website
// unlocking it, the "Find angles first" toggle, and what Create kit / Find 3 angles first send.

interface Call {
  readonly url: string;
  readonly body: unknown;
}

function stubFetch(answers: Record<string, unknown>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      calls.push({
        url,
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : init?.body,
      });
      const data = answers[url] ?? { error: 'unexpected' };
      return Promise.resolve({
        ok: url in answers,
        status: url in answers ? 202 : 500,
        statusText: '',
        json: () => Promise.resolve(data),
      });
    }),
  );
  return calls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const recording: UploadChip = {
  id: 'recording-1',
  kind: 'recording',
  name: 'demo.mp4',
  bytes: 2048,
  durationMs: 54_700,
  width: 1898,
  height: 1248,
};

function mount(brand: BrandDraft = EMPTY_BRAND, draft: HomeDraft = EMPTY_DRAFT) {
  const navigate = vi.fn<(href: string) => void>();
  render(
    <LanguageProvider>
      <Ux4Provider navigate={navigate} initialBrand={brand} initialDraft={draft} persist={false}>
        <TooltipProvider>
          <BrandBar />
          <HomeScreen />
        </TooltipProvider>
      </Ux4Provider>
    </LanguageProvider>,
  );
  return { navigate };
}

const chip = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const primary = () =>
  screen.getByRole<HTMLButtonElement>('button', { name: /Create kit|Find 3 angles first/ });

describe('UX4 home', () => {
  it('locks the video and carousel chips for text only (L0) and says how to unlock them', () => {
    mount();
    for (const label of ['16:9 video', '9:16 video', '4:5 video', 'Carousel PDF']) {
      const locked = chip(`${label} (locked)`);
      expect(locked.getAttribute('aria-disabled')).toBe('true');
      expect(locked.getAttribute('aria-pressed')).toBe('false');
      fireEvent.click(locked);
      expect(chip(`${label} (locked)`).getAttribute('aria-pressed')).toBe('false');
    }
    expect(chip('Posts · X + LinkedIn').getAttribute('aria-pressed')).toBe('true');
    expect(
      screen.getByText(
        'Add a recording, screenshots or your website to unlock video and carousel.',
      ),
    ).toBeTruthy();
  });

  it('unlocks them once a recording is attached, keeping the first default (16:9, carousel, posts)', () => {
    mount(EMPTY_BRAND, { ...EMPTY_DRAFT, uploads: [recording] });
    expect(chip('16:9 video').getAttribute('aria-pressed')).toBe('true');
    expect(chip('9:16 video').getAttribute('aria-pressed')).toBe('false');
    expect(chip('Carousel PDF').getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByText(/to unlock video and carousel/)).toBeNull();
    // A recording under 1920 px wide gets the soft-zoom hint; its card shows length and size.
    expect(
      screen.getByText('Under 1920 px wide: zoomed shots may look a little soft.'),
    ).toBeTruthy();
    expect(screen.getByText('54.7 s · 1898 × 1248')).toBeTruthy();
    fireEvent.click(chip('9:16 video'));
    expect(chip('9:16 video').getAttribute('aria-pressed')).toBe('true');
  });

  it('captures the website on blur (https:// added), which unlocks the chips while it runs', async () => {
    const calls = stubFetch({
      '/api/brand': {
        id: 'brand-1',
        url: 'https://acme.example',
        state: 'running',
        colors: [],
        logo: false,
      },
    });
    mount();
    const website = screen.getByRole<HTMLInputElement>('textbox', { name: 'Your website' });
    fireEvent.change(website, { target: { value: 'acme.example' } });
    fireEvent.blur(website);
    await waitFor(() => {
      expect(screen.getByText('Capturing…')).toBeTruthy();
    });
    expect(calls).toEqual([{ url: '/api/brand', body: { url: 'https://acme.example' } }]);
    expect(chip('16:9 video').getAttribute('aria-disabled')).toBeNull();
  });

  it('says a blocked site could not be captured and locks the chips again', () => {
    mount(
      {
        ...EMPTY_BRAND,
        website: 'walled.example',
        capture: {
          id: 'brand-2',
          url: 'https://walled.example',
          state: 'blocked',
          colors: [],
          logo: false,
          reason: 'challenge',
        },
      },
      EMPTY_DRAFT,
    );
    expect(screen.getByRole('status').textContent).toBe(
      'We could not capture walled.example (it shows a bot check). Upload screenshots or a recording instead, and set your color by hand.',
    );
    expect(chip('16:9 video (locked)')).toBeTruthy();
  });

  it('switches the primary button with the toggle; no competitor fields and no Style like (S7-W4 U1, U2)', () => {
    mount(EMPTY_BRAND, { ...EMPTY_DRAFT, text: 'Shipped CSV export', uploads: [recording] });
    expect(primary().textContent).toBe('Create kit~3 min');
    fireEvent.click(screen.getByRole('switch', { name: 'Find angles first' }));
    expect(primary().textContent).toBe('Find 3 angles first~30 s');
    // With the toggle on, the angles come from the website and the notes only.
    expect(screen.queryByRole('textbox', { name: /Competitor/ })).toBeNull();
    expect(screen.queryByText(/Competitor pages/)).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: 'Find angles first' }));
    expect(primary().textContent).toBe('Create kit~3 min');
    // The brand bar has the website, logo and colors, and no reference style.
    expect(screen.queryByText('Style like')).toBeNull();
    expect(document.querySelector('input[name="referenceUrl"]')).toBeNull();
    expect(
      screen
        .getAllByRole('textbox')
        .map((box) => box.getAttribute('name') ?? box.getAttribute('aria-label')),
    ).not.toContain('referenceUrl');
  });

  it('needs the text before it starts', () => {
    mount(EMPTY_BRAND, { ...EMPTY_DRAFT, uploads: [recording] });
    expect(primary().disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: 'What did you ship?' }), {
      target: { value: 'Shipped CSV export' },
    });
    expect(primary().disabled).toBe(false);
  });

  it('Create kit sends the text, uploads, brand and unlocked formats, then opens the working page', async () => {
    const calls = stubFetch({ '/api/kits': { id: 'kit-1' } });
    const { navigate } = mount(
      { ...EMPTY_BRAND, website: 'acme.example', color: '#112233' },
      { ...EMPTY_DRAFT, text: 'Shipped CSV export', uploads: [recording] },
    );
    await act(async () => {
      fireEvent.click(primary());
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(navigate).toHaveBeenCalledWith('/kits/kit-1');
    });
    expect(calls).toEqual([
      {
        url: '/api/kits',
        body: {
          text: 'Shipped CSV export',
          website: 'https://acme.example',
          uploadIds: ['recording-1'],
          brandColors: ['#112233'],
          formats: ['16:9', 'carousel', 'posts'],
        },
      },
    ]);
  });

  it('Find 3 angles first sends no competitors and opens the angles page', async () => {
    const calls = stubFetch({ '/api/research': { id: 'research-1' } });
    const { navigate } = mount(EMPTY_BRAND, {
      ...EMPTY_DRAFT,
      text: 'Shipped CSV export',
      findAngles: true,
    });
    await act(async () => {
      fireEvent.click(primary());
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(navigate).toHaveBeenCalledWith('/angles/research-1');
    });
    expect(calls[0]).toMatchObject({
      url: '/api/research',
      body: { text: 'Shipped CSV export', formats: ['posts'] },
    });
    expect(calls[0]?.body).not.toHaveProperty('competitorUrls');
    expect(calls[0]?.body).not.toHaveProperty('referenceUrl');
  });
});

describe('signed, resumable uploads on home (S7-W3)', () => {
  it('an upload that stops says where, and Resume sends only what storage lacks', async () => {
    const calls: { url: string; method: string }[] = [];
    let failed = false;
    const json = (status: number, body: unknown) =>
      Promise.resolve({
        ok: status < 300,
        status,
        statusText: '',
        json: () => Promise.resolve(body),
      });
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        calls.push({ url, method });
        if (url === '/api/uploads/signed') {
          return json(201, {
            id: 'recording-1',
            bytes: 8,
            partSize: 4,
            done: [],
            parts: [
              { partNumber: 1, url: 'http://storage/part-1' },
              { partNumber: 2, url: 'http://storage/part-2' },
            ],
          });
        }
        if (url === 'http://storage/part-2' && !failed) {
          failed = true;
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        if (url.startsWith('http://storage/')) {
          return json(200, {});
        }
        if (url === '/api/uploads/signed/recording-1') {
          return json(200, {
            id: 'recording-1',
            bytes: 8,
            partSize: 4,
            done: [1],
            parts: [{ partNumber: 2, url: 'http://storage/part-2' }],
          });
        }
        if (url === '/api/uploads/signed/recording-1/complete') {
          return json(200, { chip: { ...recording, name: 'demo.mp4', bytes: 8 } });
        }
        return json(500, { error: 'unexpected' });
      }),
    );
    window.localStorage.clear();
    mount();
    const file = new File(['12345678'], 'demo.mp4', { type: 'video/mp4', lastModified: 5 });
    fireEvent.drop(screen.getByTestId('drop-zone'), { dataTransfer: { files: [file] } });
    const paused = await screen.findByTestId('upload-paused');
    expect(paused.textContent).toContain(
      'The upload of demo.mp4 stopped at 50%. Resume picks up where it stopped.',
    );
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      'POST /api/uploads/signed',
      'PUT http://storage/part-1',
      'PUT http://storage/part-2',
    ]);
    calls.length = 0;
    fireEvent.click(screen.getByRole('button', { name: 'Resume upload' }));
    await waitFor(() => {
      expect(screen.getByText('demo.mp4')).toBeTruthy();
    });
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      'GET /api/uploads/signed/recording-1',
      'PUT http://storage/part-2',
      'POST /api/uploads/signed/recording-1/complete',
    ]);
    expect(screen.queryByTestId('upload-paused')).toBeNull();
  });
});
