import type { Brief, OutputSelection } from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import type { KitVersion } from './jobs';
import {
  formatOptions,
  hookChoices,
  sceneClock,
  shownVersion,
  tabFiles,
  tabsOf,
  versionList,
} from './results';

// The results page as data (S7-W2 R2/R4): tabs from a version's files, versions newest first and collapsed after 5,
// the version shown, the formats the polish bar can add, and the hooks a post can switch to.

const version = (number: number, state: KitVersion['state'] = 'done'): KitVersion => ({
  id: `v${String(number)}`,
  number,
  change: { kind: 'created' },
  state,
  createdAt: '2026-11-09T10:00:00.000Z',
  files: [],
});

const selection: OutputSelection = {
  videoRatios: ['16:9'],
  carousel: true,
  imageCardRatios: [],
  gif: false,
  copyPlatforms: ['x'],
  changelog: false,
  newsletter: false,
  locales: ['en'],
};

describe('results page model', () => {
  it('makes a tab per rendered ratio, then the carousel, posts and GIF & cards when they exist', () => {
    const files = [
      'video-4x5-en-c.mp4',
      'video-16x9-en-a.mp4',
      'cover-16x9-en-a.png',
      'card-16x9-en-d.png',
      'carousel-en-b-01.png',
      'carousel-en-b.pdf',
      'texts/0123456789/changelog-en.md',
    ];
    expect(tabsOf(files).map((tab) => tab.key)).toEqual([
      'video:16:9',
      'video:4:5',
      'carousel',
      'posts',
      'stills',
    ]);
    expect(tabsOf(['video-16x9-en-a.mp4']).map((tab) => tab.key)).toEqual(['video:16:9']);
    // A platform skipped for no safe hook still gets the Posts tab, to say why.
    expect(tabsOf(['video-16x9-en-a.mp4'], 1).map((tab) => tab.key)).toEqual([
      'video:16:9',
      'posts',
    ]);
    expect(tabFiles(files, { key: 'video:16:9', kind: 'video', ratio: '16:9' })).toEqual({
      main: 'video-16x9-en-a.mp4',
      images: ['cover-16x9-en-a.png'],
      all: ['video-16x9-en-a.mp4', 'cover-16x9-en-a.png'],
    });
    expect(tabFiles(files, { key: 'stills', kind: 'stills' }).all).toEqual(['card-16x9-en-d.png']);
  });

  it('lists versions newest first, 5 at a time, and shows the picked or newest finished one', () => {
    const versions = [1, 2, 3, 4, 5, 6].map((n) => version(n));
    expect(versionList(versions, false).shown.map((v) => v.id)).toEqual([
      'v6',
      'v5',
      'v4',
      'v3',
      'v2',
    ]);
    expect(versionList(versions, false).hidden).toBe(1);
    expect(versionList(versions, true).shown).toHaveLength(6);
    const running = [version(1), version(2, 'running')];
    expect(shownVersion(running, undefined)?.id).toBe('v1');
    expect(shownVersion(running, 'v2')?.id).toBe('v2');
    expect(shownVersion([version(1), version(2, 'failed'), version(3)], undefined)?.id).toBe('v3');
  });

  it('offers every PRD §6 format; a text-only kit cannot add visuals, a screenshot kit no GIF', () => {
    const options = formatOptions(selection, { visual: true, recording: true });
    expect(options.map((option) => option.format)).toEqual([
      'video:16:9',
      'video:9:16',
      'video:4:5',
      'carousel',
      'gif',
      'card:16:9',
      'card:4:5',
      'post:x',
      'post:linkedin',
      'post:threads',
      'post:instagram',
      'post:shorts',
      'changelog',
      'newsletter',
    ]);
    expect(options.filter((option) => option.has).map((option) => option.format)).toEqual([
      'video:16:9',
      'carousel',
      'post:x',
    ]);
    expect(options.find((option) => option.format === 'card:4:5')?.edit).toEqual({
      imageCardRatios: ['4:5'],
    });
    const l0 = formatOptions(selection, { visual: false, recording: false });
    expect(l0.filter((option) => option.locked).map((option) => option.format)).toEqual([
      'video:16:9',
      'video:9:16',
      'video:4:5',
      'carousel',
      'gif',
      'card:16:9',
      'card:4:5',
    ]);
    const screenshots = formatOptions(selection, { visual: true, recording: false });
    expect(screenshots.filter((option) => option.locked).map((option) => option.format)).toEqual([
      'gif',
    ]);
  });

  it('offers only safe hooks, marks the one in use, and none for a platform without hooks', () => {
    const brief: Brief = {
      audience: 'existing_users',
      claim: 'Export any report to CSV',
      cta: { label: 'Try it' },
      hooks: { x: { options: ['3x faster.', 'One click.', 'Now a spreadsheet.'], chosen: 2 } },
      userProvidedFacts: [],
      flags: [{ field: 'hooks.x.0', text: '3x', reason: 'unverified_number' }],
    };
    expect(hookChoices(brief, 'x')).toEqual([
      { index: 1, text: 'One click.', chosen: false },
      { index: 2, text: 'Now a spreadsheet.', chosen: true },
    ]);
    expect(hookChoices(brief, 'threads')).toBeUndefined();
    expect(hookChoices(brief, 'shorts')).toBeUndefined();
  });
});

describe('sceneClock (S7-W5 C5)', () => {
  const times = [
    { sceneId: 'intro', kind: 'hook' as const, from: 0, durationInFrames: 75, shownFrame: 44 },
    {
      sceneId: 'showcase-1',
      kind: 'showcase' as const,
      from: 75,
      durationInFrames: 120,
      shownFrame: 119,
    },
  ];

  it("gives a scene's range in the rendered video and seeks into the frame where its lines are fully shown", () => {
    const clock = sceneClock(times, 'showcase-1');
    expect(clock).toEqual({ startSeconds: 2.5, endSeconds: 6.5, seekSeconds: 119.5 / 30 });
    // The middle of frame 119: a player rounding either way still lands on it.
    expect(Math.floor((clock?.seekSeconds ?? 0) * 30)).toBe(119);
  });

  it('has nothing for a scene the video does not have, or without recorded times', () => {
    expect(sceneClock(times, 'chapter-1')).toBeUndefined();
    expect(sceneClock(undefined, 'intro')).toBeUndefined();
  });
});
