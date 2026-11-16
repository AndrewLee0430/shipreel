import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { MusicMood, MusicTrackInfo, TrackEnergy } from '@shipreel/schema';
import { TrackEnergySchema } from '@shipreel/schema';
import { z } from 'zod';

// The CC0 music and SFX library (PRD F-9 v1.7, ARCHITECTURE §8 audio, ADR 22). Files live in `library/`, their
// provenance and analysis in `library.json` (ATTRIBUTION.md is the human-readable copy). A file without complete
// license information never enters the library: the schema below rejects it when the library loads.

export const LIBRARY_ROOT = fileURLToPath(new URL('../library/', import.meta.url));
const LIBRARY_JSON = fileURLToPath(new URL('../library.json', import.meta.url));

const ProvenanceSchema = z.object({
  source: z.object({
    page: z.url(),
    download: z.url(),
    author: z.string().min(1),
    title: z.string().min(1),
  }),
  license: z.object({
    id: z.literal('CC0-1.0'),
    url: z.literal('https://creativecommons.org/publicdomain/zero/1.0/'),
    evidence: z.string().min(20),
  }),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  bytes: z.int().positive(),
});

export const DropSchema = z.object({
  atMs: z.int().min(0),
  /** Loudness rise over the 2 s after vs the 2 s before, in dB. */
  strengthDb: z.number(),
});

export const LibraryTrackSchema = ProvenanceSchema.extend({
  id: z.string().regex(/^[a-z0-9-]+$/),
  file: z.string().regex(/^music\/[^/]+$/),
  mood: z.string().min(1),
  /** Mood chip pool (UX3 Step 7): assigned from the mood text and BPM, not by ear (BACKLOG H11). */
  energy: TrackEnergySchema,
  /**
   * Position from calmest (1) to liveliest, unique across the library: "Calmer music" steps one rank down (UX3.1).
   * Assigned from the mood text, BPM and loudness, not by ear (BACKLOG H11). Every calm track ranks below every
   * upbeat one.
   */
  energyRank: z.int().positive(),
  durationMs: z.int().positive(),
  /** Integrated loudness of the file (analysis only; the mix normalizes the final video). */
  loudnessLufs: z.number().nullable(),
  bpm: z.number().positive().nullable(),
  drops: z.array(DropSchema),
});
export type LibraryTrack = z.infer<typeof LibraryTrackSchema>;

export const SfxRoleSchema = z.enum(['click', 'whoosh', 'pop']);
export type SfxRole = z.infer<typeof SfxRoleSchema>;

export const LibrarySfxSchema = ProvenanceSchema.extend({
  id: z.string().regex(/^[a-z0-9-]+$/),
  file: z.string().regex(/^sfx\/[^/]+$/),
  role: SfxRoleSchema,
  durationMs: z.int().positive(),
});
export type LibrarySfx = z.infer<typeof LibrarySfxSchema>;

export const LibrarySchema = z
  .object({
    version: z.literal(1),
    tracks: z.array(LibraryTrackSchema),
    sfx: z.array(LibrarySfxSchema),
  })
  .superRefine((library, ctx) => {
    const ranks = library.tracks.map((track) => track.energyRank);
    if (new Set(ranks).size !== ranks.length) {
      ctx.addIssue({ code: 'custom', message: 'energyRank must be unique', path: ['tracks'] });
    }
    const upbeat = library.tracks.filter((track) => track.energy === 'upbeat');
    const lowestUpbeat = Math.min(...upbeat.map((track) => track.energyRank));
    if (
      library.tracks.some((track) => track.energy === 'calm' && track.energyRank > lowestUpbeat)
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'every calm track must rank below every upbeat track',
        path: ['tracks'],
      });
    }
  });
export type Library = z.infer<typeof LibrarySchema>;

/** Reads and validates `library.json`. */
export function loadLibrary(path: string = LIBRARY_JSON): Library {
  return LibrarySchema.parse(JSON.parse(readFileSync(path, 'utf8')));
}

let cached: Library | undefined;
function library(): Library {
  cached ??= loadLibrary();
  return cached;
}

/** Absolute path of a library file (`music/…` or `sfx/…`). */
export function libraryPath(file: string): string {
  return fileURLToPath(new URL(file, new URL('../library/', import.meta.url)));
}

export interface MusicTrack extends MusicTrackInfo {
  /** Absolute path of the audio file. */
  readonly src: string;
  readonly title: string;
  readonly author: string;
  readonly energy: TrackEnergy;
  /** 1 = calmest (see LibraryTrackSchema). */
  readonly energyRank: number;
}

/**
 * Every track, with what the storyboard needs to pick one (duration and drops). With a mood, only that pool
 * (`upbeat` or `calm`); `none` gives an empty list, which leaves the video without music.
 */
export function musicTracks(mood?: MusicMood): MusicTrack[] {
  return library()
    .tracks.filter((track) => mood === undefined || track.energy === mood)
    .map((track) => ({
      id: track.id,
      durationMs: track.durationMs,
      drops: track.drops,
      src: libraryPath(track.file),
      title: track.source.title,
      author: track.source.author,
      energy: track.energy,
      energyRank: track.energyRank,
      bpm: track.bpm,
    }));
}

/** Which way a relative music edit goes: "Calmer music" or "More upbeat music" (UX3.1). */
export type MusicStep = 'calmer' | 'livelier';

/**
 * The track one step calmer (or livelier) than `currentId` among the tracks that `fits` (long enough for the video),
 * never the current track itself. Undefined when the current track is already the calmest (or liveliest) that fits,
 * or is not in the list.
 */
export function stepMusicTrack<T extends Pick<MusicTrack, 'id' | 'energyRank'>>(
  tracks: readonly T[],
  currentId: string,
  step: MusicStep,
  fits: (track: T) => boolean = () => true,
): T | undefined {
  const current = tracks.find((track) => track.id === currentId);
  if (current === undefined) {
    return undefined;
  }
  return tracks
    .filter(
      (track) =>
        track.id !== currentId &&
        fits(track) &&
        (step === 'calmer'
          ? track.energyRank < current.energyRank
          : track.energyRank > current.energyRank),
    )
    .sort((a, b) =>
      step === 'calmer' ? b.energyRank - a.energyRank : a.energyRank - b.energyRank,
    )[0];
}

/** The track for a storyboard's `audio.musicTrackId`, or undefined (silent render). */
export function resolveMusicTrack(trackId: string | undefined): MusicTrack | undefined {
  return trackId === undefined ? undefined : musicTracks().find((track) => track.id === trackId);
}

/** The first SFX of a role (the library lists the preferred one first). */
export function sfxFor(role: SfxRole): { id: string; src: string } | undefined {
  const entry = library().sfx.find((sfx) => sfx.role === role);
  return entry === undefined ? undefined : { id: entry.id, src: libraryPath(entry.file) };
}
