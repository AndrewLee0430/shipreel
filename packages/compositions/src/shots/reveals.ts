// Modified from video-shotcraft@13c74a7 (references/shots/typography: blur-slide, type-assembly-moves ›
// split-text-stagger, paper-title-card, marker-underline-title, typewriter-moves, type-rhythm-sync ›
// karaoke-fill-sync; demos/_fixtures/Look.tsx TextReveal "scale" and "drop"), Apache-2.0, Copyright 2026 Wei Yihao.
// See THIRD_PARTY_NOTICES.md. Reveals only change opacity, transforms and filters per unit; the text, its line breaks
// and its box never change, so the layout export (EVALS A04–A06) stays true. Blur and rise are in em so they scale
// with the font, as the cards ask.

import type { TextReveal } from '@shipreel/schema';

import { isCjk } from '../text.js';
import type { MotionStyle } from './entrances.js';
import { bezier, clamp01, EASE, outCubic, outQuad, ramp } from './easing.js';

/** Closing punctuation never starts a line and opening brackets never end one (避頭尾): they join a neighbour. */
const CLOSING = new Set(Array.from('、。，．,.!?！？：；:;」』）)】〉》〕｝…‥ー〜%％'));
const OPENING = new Set(Array.from('「『（(【〈《〔｛'));

export interface RevealUnit {
  readonly text: string;
  /** Whitespace stays plain text so the line still wraps there. */
  readonly animated: boolean;
}

/** Latin words, single CJK characters (with attached punctuation) and the whitespace between them. */
export function revealUnits(text: string): RevealUnit[] {
  const out: RevealUnit[] = [];
  let word = '';
  let pendingOpen = '';
  const flush = (): void => {
    if (word !== '') {
      out.push({ text: word, animated: true });
      word = '';
    }
  };
  for (const char of text) {
    if (/\s/.test(char)) {
      flush();
      out.push({ text: char, animated: false });
    } else if (CLOSING.has(char)) {
      if (word !== '') {
        word += char;
      } else {
        const last = out.at(-1);
        if (last?.animated === true) {
          out[out.length - 1] = { text: last.text + char, animated: true };
        } else {
          out.push({ text: char, animated: true });
        }
      }
    } else if (OPENING.has(char)) {
      flush();
      pendingOpen += char;
    } else if (isCjk(char)) {
      flush();
      out.push({ text: pendingOpen + char, animated: true });
      pendingOpen = '';
    } else {
      word += pendingOpen + char;
      pendingOpen = '';
    }
  }
  word += pendingOpen;
  flush();
  return out;
}

export interface UnitFrame {
  readonly style?: MotionStyle;
  /** mask-rise: the unit rises inside a clipped box. */
  readonly masked?: boolean;
  /** marker: draw progress (0–1) of the stroke under this unit. */
  readonly marker?: number;
  /** type-on: characters of this unit drawn so far; the rest keep their place, invisible. */
  readonly typed?: number;
}

export interface RevealFrame {
  readonly units: readonly RevealUnit[];
  readonly frames: readonly UnitFrame[];
  /** type-on: the caret sits after this many characters of the text while it shows. */
  readonly caretAt?: number;
}

export interface RevealOptions {
  /** Frames before the reveal starts (staggered per element). */
  readonly delay: number;
  /** Scene length, for reveals paced over the scene (read-along). */
  readonly durationFrames: number;
  /** Captions stagger faster than headlines (blur-slide subtitle vs headline). */
  readonly caption: boolean;
}

const letterpress = bezier(0.2, 0.75, 0.3, 1);
const rest: UnitFrame = {};

const blurEm = (em: number): string | undefined =>
  em < 0.002 ? undefined : `blur(${em.toFixed(3)}em)`;

function style(opacity: number, transform: string, filter?: string, origin?: string): MotionStyle {
  return {
    opacity,
    transform,
    ...(filter === undefined ? {} : { filter }),
    ...(origin === undefined ? {} : { transformOrigin: origin }),
  };
}

/** The keyword the marker underlines: the longest Latin word, else the last CJK unit (deterministic). */
export function markerUnit(units: readonly RevealUnit[]): number {
  let best = -1;
  let length = 0;
  units.forEach((unit, index) => {
    const latin = unit.animated && !isCjk(Array.from(unit.text)[0] ?? '');
    if (latin && Array.from(unit.text).length > length) {
      best = index;
      length = Array.from(unit.text).length;
    }
  });
  if (best >= 0) {
    return best;
  }
  for (let index = units.length - 1; index >= 0; index -= 1) {
    if (units[index]?.animated === true) {
      return index;
    }
  }
  return -1;
}

/** Frames after the delay until a reveal has settled (stills and the cover wait for this). */
export function revealSettledAt(id: TextReveal, text: string, options: RevealOptions): number {
  const count = revealUnits(text).filter((unit) => unit.animated).length;
  const chars = Array.from(text).length;
  switch (id) {
    case 'blur-rise':
      return options.delay + count * (options.caption ? 2.4 : 4) + 22;
    case 'mask-rise':
      return options.delay + count * 2 + 20;
    case 'letterpress':
      return options.delay + count * 4 + 9;
    case 'marker':
      return options.delay + 42;
    case 'type-on':
      return options.delay + Math.ceil(chars * typeRate(chars)) + 20;
    case 'read-along':
      return options.durationFrames;
    case 'scale-in':
    case 'drop':
      return options.delay + count * 3 + 18;
  }
}

/** Typing pace: 2 f per character, faster for long text so typing never takes more than about a second. */
export function typeRate(chars: number): number {
  return Math.max(0.5, Math.min(2, 34 / Math.max(1, chars)));
}

/** Per-unit styles of a reveal at `frame` (scene-relative). Past the end every unit is at rest. */
export function revealAt(
  id: TextReveal,
  text: string,
  frame: number,
  options: RevealOptions,
): RevealFrame {
  const units = revealUnits(text);
  const f = frame - options.delay;
  let order = 0;
  const indexes = units.map((unit) => (unit.animated ? order++ : -1));
  switch (id) {
    case 'blur-rise': {
      const gap = options.caption ? 2.4 : 4;
      return {
        units,
        frames: indexes.map((i) => {
          if (i < 0) return rest;
          const p = ramp(f, i * gap, 22, EASE.out);
          return p >= 1
            ? rest
            : {
                style: style(
                  p,
                  `translateY(${(0.38 * (1 - p)).toFixed(3)}em)`,
                  blurEm(0.1 * (1 - p)),
                ),
              };
        }),
      };
    }
    case 'mask-rise': {
      return {
        units,
        frames: indexes.map((i) => {
          if (i < 0) return rest;
          const local = f - i * 2;
          const y =
            local < 14
              ? 115 - 125 * outCubic(clamp01(local / 14))
              : -10 + 10 * outQuad(clamp01((local - 14) / 6));
          return {
            masked: true,
            ...(local >= 20 ? {} : { style: style(1, `translateY(${y.toFixed(2)}%)`) }),
          };
        }),
      };
    }
    case 'letterpress': {
      return {
        units,
        frames: indexes.map((i) => {
          if (i < 0) return rest;
          const t = letterpress(clamp01((f - i * 4) / 9));
          return t >= 1
            ? rest
            : {
                style: style(
                  t,
                  `scale(${(1.28 - 0.28 * t).toFixed(4)})`,
                  blurEm(0.06 * (1 - t)),
                  '50% 60%',
                ),
              };
        }),
      };
    }
    case 'marker': {
      const e = ramp(f, 0, 22, EASE.snappy);
      const keyword = markerUnit(units);
      const lin = clamp01((f - 30) / 10);
      const draw = 1 - (1 - lin) ** 2.2;
      const group: UnitFrame =
        e >= 1
          ? rest
          : {
              style: style(
                Math.min(1, 1.4 * e),
                `translateY(${(0.3 * (1 - e)).toFixed(3)}em)`,
                blurEm(0.07 * (1 - e)),
              ),
            };
      return {
        units,
        frames: units.map((unit, index) =>
          index === keyword ? { ...group, marker: draw } : unit.animated ? group : rest,
        ),
      };
    }
    case 'type-on': {
      // Characters appear one by one inside whole words (CJK: characters with their punctuation), so every line
      // break is the final one from the first frame (Q3: one box per character let Chrome wrap "ag|ainst").
      const chars = Array.from(text).length;
      const rate = typeRate(chars);
      const visible = f < 0 ? 0 : Math.min(chars, Math.floor(f / rate) + 1);
      const done = visible >= chars;
      const doneAt = Math.ceil(chars * rate);
      // Solid caret while typing; after typing, blinks twice (5 f on, 5 f off), then is gone.
      const caret =
        f >= 0 && (!done || (f - doneAt < 20 && Math.floor((f - doneAt) / 5) % 2 === 0));
      let before = 0;
      return {
        units,
        frames: units.map((unit) => {
          const length = Array.from(unit.text).length;
          const typed = Math.max(0, Math.min(length, visible - before));
          before += length;
          return !unit.animated || typed >= length ? rest : { typed };
        }),
        ...(caret ? { caretAt: visible } : {}),
      };
    }
    case 'read-along': {
      // Every word is visible as a ghost from the start; words fill at reading pace, linear on purpose.
      const ghostIn = clamp01(f / 6);
      const span = Math.max(20, options.durationFrames - options.delay - 24);
      const weights = units.map((unit) => (unit.animated ? Array.from(unit.text).length : 0));
      const total = Math.max(
        1,
        weights.reduce((sum, weight) => sum + weight, 0),
      );
      let before = 0;
      return {
        units,
        frames: units.map((unit, index) => {
          if (!unit.animated) return rest;
          const start = (before / total) * span;
          const length = ((weights[index] ?? 0) / total) * span;
          before += weights[index] ?? 0;
          const p = clamp01((f - 6 - start) / Math.max(1, length));
          return p >= 1 ? rest : { style: style((0.25 + 0.75 * p) * ghostIn, 'none') };
        }),
      };
    }
    case 'scale-in': {
      return {
        units,
        frames: indexes.map((i) => {
          if (i < 0) return rest;
          const p = ramp(f, i * 3, 18, EASE.out);
          return p >= 1
            ? rest
            : {
                style: style(
                  clamp01(2 * p),
                  `scale(${(1 + 0.6 * (1 - p)).toFixed(4)})`,
                  blurEm(0.06 * (1 - p)),
                ),
              };
        }),
      };
    }
    case 'drop': {
      return {
        units,
        frames: indexes.map((i) => {
          if (i < 0) return rest;
          const s = clamp01((f - i * 3) / 16);
          return s >= 1
            ? rest
            : {
                style: style(
                  clamp01(3 * s),
                  `translateY(${(-0.6 * (1 - EASE.overshoot(s))).toFixed(3)}em)`,
                ),
              };
        }),
      };
    }
  }
}
