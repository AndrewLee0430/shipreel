import { createHash } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DEFAULT_TOOLS, runTool } from '@shipreel/media';
import { describe, expect, it } from 'vitest';

import {
  decodeMono,
  energyEnvelope,
  findDrops,
  measureLoudness,
  MIN_DROP_DB,
  WINDOW_MS,
} from './analysis.js';
import {
  libraryPath,
  loadLibrary,
  LibrarySchema,
  musicTracks,
  resolveMusicTrack,
  sfxFor,
  stepMusicTrack,
} from './library.js';
import {
  duckExpression,
  effectsBeforeFade,
  fadeOutOf,
  mixGraph,
  mixVideoAudio,
  SFX_TAIL_MS,
  WHOOSH_GAIN,
  TARGET_LUFS,
  TRUE_PEAK_DB,
} from './mix.js';

const ffmpeg = (args: string[]): Promise<unknown> =>
  runTool(DEFAULT_TOOLS.ffmpeg, ['-y', '-v', 'error', ...args]);

const sha = async (path: string): Promise<string> =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex');

/** 12 s of music: 6 s quiet, then 6 s about 18 dB louder (a drop at 6 s). */
async function steppedMusic(path: string): Promise<string> {
  await ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=220:duration=12:sample_rate=44100',
    '-af',
    "volume='if(lt(t,6),0.06,0.5)':eval=frame",
    '-ac',
    '2',
    path,
  ]);
  return path;
}

describe('library (PRD F-9: every file licensed and recorded)', () => {
  const library = loadLibrary();

  it('holds the 3 CC0 tracks kept for the public repo (1 calm, 2 upbeat; H11) and a small CC0 SFX set with clicks', () => {
    expect(library.tracks.map((track) => [track.id, track.energy, track.energyRank])).toEqual([
      ['holizna-advertisements', 'calm', 1],
      ['fupi-slampe-synthwave-house', 'upbeat', 2],
      ['of-far-different-nature-funky-house', 'upbeat', 3],
    ]);
    expect(library.sfx.some((sfx) => sfx.role === 'click')).toBe(true);
    expect(sfxFor('click')?.src).toMatch(/click/);
    expect(new Set(library.tracks.map((track) => track.id)).size).toBe(library.tracks.length);
  });

  it('every file exists with the recorded hash and is listed in ATTRIBUTION.md', async () => {
    const attribution = await readFile(new URL('../ATTRIBUTION.md', import.meta.url), 'utf8');
    for (const entry of [...library.tracks, ...library.sfx]) {
      expect(await sha(libraryPath(entry.file)), entry.file).toBe(entry.sha256);
      expect(attribution, entry.file).toContain(entry.file);
      expect(attribution, entry.file).toContain(entry.source.page);
    }
  });

  it('refuses an entry with incomplete license information', () => {
    const [track] = library.tracks;
    const broken = {
      ...library,
      tracks: [{ ...track, license: { id: 'CC0-1.0', url: '', evidence: '' } }],
    };
    expect(LibrarySchema.safeParse(broken).success).toBe(false);
    const ccBy = {
      ...library,
      tracks: [{ ...track, license: { ...track?.license, id: 'CC-BY-4.0' } }],
    };
    expect(LibrarySchema.safeParse(ccBy).success).toBe(false);
  });

  it('exposes duration and drops for the storyboard, and resolves ids', () => {
    const tracks = musicTracks();
    expect(tracks.every((track) => track.durationMs >= 45_000)).toBe(true);
    expect(tracks.filter((track) => track.drops.some((drop) => drop.atMs > 20_000)).length).toBe(3);
    expect(resolveMusicTrack(tracks[0]?.id)?.src).toBe(tracks[0]?.src);
    expect(resolveMusicTrack('no-such-track')).toBeUndefined();
    expect(resolveMusicTrack(undefined)).toBeUndefined();
  });

  it('ranks every track from calmest to liveliest, calm below upbeat, and refuses duplicate ranks (UX3.1)', () => {
    const ranks = library.tracks.map((track) => track.energyRank);
    expect(new Set(ranks).size).toBe(ranks.length);
    const calm = library.tracks.filter((track) => track.energy === 'calm');
    const upbeat = library.tracks.filter((track) => track.energy === 'upbeat');
    expect(Math.max(...calm.map((t) => t.energyRank))).toBeLessThan(
      Math.min(...upbeat.map((t) => t.energyRank)),
    );
    const [a, b] = library.tracks;
    const duplicate = {
      ...library,
      tracks: [a, { ...b, energyRank: a?.energyRank }],
    };
    expect(LibrarySchema.safeParse(duplicate).success).toBe(false);
    const swapped = {
      ...library,
      tracks: library.tracks.map((track) =>
        track.energy === 'calm' ? { ...track, energyRank: track.energyRank + 100 } : track,
      ),
    };
    expect(LibrarySchema.safeParse(swapped).success).toBe(false);
  });

  it('steps one rank calmer or livelier, never repeats the current track, and stops at the ends (UX3.1)', () => {
    const tracks = musicTracks();
    const byRank = [...tracks].sort((x, y) => x.energyRank - y.energyRank);
    const calmest = byRank[0];
    const second = byRank[1];
    const liveliest = byRank.at(-1);
    if (calmest === undefined || second === undefined || liveliest === undefined) {
      throw new Error('library too small');
    }
    expect(stepMusicTrack(tracks, second.id, 'calmer')?.id).toBe(calmest.id);
    expect(stepMusicTrack(tracks, calmest.id, 'livelier')?.id).toBe(second.id);
    expect(stepMusicTrack(tracks, calmest.id, 'calmer')).toBeUndefined();
    expect(stepMusicTrack(tracks, liveliest.id, 'livelier')).toBeUndefined();
    // Walking down from the liveliest visits every track once and never the same one twice in a row.
    const seen: string[] = [liveliest.id];
    for (;;) {
      const next = stepMusicTrack(tracks, seen.at(-1) ?? '', 'calmer');
      if (next === undefined) {
        break;
      }
      expect(next.id).not.toBe(seen.at(-1));
      seen.push(next.id);
    }
    expect(seen).toEqual(byRank.map((track) => track.id).reverse());
    // A track that does not fit the video is skipped, not picked.
    expect(
      stepMusicTrack(tracks, byRank[2]?.id ?? '', 'calmer', (t) => t.id !== second.id)?.id,
    ).toBe(calmest.id);
    expect(stepMusicTrack(tracks, 'no-such-track', 'calmer')).toBeUndefined();
  });
});

describe('analysis', () => {
  it('finds a drop where the level jumps and none in a steady signal', () => {
    const envelope = [...Array<number>(60).fill(-40), ...Array<number>(60).fill(-20)];
    const drops = findDrops(envelope);
    expect(drops).toHaveLength(1);
    expect(drops[0]?.atMs).toBe(60 * WINDOW_MS);
    expect(drops[0]?.strengthDb).toBeGreaterThanOrEqual(MIN_DROP_DB);
    expect(findDrops(Array<number>(120).fill(-20))).toEqual([]);
  });

  it('decodes audio and places the drop of a stepped track', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-audio-'));
    const samples = await decodeMono(await steppedMusic(join(dir, 'music.wav')));
    const drops = findDrops(energyEnvelope(samples));
    expect(drops).toHaveLength(1);
    expect(Math.abs((drops[0]?.atMs ?? 0) - 6000)).toBeLessThanOrEqual(200);
  });
});

describe('mix', () => {
  it('ducks the music under each effect', () => {
    expect(duckExpression([])).toBe('1');
    expect(duckExpression([1000, 2500]).split('*(').length).toBe(2);
  });

  it('adds aligned music and clicks at -14 LUFS, reproducibly, and keeps the video stream', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-mix-'));
    const video = join(dir, 'silent.mp4');
    await ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x180:rate=30:duration=4',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      video,
    ]);
    const music = await steppedMusic(join(dir, 'music.wav'));
    const click = join(dir, 'click.wav');
    await ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=2000:duration=0.08', click]);
    const input = {
      video,
      durationMs: 4000,
      // The drop (6 s into the track) lands 2 s into the video.
      music: { path: music, offsetMs: 4000 },
      sfx: [
        { path: click, atMs: 1000 },
        { path: click, atMs: 2500 },
      ],
      // A short fade, so both clicks play (the default 3 s would start at 1 s).
      fadeOutMs: 1000,
    };
    const first = await mixVideoAudio({ ...input, output: join(dir, 'a.mp4') });
    const second = await mixVideoAudio({ ...input, output: join(dir, 'b.mp4') });
    expect(await sha(first.path)).toBe(await sha(second.path));
    const loudness = await measureLoudness(first.path);
    expect(Math.abs(loudness.integratedLufs - TARGET_LUFS)).toBeLessThanOrEqual(1);
    const { stdout } = await runTool(DEFAULT_TOOLS.ffprobe, [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_type,codec_name:format=duration',
      '-of',
      'json',
      first.path,
    ]);
    const probe = JSON.parse(stdout) as {
      streams: { codec_type: string; codec_name: string }[];
      format: { duration: string };
    };
    expect(probe.streams.map((stream) => stream.codec_name).sort()).toEqual(['aac', 'h264']);
    expect(Math.abs(Number(probe.format.duration) - 4)).toBeLessThan(0.1);
  });

  it('fades the music out over the given length to silence on the last frame; effects inside the fade are left out (Q2)', () => {
    expect(fadeOutOf({ durationMs: 15_000, fadeOutMs: 2500 })).toEqual({
      startMs: 12_500,
      durationMs: 2500,
    });
    expect(fadeOutOf({ durationMs: 15_000 })).toEqual({ startMs: 12_000, durationMs: 3000 });
    expect(fadeOutOf({ durationMs: 2000, fadeOutMs: 2500 })).toEqual({
      startMs: 0,
      durationMs: 2000,
    });
    const input = {
      video: 'v.mp4',
      output: 'o.mp4',
      durationMs: 15_000,
      fadeOutMs: 2500,
      music: { path: 'm.mp3', offsetMs: 0 },
      sfx: [
        { path: 'c.wav', atMs: 2000 },
        { path: 'c.wav', atMs: 12_500 - SFX_TAIL_MS },
        { path: 'c.wav', atMs: 12_200 },
        { path: 'c.wav', atMs: 13_000 },
      ],
    };
    expect(effectsBeforeFade(input).map((effect) => effect.atMs)).toEqual([2000, 12_000]);
    const { graph, inputs } = mixGraph(input);
    expect(graph).toContain('afade=t=out:st=12.500:d=2.500:curve=cub');
    expect(inputs).toEqual(['m.mp3', 'c.wav', 'c.wav']);
  });

  it('plays an effect at its own gain (Q3: the changelog whoosh under the clicks), ducking the music the same way', () => {
    const { graph } = mixGraph({
      video: 'v.mp4',
      output: 'o.mp4',
      durationMs: 15_000,
      music: { path: 'm.mp3', offsetMs: 0 },
      sfx: [
        { path: 'c.wav', atMs: 2000 },
        { path: 'w.ogg', atMs: 4000, gain: WHOOSH_GAIN },
      ],
    });
    expect(graph).toContain('adelay=delays=2000:all=1,volume=0.90[s0]');
    expect(graph).toContain(`adelay=delays=4000:all=1,volume=${WHOOSH_GAIN.toFixed(2)}[s1]`);
    expect(graph).toContain(duckExpression([2000, 4000]));
  });

  it('ends the delivered AAC mix 40 dB below its body, at -14 LUFS and under the true-peak ceiling (Q2)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-mix-'));
    const video = join(dir, 'silent.mp4');
    await ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x180:rate=30:duration=10',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      video,
    ]);
    // Steady, loud music (a chord with hot peaks) so the limiter and the fade both have work to do.
    const music = join(dir, 'music.wav');
    await ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'aevalsrc=0.45*sin(2*PI*220*t)+0.35*sin(2*PI*277*t)+0.2*sin(2*PI*3300*t):s=44100:d=12',
      '-ac',
      '2',
      music,
    ]);
    const mixed = await mixVideoAudio({
      video,
      output: join(dir, 'out.mp4'),
      durationMs: 10_000,
      music: { path: music, offsetMs: 0 },
      fadeOutMs: 3000,
    });
    const loudness = await measureLoudness(mixed.path);
    expect(Math.abs(loudness.integratedLufs - TARGET_LUFS)).toBeLessThanOrEqual(1);
    expect(loudness.truePeakDb).toBeLessThanOrEqual(TRUE_PEAK_DB);
    const samples = await decodeMono(mixed.path);
    const rate = samples.length / 10;
    const rmsDb = (from: number, to: number): number => {
      let sum = 0;
      const a = Math.round(from * rate);
      const b = Math.round(to * rate);
      for (let i = a; i < b; i += 1) {
        sum += (samples[i] ?? 0) ** 2;
      }
      return 10 * Math.log10(Math.max(1e-12, sum / Math.max(1, b - a)));
    };
    const body = rmsDb(3, 7);
    // The fade has started by 8 s and the last half second is at least 40 dB under the body.
    expect(rmsDb(8, 8.5)).toBeLessThan(body - 3);
    expect(body - rmsDb(9.5, 10)).toBeGreaterThanOrEqual(40);
  });

  it('leaves a video silent when there is nothing to mix', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'shipreel-mix-'));
    const video = join(dir, 'silent.mp4');
    await ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x180:rate=30:duration=1',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      video,
    ]);
    const result = await mixVideoAudio({ video, durationMs: 1000, output: join(dir, 'out.mp4') });
    expect(await sha(result.path)).toBe(await sha(video));
    expect(result.measured).toBeUndefined();
  });
});
