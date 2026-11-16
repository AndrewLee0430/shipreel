// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { LaunchAngles } from '@shipreel/schema';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ResearchSnapshot } from '../../lib/research';
import type { UploadChip } from '../../lib/uploads';
import { LanguageProvider } from '../ui';
import { AnglesScreen } from './AnglesScreen';
import type { HomeDraft } from './state';
import { EMPTY_BRAND, EMPTY_DRAFT, useUx4, Ux4Provider } from './state';

// The UX4 angles page (PRD §6 角度頁, F-4) in jsdom with a stubbed fetch: the notes-only layout (no competitor box,
// every card labelled), the website layout, "Use this angle" prefilling claim, hook and tone with the home formats,
// and "None fit" going back with the input kept.

const angle = (n: number, ratios: ('16:9' | '9:16' | '4:5')[]) => ({
  claim: `Claim ${String(n)}`,
  hook: `Hook ${String(n)}`,
  tone: `tone ${String(n)}`,
  suggestedRatios: ratios,
  evidence: [`Evidence ${String(n)}`],
});

const notesAngles: LaunchAngles = {
  basis: 'notes',
  audience: {
    kind: 'existing_users',
    note: 'Analysts who share saved reports',
    evidence: ['Reports now have an Export menu.'],
  },
  competitorPhrases: [],
  angles: [angle(1, ['16:9', '4:5']), angle(2, ['9:16']), angle(3, ['4:5'])],
  blocked: [],
  flags: [],
};

const siteAngles: LaunchAngles = {
  ...notesAngles,
  basis: 'website',
  productUrl: 'https://plausible.io',
  competitorPhrases: [
    { url: 'https://rival.example', phrases: ['All the insights you need', 'Simple analytics'] },
  ],
};

const research = (angles: LaunchAngles): ResearchSnapshot => ({
  id: 'research-1',
  state: 'done',
  log: [],
  inputs: { competitorUrls: [], locale: 'en' },
  angles,
  cost: {
    kitId: 'research-1',
    createdAt: '2026-11-02T00:00:00Z',
    mockLlm: true,
    wallSeconds: 31.2,
    steps: {},
    llm: { calls: 1, inputTokens: 0, outputTokens: 0, usd: 0, byStep: {}, models: [] },
    usd: { llm: 0, total: 0 },
  } as unknown as ResearchSnapshot['cost'],
  startedAt: '2026-11-02T00:00:00Z',
});

interface Call {
  readonly url: string;
  readonly body: unknown;
}

function stubFetch(snapshot: ResearchSnapshot | undefined, kitId = 'kit-1'): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      calls.push({
        url,
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
      });
      if (url.startsWith('/api/research/')) {
        return Promise.resolve({
          ok: snapshot !== undefined,
          status: snapshot === undefined ? 404 : 200,
          json: () => Promise.resolve(snapshot ?? { error: 'No such research run.' }),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 202,
        json: () => Promise.resolve({ id: kitId }),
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
  bytes: 1,
  durationMs: 14_000,
  width: 1920,
  height: 1080,
};

const homeDraft: HomeDraft = {
  ...EMPTY_DRAFT,
  text: 'Export any report to CSV.',
  uploads: [recording],
  formats: ['9:16', 'posts'],
  findAngles: true,
};

/** Shows the draft text the provider holds, to see it survive "None fit". */
function DraftProbe() {
  const { draft } = useUx4();
  return <output data-testid="draft">{draft.text}</output>;
}

function mount(draft: HomeDraft = homeDraft) {
  const navigate = vi.fn<(href: string) => void>();
  render(
    <LanguageProvider>
      <Ux4Provider
        navigate={navigate}
        initialBrand={EMPTY_BRAND}
        initialDraft={draft}
        persist={false}
      >
        <AnglesScreen id="research-1" />
        <DraftProbe />
      </Ux4Provider>
    </LanguageProvider>,
  );
  return { navigate };
}

describe('UX4 angles page', () => {
  it('lays out angles from the notes only: no competitor box, each card labelled', async () => {
    stubFetch(research(notesAngles));
    mount();
    await screen.findByText('3 angles for your update');
    expect(screen.getByText('From your notes · 31 s')).toBeTruthy();
    expect(screen.queryByTestId('competitors')).toBeNull();
    expect(screen.queryByText(/Competitors already say this/)).toBeNull();
    const cards = screen.getAllByTestId('angle-card');
    expect(cards).toHaveLength(3);
    for (const card of cards) {
      expect(
        within(card).getByText(
          'Based on your notes only. Add your website so the angles can use it too.',
        ),
      ).toBeTruthy();
    }
    expect(
      within(screen.getByTestId('audience')).getByText('Analysts who share saved reports'),
    ).toBeTruthy();
    expect(screen.getByText('“Reports now have an Export menu.” · your notes')).toBeTruthy();
    // Hook, tone and the suggested format as a hint, and the evidence.
    const first = cards[0] ?? document.body;
    expect(within(first).getByText('Hook 1')).toBeTruthy();
    expect(within(first).getByText('Tone: tone 1 · Best as 16:9 + 4:5')).toBeTruthy();
    expect(within(first).getByText('Evidence: Evidence 1')).toBeTruthy();
  });

  it('shows the competitor phrases to avoid for angles from the website', async () => {
    stubFetch(research(siteAngles));
    mount();
    await screen.findByText('3 angles for your update');
    expect(
      screen.getByText('From plausible.io, 1 competitor pages and your notes · 31 s'),
    ).toBeTruthy();
    const box = screen.getByTestId('competitors');
    expect(within(box).getByText('All the insights you need')).toBeTruthy();
    expect(within(box).getByText('Simple analytics')).toBeTruthy();
    expect(screen.queryByText(/Based on your notes only/)).toBeNull();
  });

  it('angles from the website with no competitors: no competitor box, the source line says site and notes (S7-W4 U2)', async () => {
    stubFetch(research({ ...siteAngles, competitorPhrases: [] }));
    mount();
    await screen.findByText('3 angles for your update');
    expect(screen.getByText('From plausible.io and your notes · 31 s')).toBeTruthy();
    expect(screen.queryByTestId('competitors')).toBeNull();
    expect(screen.queryByText(/competitor/i)).toBeNull();
    expect(screen.getAllByTestId('angle-card')).toHaveLength(3);
  });

  it('Use this angle starts the kit with the angle’s claim, hook and tone and the home formats', async () => {
    const calls = stubFetch(research(notesAngles), 'kit-7');
    const { navigate } = mount();
    await screen.findByText('3 angles for your update');
    const second = screen.getAllByTestId('angle-card')[1] ?? document.body;
    await act(async () => {
      fireEvent.click(within(second).getByRole('button', { name: 'Use this angle' }));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(navigate).toHaveBeenCalledWith('/kits/kit-7');
    });
    const post = calls.find((call) => call.url === '/api/kits');
    expect(post?.body).toEqual({
      text: 'Export any report to CSV.',
      website: '',
      uploadIds: ['recording-1'],
      // The formats chosen on home, not the card's suggested 9:16-only hint.
      formats: ['9:16', 'posts'],
      // The second card of report research-1 (T30: the brief's typed angle input names its source).
      angle: { source: 'research-1#2', claim: 'Claim 2', hook: 'Hook 2', tone: 'tone 2' },
    });
  });

  it('None fit goes back to home with the input kept', async () => {
    stubFetch(research(notesAngles));
    const { navigate } = mount();
    await screen.findByText('3 angles for your update');
    fireEvent.click(screen.getByRole('button', { name: 'None fit — edit my notes' }));
    expect(navigate).toHaveBeenCalledWith('/create');
    expect(screen.getByTestId('draft').textContent).toBe('Export any report to CSV.');
  });

  it('says so when the research run is gone', async () => {
    stubFetch(undefined);
    mount();
    expect((await screen.findByRole('alert')).textContent).toMatch(/This research run is gone/);
  });
});
