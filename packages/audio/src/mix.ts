import { copyFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { MediaTools } from '@shipreel/media';
import { DEFAULT_TOOLS, runTool } from '@shipreel/media';

import type { LoudnessStats } from './analysis.js';
import { parseLoudnorm } from './analysis.js';

// The audio mix (PRD F-9 v1.7, ARCHITECTURE §8 audio, ADR 22). Remotion renders the video silent; this adds the
// music from its aligned offset (fade in when it starts mid-track), a click on each showcase cut, ducks the music
// under every click, fades the music out over the CTA scene to silence on the last frame (Q2; the caller passes the
// length, effects that would still ring inside it are left out), normalizes the whole mix to -14 LUFS in two loudnorm
// passes (measure, then apply linearly) and limits its peaks so the AAC encode stays under −1 dBTP. The video stream
// is copied. Fixed parameters and bitexact flags make the file reproducible.

/**
 * Version of the mix recipe, part of the name of every video that carries mixed audio (ARCHITECTURE §5: files are
 * named by everything that shapes them). Bump it whenever a mix parameter changes (gains, ducking, fades, loudness,
 * limiter, encoder settings), so videos mixed the old way are rendered again instead of reused.
 * 1: the 1 s fade-out (S4–UX3.1). 2: cubic fade over the CTA scene + −2 dBFS limiter (Q2, 2026-10-21).
 * 3: effects can carry their own gain; changelog chapter cuts get a soft whoosh at WHOOSH_GAIN (Q3, 2026-10-22).
 */
export const MIX_VERSION = 3;

export const TARGET_LUFS = -14;
export const TRUE_PEAK_DB = -1;
const LRA = 11;
const MUSIC_GAIN = 0.6;
const SFX_GAIN = 0.9;
/** Chapter-cut whooshes sit under the clicks (Q3). */
export const WHOOSH_GAIN = 0.45;
/** Music drops by half (−6 dB) under a click, easing down 50 ms before and back over 200 ms after. */
const DUCK_DEPTH = 0.5;
const DUCK_ATTACK_S = 0.05;
const DUCK_HOLD_S = 0.25;
const DUCK_RELEASE_S = 0.2;
const RATE = 48_000;
/** Music fade-out when the caller gives none (the render step passes the CTA scene's length, 2.5–4 s). */
export const DEFAULT_FADE_OUT_MS = 3000;
/** Effects are left out unless they start this long before the fade (the library's effects are shorter). */
export const SFX_TAIL_MS = 500;
/**
 * Sample-peak ceiling after loudnorm (−2 dBFS). loudnorm's own −1 dBTP target is checked on the 48 kHz mix, but the
 * AAC encode adds up to about 1 dB of inter-sample peak (measured 0.0 dBTP on a UX3.1 kit), so the limiter keeps that
 * margin.
 */
const LIMIT = 0.794;

export interface MixInput {
  /** The silent video rendered by Remotion. */
  readonly video: string;
  readonly output: string;
  readonly durationMs: number;
  /** Music file and where in it the video starts. */
  readonly music?: { readonly path: string; readonly offsetMs: number };
  /** One-shot effects, when they play (ms from the video start) and their gain (default SFX_GAIN). */
  readonly sfx?: readonly {
    readonly path: string;
    readonly atMs: number;
    readonly gain?: number;
  }[];
  /**
   * Length of the music fade-out that ends on the last frame (the render step passes the CTA scene's length,
   * 2.5–4 s; default DEFAULT_FADE_OUT_MS). The fade is cubic, so its last half second sits about 50 dB down.
   */
  readonly fadeOutMs?: number;
}

export interface MixResult {
  readonly path: string;
  /** Loudness of the mix before normalization (first pass); undefined when the video stays silent. */
  readonly measured?: LoudnessStats;
}

const s = (ms: number): string => (ms / 1000).toFixed(3);

/** Volume envelope that dips the music under each effect. One factor per effect, multiplied. */
export function duckExpression(effectTimesMs: readonly number[]): string {
  if (effectTimesMs.length === 0) {
    return '1';
  }
  return effectTimesMs
    .map((ms) => {
      const at = ms / 1000;
      const down = `clip((t-${(at - DUCK_ATTACK_S).toFixed(3)})/${DUCK_ATTACK_S.toFixed(3)},0,1)`;
      const up = `clip((${(at + DUCK_HOLD_S + DUCK_RELEASE_S).toFixed(3)}-t)/${DUCK_RELEASE_S.toFixed(3)},0,1)`;
      return `(1-${DUCK_DEPTH.toFixed(2)}*${down}*${up})`;
    })
    .join('*');
}

/** Where the music fade-out starts and how long it lasts, in ms (it ends on the last frame). */
export function fadeOutOf(input: Pick<MixInput, 'durationMs' | 'fadeOutMs'>): {
  startMs: number;
  durationMs: number;
} {
  const length = Math.min(input.durationMs, Math.max(0, input.fadeOutMs ?? DEFAULT_FADE_OUT_MS));
  return { startMs: input.durationMs - length, durationMs: length };
}

/** The effects that end before the music fade starts (SFX_TAIL_MS after their start). */
export function effectsBeforeFade(input: MixInput): NonNullable<MixInput['sfx']> {
  const fade = fadeOutOf(input);
  return (input.sfx ?? []).filter((effect) => effect.atMs + SFX_TAIL_MS <= fade.startMs);
}

/** The filter graph up to the label [mix]. Inputs: 0 video, then music (if any), then effects in order. */
export function mixGraph(input: MixInput): { graph: string; inputs: string[] } {
  const duration = s(input.durationMs);
  const fade = fadeOutOf(input);
  const inputs: string[] = [];
  const parts: string[] = [];
  const effects = effectsBeforeFade(input);
  if (input.music === undefined) {
    parts.push(`anullsrc=r=${String(RATE)}:cl=stereo,atrim=duration=${duration}[m]`);
  } else {
    inputs.push(input.music.path);
    const fadeIn = input.music.offsetMs > 0 ? 'afade=t=in:st=0:d=0.3,' : '';
    parts.push(
      `[1:a]atrim=start=${s(input.music.offsetMs)}:duration=${duration},asetpts=PTS-STARTPTS,` +
        `aformat=sample_rates=${String(RATE)}:channel_layouts=stereo,volume=${MUSIC_GAIN.toFixed(2)},` +
        `volume='${duckExpression(effects.map((effect) => effect.atMs))}':eval=frame,` +
        `${fadeIn}afade=t=out:st=${s(fade.startMs)}:d=${s(fade.durationMs)}:curve=cub,apad=whole_dur=${duration}[m]`,
    );
  }
  const first = input.music === undefined ? 1 : 2;
  effects.forEach((effect, index) => {
    inputs.push(effect.path);
    const delay = String(Math.round(effect.atMs));
    parts.push(
      `[${String(first + index)}:a]aformat=sample_rates=${String(RATE)}:channel_layouts=stereo,` +
        `adelay=delays=${delay}:all=1,volume=${(effect.gain ?? SFX_GAIN).toFixed(2)}[s${String(index)}]`,
    );
  });
  const labels = ['[m]', ...effects.map((_, index) => `[s${String(index)}]`)].join('');
  parts.push(
    `${labels}amix=inputs=${String(1 + effects.length)}:duration=first:normalize=0,` +
      `atrim=duration=${duration}[mix]`,
  );
  return { graph: parts.join(';'), inputs };
}

const LOUDNORM = `loudnorm=I=${String(TARGET_LUFS)}:TP=${String(TRUE_PEAK_DB)}:LRA=${String(LRA)}`;

/** Mixes the audio into the video. Without music and effects the video is copied unchanged (silent). */
export async function mixVideoAudio(
  input: MixInput,
  tools: MediaTools = DEFAULT_TOOLS,
): Promise<MixResult> {
  await mkdir(dirname(input.output), { recursive: true });
  if (input.music === undefined && effectsBeforeFade(input).length === 0) {
    await copyFile(input.video, input.output);
    return { path: input.output };
  }
  const { graph, inputs } = mixGraph(input);
  const inputArgs = [input.video, ...inputs].flatMap((path) => ['-i', path]);
  const first = await runTool(tools.ffmpeg, [
    '-hide_banner',
    '-nostats',
    ...inputArgs,
    '-filter_complex',
    `${graph};[mix]${LOUDNORM}:print_format=json[out]`,
    '-map',
    '[out]',
    '-f',
    'null',
    '-',
  ]);
  const measured = parseLoudnorm(first.stderr);
  const offsetMatch = /"target_offset"\s*:\s*"(-?[\d.]+)"/.exec(first.stderr);
  const offset = offsetMatch?.[1] ?? '0';
  const apply =
    `${LOUDNORM}:measured_I=${measured.integratedLufs.toFixed(2)}:measured_TP=${measured.truePeakDb.toFixed(2)}` +
    `:measured_LRA=${measured.lra.toFixed(2)}:measured_thresh=${measured.thresholdLufs.toFixed(2)}` +
    `:offset=${offset}:linear=true:print_format=summary`;
  await runTool(tools.ffmpeg, [
    '-y',
    '-v',
    'error',
    ...inputArgs,
    '-filter_complex',
    `${graph};[mix]${apply},alimiter=limit=${LIMIT.toFixed(3)}:level=disabled:latency=1,aresample=${String(RATE)}[a]`,
    '-map',
    '0:v',
    '-map',
    '[a]',
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-t',
    s(input.durationMs),
    '-map_metadata',
    '-1',
    '-fflags',
    '+bitexact',
    '-flags:a',
    '+bitexact',
    '-movflags',
    '+faststart',
    input.output,
  ]);
  return { path: input.output, measured };
}
