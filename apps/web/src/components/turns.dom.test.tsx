// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { JobSnapshot } from '../lib/jobs';
import type { ResearchSnapshot } from '../lib/research';
import type { AssistantTurn } from '../lib/thread';
import { DEFAULT_CHIPS } from '../lib/thread';
import { BrandBar } from './BrandBar';
import { AnglesTurn, AskTurn, EditTurn, PendingLine, UserBubble, VideoCards } from './Turns';
import { LanguageProvider } from './ui';

// Thread turns in jsdom with the English strings (UX3.1): a question is a card with the action that answers it, the
// brand bar marks the website field it needs, a music edit names its track or says it is already the calmest,
// notes-only angle cards say so, and an angles bubble is summed up as "Find angles".

afterEach(() => {
  cleanup();
});

const ask = (question: AssistantTurn['question']): AssistantTurn => ({
  id: 'a-1',
  role: 'assistant',
  kind: 'ask',
  status: '',
  question,
  retryOf: 'u-1',
});

const job = (overrides: Partial<JobSnapshot>): JobSnapshot => ({
  id: 'kit-1',
  state: 'done',
  log: [],
  inputs: { uploads: [] },
  files: [],
  flags: [],
  spentUsd: 0,
  edits: [],
  skipped: [],
  masks: {},
  versions: [],
  startedAt: '2026-10-19T00:00:00.000Z',
  ...overrides,
});

describe('ask card', () => {
  it('asks for the website with a field and a button, and hands the website back', () => {
    const onUseWebsite = vi.fn();
    render(
      <LanguageProvider>
        <AskTurn
          turn={ask('no_site')}
          onUseWebsite={onUseWebsite}
          onFindAngles={() => undefined}
          onDescribe={() => undefined}
        />
      </LanguageProvider>,
    );
    const card = screen.getByRole('group', { name: 'question' });
    expect(card.textContent).toContain('Add your website');
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Use this website' });
    expect(button.disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: 'Your website' }), {
      target: { value: 'vela.an-tho.com' },
    });
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(onUseWebsite).toHaveBeenCalledWith(
      'vela.an-tho.com',
      expect.objectContaining({ id: 'a-1' }),
    );
  });

  it('offers Find angles for a thin request and Describe when there is no kit', () => {
    const onFindAngles = vi.fn();
    const onDescribe = vi.fn();
    const { rerender } = render(
      <LanguageProvider>
        <AskTurn
          turn={ask('what')}
          onUseWebsite={() => undefined}
          onFindAngles={onFindAngles}
          onDescribe={onDescribe}
        />
      </LanguageProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Find angles' }));
    expect(onFindAngles).toHaveBeenCalledTimes(1);
    rerender(
      <LanguageProvider>
        <AskTurn
          turn={ask('no_kit')}
          onUseWebsite={() => undefined}
          onFindAngles={onFindAngles}
          onDescribe={onDescribe}
        />
      </LanguageProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Describe what you shipped' }));
    expect(onDescribe).toHaveBeenCalledTimes(1);
  });

  it('marks the brand bar website field while the question is open', () => {
    render(
      <LanguageProvider>
        <BrandBar website="" referenceUrl="vela.an-tho.com" highlight onChange={() => undefined} />
      </LanguageProvider>,
    );
    const field = document.querySelector('input[name="website"]');
    expect(field?.getAttribute('data-highlight')).toBe('true');
  });

  it('shows a pending line while a send waits for the server', () => {
    render(
      <LanguageProvider>
        <PendingLine />
      </LanguageProvider>,
    );
    expect(screen.getByRole('status').textContent).toContain('Working on it');
  });
});

describe('edit turn music line', () => {
  const editTurn: AssistantTurn = {
    id: 'a-2@2026-10-19T00:00:00.000Z',
    role: 'assistant',
    kind: 'edit',
    status: '',
    kitId: 'kit-1',
    edit: { music: 'calm' },
    editId: 'edit-1',
  };

  it('names the new track once the edit is done', () => {
    const snapshot = job({
      edits: [
        {
          id: 'edit-1',
          edit: { music: 'calm' },
          phases: ['videos'],
          state: 'done',
          reusedSteps: ['ingest.upload', 'analyze', 'brief', 'storyboard'],
          seconds: 12,
          files: [],
          music: {
            mood: 'calm',
            trackId: 'holizna-advertisements',
            trackTitle: 'Advertisements',
            energy: 'calm',
          },
        },
      ],
    });
    render(
      <LanguageProvider>
        <EditTurn turn={editTurn} job={snapshot} now={Date.now()} onFollowUp={() => undefined} />
      </LanguageProvider>,
    );
    expect(
      screen.getByText(/^Music: Advertisements · calm\. Done in 12 s; reused ingest\.upload/),
    ).toBeTruthy();
  });

  it('says it is already the calmest track and offers No music', () => {
    const onFollowUp = vi.fn();
    const music = {
      mood: 'calm' as const,
      trackId: 'holizna-advertisements',
      trackTitle: 'Advertisements',
      energy: 'calm' as const,
      unchanged: 'calmest' as const,
    };
    const snapshot = job({
      edits: [
        {
          id: 'edit-1',
          edit: { music: 'calm' },
          phases: [],
          state: 'done',
          reusedSteps: [],
          files: [],
          music,
        },
      ],
    });
    render(
      <LanguageProvider>
        <EditTurn
          turn={{ ...editTurn, music }}
          job={snapshot}
          now={Date.now()}
          onFollowUp={onFollowUp}
        />
      </LanguageProvider>,
    );
    expect(screen.getByText('Already the calmest track (Advertisements).')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'No music' }));
    expect(onFollowUp).toHaveBeenCalledWith('no-music');
  });
});

describe('angles from notes only', () => {
  it('labels every card and quotes the notes', () => {
    const research: ResearchSnapshot = {
      id: 'r-1',
      state: 'done',
      log: [],
      inputs: { competitorUrls: [], locale: 'en' },
      startedAt: '2026-10-19T00:00:00.000Z',
      angles: {
        basis: 'notes',
        audience: { kind: 'role', note: 'Clinicians', evidence: [] },
        competitorPhrases: [],
        angles: [1, 2, 3].map((n) => ({
          claim: `Claim ${String(n)}`,
          hook: `Hook ${String(n)}`,
          tone: 'calm',
          suggestedRatios: ['16:9' as const],
          evidence: [`Recording ${String(n)}.0 s: the answer cites PubMed`],
        })),
        blocked: [],
        flags: [],
      },
    };
    render(
      <LanguageProvider>
        <AnglesTurn
          turn={{ id: 'a-3', role: 'assistant', kind: 'angles', status: '', researchId: 'r-1' }}
          research={research}
          onPick={() => undefined}
        />
      </LanguageProvider>,
    );
    expect(
      screen.getAllByText('Based on your notes only — add your website for competitor research'),
    ).toHaveLength(3);
    expect(screen.getByText(/^Three angles from your notes and recording/)).toBeTruthy();
    expect(screen.getAllByText(/^From your notes: /)).toHaveLength(3);
  });

  it('sums up an angles bubble as "Find angles"', () => {
    render(
      <LanguageProvider>
        <UserBubble
          turn={{
            id: 'u-1',
            role: 'user',
            text: 'Our notes',
            attachments: [],
            chips: DEFAULT_CHIPS,
            action: 'angles',
          }}
          moods={{ upbeat: 'Upbeat', calm: 'Calm', none: 'None' }}
        />
      </LanguageProvider>,
    );
    expect(screen.getByText('Find angles')).toBeTruthy();
    expect(screen.queryByText(/Carousel · Upbeat/)).toBeNull();
  });
});

describe('transition chips (Q2)', () => {
  it('offers the two other levels under each video card', () => {
    const onFollowUp = vi.fn();
    const files = ['video-16x9-en-abc.mp4', 'cover-16x9-en-abc.png'];
    const { rerender } = render(
      <LanguageProvider>
        <VideoCards job={job({})} files={files} music={undefined} onFollowUp={onFollowUp} />
      </LanguageProvider>,
    );
    expect(screen.queryByRole('button', { name: 'Default transitions' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Fewer transitions' }));
    expect(onFollowUp).toHaveBeenCalledWith('transitions-fewer');
    fireEvent.click(screen.getByRole('button', { name: 'More varied transitions' }));
    expect(onFollowUp).toHaveBeenLastCalledWith('transitions-varied');
    rerender(
      <LanguageProvider>
        <VideoCards
          job={job({ transitions: 'varied' })}
          files={files}
          music={undefined}
          onFollowUp={onFollowUp}
        />
      </LanguageProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Default transitions' }));
    expect(onFollowUp).toHaveBeenLastCalledWith('transitions-default');
    expect(screen.getByRole('button', { name: 'Fewer transitions' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'More varied transitions' })).toBeNull();
  });
});
