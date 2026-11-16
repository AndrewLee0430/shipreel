import type { MediaTools } from '@shipreel/media';
import { DEFAULT_TOOLS, runTool, runToolRaw } from '@shipreel/media';

// Track analysis for the library (ARCHITECTURE §8 audio): loudness envelope, energy drops and tempo. Runs once when a
// track is added (`pnpm --filter @shipreel/audio analyze-library`); the results are stored in library.json so renders
// never re-analyze audio.

export const ANALYSIS_RATE = 22_050;
export const WINDOW_MS = 100;

/** Decodes any audio file to mono 16-bit PCM at ANALYSIS_RATE. */
export async function decodeMono(
  path: string,
  tools: MediaTools = DEFAULT_TOOLS,
): Promise<Int16Array> {
  const raw = await runToolRaw(tools.ffmpeg, [
    '-v',
    'error',
    '-i',
    path,
    '-vn',
    '-ac',
    '1',
    '-ar',
    String(ANALYSIS_RATE),
    '-f',
    's16le',
    'pipe:1',
  ]);
  return new Int16Array(raw.buffer, raw.byteOffset, Math.floor(raw.length / 2));
}

/** RMS level in dBFS per WINDOW_MS window. */
export function energyEnvelope(samples: Int16Array, rate: number = ANALYSIS_RATE): number[] {
  const size = Math.round((rate * WINDOW_MS) / 1000);
  const out: number[] = [];
  for (let start = 0; start + size <= samples.length; start += size) {
    let sum = 0;
    for (let i = start; i < start + size; i += 1) {
      const value = (samples[i] ?? 0) / 32768;
      sum += value * value;
    }
    out.push(10 * Math.log10(sum / size + 1e-10));
  }
  return out;
}

const mean = (values: readonly number[], from: number, to: number): number => {
  let sum = 0;
  let count = 0;
  for (let i = Math.max(0, from); i < Math.min(values.length, to); i += 1) {
    sum += values[i] ?? 0;
    count += 1;
  }
  return count === 0 ? 0 : sum / count;
};

export interface Drop {
  readonly atMs: number;
  readonly strengthDb: number;
}

/** A drop must raise the 2 s mean level by at least this much over the 2 s before it. */
export const MIN_DROP_DB = 3;
const SPAN = 20; // windows = 2 s
const SEPARATION = 40; // windows = 4 s

/**
 * Energy drops: moments where the level over the next 2 s is clearly above the 2 s before (a build resolving, the
 * beat coming in). Each is placed on the sharpest rise within ±0.5 s, at least 4 s apart, strongest kept. Up to 8,
 * in time order. Pure.
 */
export function findDrops(envelope: readonly number[]): Drop[] {
  const scores: number[] = envelope.map((_, t) =>
    t < SPAN || t + SPAN > envelope.length
      ? 0
      : mean(envelope, t, t + SPAN) - mean(envelope, t - SPAN, t),
  );
  const candidates: { t: number; score: number }[] = [];
  scores.forEach((score, t) => {
    if (score < MIN_DROP_DB) {
      return;
    }
    let peak = true;
    for (let k = Math.max(0, t - SPAN); k <= Math.min(scores.length - 1, t + SPAN); k += 1) {
      if ((scores[k] ?? 0) > score || ((scores[k] ?? 0) === score && k < t)) {
        peak = false;
        break;
      }
    }
    if (peak) {
      candidates.push({ t, score });
    }
  });
  const kept: { t: number; score: number }[] = [];
  for (const candidate of [...candidates].sort((a, b) => b.score - a.score || a.t - b.t)) {
    if (kept.every((other) => Math.abs(other.t - candidate.t) >= SEPARATION)) {
      kept.push(candidate);
    }
  }
  return kept
    .slice(0, 8)
    .map(({ t, score }) => {
      // The drop itself is the steepest one-window rise near the score peak.
      let best = t;
      let rise = -Infinity;
      for (let k = Math.max(1, t - 5); k <= Math.min(envelope.length - 1, t + 5); k += 1) {
        const step = (envelope[k] ?? 0) - (envelope[k - 1] ?? 0);
        if (step > rise) {
          rise = step;
          best = k;
        }
      }
      return { atMs: best * WINDOW_MS, strengthDb: Math.round(score * 10) / 10 };
    })
    .sort((a, b) => a.atMs - b.atMs);
}

/**
 * Tempo from the autocorrelation of the onset envelope (positive level changes at 10 ms), searched over 70–180 BPM.
 * Informational (library.json); the mix aligns on drops, not beats.
 */
export function estimateBpm(samples: Int16Array, rate: number = ANALYSIS_RATE): number | null {
  const size = Math.round(rate / 100);
  const levels: number[] = [];
  for (let start = 0; start + size <= samples.length; start += size) {
    let sum = 0;
    for (let i = start; i < start + size; i += 1) {
      sum += Math.abs(samples[i] ?? 0);
    }
    levels.push(sum / size);
  }
  const onsets = levels.map((level, i) => Math.max(0, level - (levels[i - 1] ?? level)));
  let bestLag = 0;
  let best = 0;
  for (let lag = Math.round(6000 / 180); lag <= Math.round(6000 / 70); lag += 1) {
    let sum = 0;
    for (let i = lag; i < onsets.length; i += 1) {
      sum += (onsets[i] ?? 0) * (onsets[i - lag] ?? 0);
    }
    if (sum > best) {
      best = sum;
      bestLag = lag;
    }
  }
  return bestLag === 0 ? null : Math.round((6000 / bestLag) * 10) / 10;
}

export interface LoudnessStats {
  readonly integratedLufs: number;
  readonly truePeakDb: number;
  readonly lra: number;
  readonly thresholdLufs: number;
}

/** First loudnorm pass over a file or filter graph output: integrated loudness, true peak, range, threshold. */
export function parseLoudnorm(stderr: string): LoudnessStats {
  const json = /\{[^{}]*"input_i"[^{}]*\}/.exec(stderr)?.[0];
  if (json === undefined) {
    throw new Error('loudnorm printed no measurement');
  }
  const data = JSON.parse(json) as Record<string, string>;
  const number = (key: string): number => {
    const value = Number(data[key]);
    return Number.isFinite(value) ? value : -70;
  };
  return {
    integratedLufs: number('input_i'),
    truePeakDb: number('input_tp'),
    lra: number('input_lra'),
    thresholdLufs: number('input_thresh'),
  };
}

/** Integrated loudness of an audio (or video) file's audio stream. */
export async function measureLoudness(
  path: string,
  tools: MediaTools = DEFAULT_TOOLS,
): Promise<LoudnessStats> {
  const { stderr } = await runTool(tools.ffmpeg, [
    '-hide_banner',
    '-nostats',
    '-i',
    path,
    '-vn',
    '-af',
    'loudnorm=I=-14:TP=-1:LRA=11:print_format=json',
    '-f',
    'null',
    '-',
  ]);
  return parseLoudnorm(stderr);
}

/** Duration of an audio file in ms (ffprobe container duration). */
export async function audioDurationMs(
  path: string,
  tools: MediaTools = DEFAULT_TOOLS,
): Promise<number> {
  const { stdout } = await runTool(tools.ffprobe, [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'default=noprint_wrappers=1:nokey=1',
    path,
  ]);
  const seconds = Number(stdout.trim());
  if (!Number.isFinite(seconds)) {
    throw new Error(`ffprobe reported no duration for ${path}`);
  }
  return Math.round(seconds * 1000);
}
