import type { LaunchAngles, OutputSelection } from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import type { JobSnapshot } from './jobs';
import {
  chipSummary,
  composerReason,
  DEFAULT_CHIPS,
  followUpEdit,
  followUpsFor,
  EMPTY_MEMORY,
  musicEdgeFollowUp,
  textForAngle,
  threadProgressKey,
  transitionFollowUps,
} from './thread';
import type { UploadChip } from './uploads';

// The thread model (UX3 Steps 2, 4 and 5): the composer's enabled rule, the chips a kit offers next, the edit each
// follow-up sends, and the text an angle card turns into a create turn.

const recording: UploadChip = {
  id: 'recording-1',
  kind: 'recording',
  name: 'demo.mp4',
  bytes: 1000,
  durationMs: 12_000,
};
const logo: UploadChip = { id: 'logo-1', kind: 'logo', name: 'logo.png', bytes: 100 };

function job(overrides: Partial<JobSnapshot>): JobSnapshot {
  return {
    id: 'k',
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
    startedAt: '2026-10-18T00:00:00.000Z',
    ...overrides,
  };
}

describe('composerReason', () => {
  it('needs text, a recording or screenshot, or a website; a logo alone is not enough', () => {
    expect(composerReason('', [], '')).toBe('empty');
    expect(composerReason('   \n', [logo], '')).toBe('empty');
    expect(composerReason('We shipped dark mode.', [], '')).toBe('ready');
    expect(composerReason('', [recording], '')).toBe('ready');
    expect(composerReason('', [], 'vela.an-tho.com')).toBe('ready');
  });
});

describe('follow-up chips', () => {
  it('maps each chip to the edit it sends', () => {
    expect(followUpEdit('ratio-9:16')).toEqual({ videoRatios: ['9:16'] });
    expect(followUpEdit('ratio-4:5')).toEqual({ videoRatios: ['4:5'] });
    expect(followUpEdit('carousel')).toEqual({ carousel: true });
    expect(followUpEdit('calmer')).toEqual({ music: 'calm' });
    expect(followUpEdit('no-music')).toEqual({ music: 'none' });
    expect(followUpEdit('transitions-fewer')).toEqual({ transitions: 'fewer' });
    expect(followUpEdit('transitions-default')).toEqual({ transitions: 'default' });
    expect(followUpEdit('transitions-varied')).toEqual({ transitions: 'varied' });
    expect(followUpEdit('post-x')).toEqual({ copyPlatforms: ['x'] });
  });

  it('offers the two other transition levels under a video; a new thread is at the default (Q2)', () => {
    expect(transitionFollowUps(undefined)).toEqual(['transitions-fewer', 'transitions-varied']);
    expect(transitionFollowUps('default')).toEqual(['transitions-fewer', 'transitions-varied']);
    expect(transitionFollowUps('fewer')).toEqual(['transitions-default', 'transitions-varied']);
    expect(transitionFollowUps('varied')).toEqual(['transitions-fewer', 'transitions-default']);
    expect(EMPTY_MEMORY.transitions).toBe('default');
  });

  it('offers "No music" after the calmest track, "Calmer music" after the liveliest (UX3.1)', () => {
    expect(musicEdgeFollowUp({ mood: 'calm', trackId: 'a', unchanged: 'calmest' })).toBe(
      'no-music',
    );
    expect(musicEdgeFollowUp({ mood: 'upbeat', trackId: 'b', unchanged: 'liveliest' })).toBe(
      'calmer',
    );
    expect(musicEdgeFollowUp({ mood: 'calm', trackId: 'a' })).toBeUndefined();
    expect(musicEdgeFollowUp(undefined)).toBeUndefined();
  });

  it('offers what the kit does not have yet', () => {
    const base: OutputSelection = {
      videoRatios: ['16:9'],
      carousel: true,
      imageCardRatios: [],
      gif: false,
      copyPlatforms: ['x', 'linkedin'],
      changelog: false,
      newsletter: false,
      locales: ['en'],
    };
    expect(
      followUpsFor(job({ selection: { ...base }, music: { mood: 'upbeat', trackId: 'up' } })),
    ).toEqual(['ratio-9:16', 'calmer', 'post-x']);
    // "Calmer music" stays while there is music: the edit answers when it is already the calmest track.
    expect(
      followUpsFor(
        job({
          selection: { ...base, videoRatios: ['16:9', '9:16'], carousel: false },
          music: { mood: 'calm', trackId: 'calm' },
        }),
      ),
    ).toEqual(['ratio-4:5', 'carousel', 'calmer', 'post-x']);
    expect(followUpsFor(job({ selection: { ...base }, music: { mood: 'none' } }))).toEqual([
      'ratio-9:16',
      'post-x',
    ]);
    // A text-only kit has no video to re-mix.
    expect(
      followUpsFor(job({ selection: { ...base, videoRatios: [] }, music: { mood: 'none' } })),
    ).toEqual(['ratio-9:16', 'post-x']);
  });
});

describe('angle → create turn', () => {
  const angles: LaunchAngles = {
    basis: 'website',
    productUrl: 'https://vela.an-tho.com',
    audience: { kind: 'existing_users', note: 'Teams on the product', evidence: [] },
    competitorPhrases: [],
    angles: [
      {
        claim: 'Answers with sources in seconds',
        hook: 'Stop reading abstracts.',
        tone: 'calm and technical',
        suggestedRatios: ['16:9', '4:5'],
        evidence: ['answers with sources'],
      },
    ],
    blocked: [],
    flags: [],
  };

  it('keeps the notes and adds the claim, hook and tone as the brief hint', () => {
    expect(textForAngle('Vela now cites sources.', angles, 0)).toBe(
      'Vela now cites sources.\nAnswers with sources in seconds\nStop reading abstracts.\nTone: calm and technical.',
    );
    expect(textForAngle('', angles, 0)).toBe(
      'Answers with sources in seconds\nStop reading abstracts.\nTone: calm and technical.',
    );
    expect(textForAngle('notes', angles, 3)).toBe('notes');
  });
});

describe('chip summary', () => {
  it('names the formats and the music under the bubble', () => {
    const labels = {
      carousel: 'Carousel',
      music: { upbeat: 'Upbeat', calm: 'Calm', none: 'None' },
    };
    expect(chipSummary(DEFAULT_CHIPS, labels)).toBe('16:9 + Carousel · Upbeat');
    expect(chipSummary({ videoRatios: [], carousel: false, music: 'none' }, labels)).toBe(
      '— · None',
    );
  });

  it('says "Find angles" under an angles turn, not formats and music (UX3.1)', () => {
    const labels = {
      carousel: 'Carousel',
      music: { upbeat: 'Upbeat', calm: 'Calm', none: 'None' },
      angles: 'Find angles',
    };
    expect(chipSummary(DEFAULT_CHIPS, labels, 'angles')).toBe('Find angles');
    expect(chipSummary(DEFAULT_CHIPS, labels, 'create')).toBe('16:9 + Carousel · Upbeat');
  });
});

describe('auto-scroll key', () => {
  it('changes when a turn is added, a send is pending, or a job or edit finishes', () => {
    const turns = [
      { id: 'u1', role: 'user' as const, text: 'x', attachments: [], chips: DEFAULT_CHIPS },
    ];
    const running = job({ state: 'running' });
    const base = threadProgressKey(turns, false, { k: running }, {});
    expect(threadProgressKey(turns, true, { k: running }, {})).not.toBe(base);
    expect(threadProgressKey([...turns, ...turns], false, { k: running }, {})).not.toBe(base);
    const done = job({});
    expect(threadProgressKey(turns, false, { k: done }, {})).not.toBe(base);
    const editing = job({
      edits: [
        {
          id: 'edit-1',
          edit: { music: 'calm' },
          phases: ['videos'],
          state: 'running',
          reusedSteps: [],
          files: [],
        },
      ],
    });
    const edited = job({
      edits: [
        {
          id: 'edit-1',
          edit: { music: 'calm' },
          phases: ['videos'],
          state: 'done',
          reusedSteps: [],
          files: [],
        },
      ],
    });
    expect(threadProgressKey(turns, false, { k: editing }, {})).not.toBe(
      threadProgressKey(turns, false, { k: edited }, {}),
    );
  });
});
