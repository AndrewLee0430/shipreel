import type { Scene, SceneZoom } from '@shipreel/schema';
import {
  CAMERA_SHOTS,
  ENTRANCE_SHOTS,
  StoryboardSchema,
  TEXT_REVEALS,
  TRANSITIONS,
} from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import { checkLayout, layoutFor, SCRIM_INK } from './layout.js';
import { safeRect } from './safe-areas.js';
import { sampleProps } from './sample.js';
import { cameraAt, FREEZE_FRAMES, landingFrame } from './shots/camera.js';
import { bezier, EASE, springAt } from './shots/easing.js';
import { ENTRANCE_SETTLED, entranceAt } from './shots/entrances.js';
import { markerUnit, revealAt, revealSettledAt, revealUnits, typeRate } from './shots/reveals.js';
import {
  flashOpacity,
  HIDDEN_CUT_AT,
  incomingAt,
  outgoingAt,
  overlayAt,
  TRANSITION_FRAMES,
  whipProgress,
} from './shots/transitions.js';

// The shot library as pure functions (ARCHITECTURE §8 v1.6): every recipe settles to rest, so stills and the layout
// export match; camera recipes keep the storyboard's keyframes; reveals never change the text or its breaks.

const SIZE = { width: 1536, height: 864 };

describe('easing', () => {
  it('matches CSS cubic-bezier at the ends and is monotonic for the camera ease', () => {
    const ease = bezier(0.33, 0, 0.15, 1);
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
    let previous = 0;
    for (let t = 0.05; t <= 1; t += 0.05) {
      expect(ease(t)).toBeGreaterThanOrEqual(previous);
      previous = ease(t);
    }
    expect(EASE.overshoot(0.6)).toBeGreaterThan(1);
    expect(springAt(0, 0)).toBe(0);
    expect(springAt(90, 0)).toBeCloseTo(1, 2);
  });
});

describe('entrances', () => {
  it.each(ENTRANCE_SHOTS)('%s starts hidden or offset and ends exactly at rest', (id) => {
    const start = entranceAt(id, 0, SIZE).style;
    expect(start.opacity < 1 || start.transform !== 'none').toBe(true);
    expect(entranceAt(id, ENTRANCE_SETTLED, SIZE).style).toEqual({ opacity: 1, transform: 'none' });
    // Deterministic: the same frame gives the same style.
    expect(entranceAt(id, 9, SIZE)).toEqual(entranceAt(id, 9, SIZE));
  });

  it('draws the frame-drop bands and the trace-in stroke as extras', () => {
    expect(entranceAt('frame-drop', 18, SIZE).bands).toBeGreaterThan(30);
    expect(entranceAt('trace-in', 14, SIZE).trace?.progress).toBeGreaterThan(0.3);
    expect(entranceAt('trace-in', 14, SIZE).style.opacity).toBe(0);
  });
});

describe('text reveals', () => {
  it('splits Latin by word and CJK by character, keeping punctuation off line starts (避頭尾)', () => {
    expect(revealUnits('Export any report').map((unit) => unit.text)).toEqual([
      'Export',
      ' ',
      'any',
      ' ',
      'report',
    ]);
    const zh = revealUnits('打開報表，選擇「匯出」。');
    expect(zh.map((unit) => unit.text)).toEqual([
      '打',
      '開',
      '報',
      '表，',
      '選',
      '擇',
      '「匯',
      '出」。',
    ]);
    expect(zh.map((unit) => unit.text).join('')).toBe('打開報表，選擇「匯出」。');
  });

  it.each(TEXT_REVEALS)('%s keeps every character and ends at rest', (id) => {
    const text = 'Ask medical questions in plain language';
    const options = { delay: 4, durationFrames: 150, caption: true };
    const settled = revealAt(id, text, revealSettledAt(id, text, options) + 1, options);
    expect(settled.units.map((unit) => unit.text).join('')).toBe(text);
    for (const frame of settled.frames) {
      expect(
        frame.style === undefined ||
          (frame.style.opacity === 1 && frame.style.transform.startsWith('translateY(0')),
      ).toBe(true);
    }
    expect(settled.caretAt).toBeUndefined();
  });

  it('types at most about a second of text, with a caret while typing', () => {
    expect(typeRate(10)).toBe(2);
    expect(typeRate(68)).toBe(0.5);
    const typing = revealAt('type-on', 'Hello there', 4, {
      delay: 0,
      durationFrames: 90,
      caption: false,
    });
    expect(typing.units.map((unit) => unit.text)).toEqual(['Hello', ' ', 'there']);
    expect(typing.frames.map((frame) => frame.typed)).toEqual([3, undefined, 0]);
    expect(typing.caretAt).toBe(3);
  });

  // Q3 (founder kit 2026-10-22): type-on drew one box per character, so Chrome wrapped "ag|ainst" and "period t|o".
  it('types inside whole words and the final layout, so a word never splits across lines', () => {
    const claim = 'Compare funnel steps against the previous period to spot leaks.';
    const words = revealUnits(claim).map((unit) => unit.text);
    const options = { delay: 0, durationFrames: 111, caption: false };
    for (const frame of [0, 6, 14, 30, 200]) {
      const state = revealAt('type-on', claim, frame, options);
      expect(state.units.map((unit) => unit.text)).toEqual(words);
    }
    const mid = revealAt('type-on', claim, 14, options);
    const against = words.indexOf('against');
    const typed = mid.frames[against]?.typed ?? -1;
    expect(typed).toBeGreaterThan(0);
    expect(typed).toBeLessThan('against'.length);
    // CJK types by character and keeps 避頭尾: the full stop stays with the character before it.
    const zh = revealAt('type-on', '一鍵匯出報表。', 3, options);
    expect(zh.units.map((unit) => unit.text)).toEqual(['一', '鍵', '匯', '出', '報', '表。']);
  });

  it('underlines the longest word, or the last character of CJK text', () => {
    expect(markerUnit(revealUnits('Ask in plain language'))).toBe(6);
    expect(markerUnit(revealUnits('一鍵匯出報表'))).toBe(5);
  });
});

describe('transitions', () => {
  it.each(TRANSITIONS)('%s: the incoming scene is at rest once the transition is over', (id) => {
    expect(incomingAt(id, TRANSITION_FRAMES[id], SIZE)).toBeUndefined();
  });

  it('pushes the outgoing scene out, splits barn doors, and blooms a flash over the cut', () => {
    expect(outgoingAt('push-up', TRANSITION_FRAMES['push-up'], SIZE).style?.transform).toBe(
      `translateY(${(-SIZE.height).toFixed(1)}px)`,
    );
    const doors = outgoingAt('barn-door', 27, SIZE).doors;
    expect(doors?.left.startsWith('translateX(-')).toBe(true);
    expect(flashOpacity(4)).toBeCloseTo(0.85);
    expect(flashOpacity(10)).toBe(0);
    expect(incomingAt('iris', 0, SIZE)?.clipPath).toMatch(/^circle\(30\.0px/);
  });

  const Q2 = TRANSITIONS.slice(TRANSITIONS.indexOf('crossfade'));

  it('Q2 adds ten transitions that move only transforms, opacity and clip paths', () => {
    expect(Q2).toHaveLength(10);
    for (const id of Q2) {
      for (let frame = 0; frame < TRANSITION_FRAMES[id]; frame += 0.5) {
        const incoming = incomingAt(id, frame, SIZE);
        const outgoing = outgoingAt(id, frame, SIZE);
        expect(incoming?.filter, `${id} ${String(frame)}`).toBeUndefined();
        expect(outgoing.style?.filter, `${id} ${String(frame)}`).toBeUndefined();
        expect(outgoing.doors).toBeUndefined();
        // Pure: the same frame gives the same picture.
        expect(incomingAt(id, frame, SIZE)).toEqual(incoming);
      }
    }
  });

  it('whip covers about 70 % of the way in the first 30 % of its time, then eases into place', () => {
    expect(whipProgress(0)).toBe(0);
    expect(whipProgress(0.3 * TRANSITION_FRAMES.whip)).toBeGreaterThan(0.62);
    expect(whipProgress(0.3 * TRANSITION_FRAMES.whip)).toBeLessThan(0.78);
    expect(whipProgress(TRANSITION_FRAMES.whip)).toBe(1);
    let previous = 0;
    for (let frame = 0; frame <= TRANSITION_FRAMES.whip; frame += 0.25) {
      expect(whipProgress(frame)).toBeGreaterThanOrEqual(previous);
      previous = whipProgress(frame);
    }
  });

  it('crossfade, blinds, clock-wipe and split-open start hidden and end fully open', () => {
    expect(incomingAt('crossfade', 0, SIZE)?.opacity).toBe(0);
    expect(incomingAt('blinds', 0, SIZE)?.clipPath).toBe('inset(0px 0px 100% 0px)');
    expect(incomingAt('split-open', 0, SIZE)?.clipPath).toBe(
      `inset(0px ${(SIZE.width / 2).toFixed(1)}px)`,
    );
    const end = (id: (typeof Q2)[number]) => incomingAt(id, TRANSITION_FRAMES[id] - 0.01, SIZE);
    expect(end('crossfade')?.opacity).toBeGreaterThan(0.99);
    // Every slat open (8 rectangles), the last one reaching the right edge.
    const blinds = end('blinds')?.clipPath ?? '';
    expect(blinds.match(/0px, /g)?.length).toBeGreaterThanOrEqual(16);
    expect(blinds).toContain(`${(SIZE.width + 0.5).toFixed(1)}px 0px`);
    // Nearly a full turn: the sector passes 7 of the 8 octants.
    expect((end('clock-wipe')?.clipPath ?? '').split(', ').length).toBeGreaterThanOrEqual(9);
  });

  it.each([1, 1.6])(
    'sweep-cut and light-leak hide the cut behind their overlay (pace %s)',
    (pace) => {
      for (const id of ['sweep-cut', 'light-leak'] as const) {
        const cut = HIDDEN_CUT_AT[id] ?? 0;
        const length = TRANSITION_FRAMES[id];
        // The output frames either side of the cut, in recipe time.
        const frames = Array.from({ length: Math.ceil(length / pace) }, (_, f) => f * pace);
        const before = frames.filter((t) => t / length < cut).at(-1) ?? 0;
        const after = frames.find((t) => t / length >= cut) ?? length;
        expect(incomingAt(id, before, SIZE)?.opacity).toBe(0);
        expect(incomingAt(id, after, SIZE)?.opacity).toBe(1);
        for (const t of [before, after]) {
          const overlay = overlayAt(id, t, SIZE);
          if (overlay?.kind === 'sweep') {
            // The solid core spans the whole frame.
            expect(overlay.x + overlay.soft, `${id} ${String(t)}`).toBeLessThanOrEqual(0);
            expect(overlay.x + overlay.width - overlay.soft).toBeGreaterThanOrEqual(SIZE.width);
          } else {
            expect(overlay?.kind).toBe('leak');
            expect(overlay?.kind === 'leak' ? overlay.intensity : 0).toBeGreaterThan(0.6);
          }
        }
      }
      expect(overlayAt('light-leak', 0, SIZE)).toMatchObject({ intensity: 0 });
      expect(overlayAt('portal', 3, SIZE)).toBeUndefined();
    },
  );
});

describe('camera', () => {
  const target = [0.5, 0.2, 0.4, 0.4] as [number, number, number, number];
  const zoom: SceneZoom = {
    keyframes: [
      { atMs: 0, box: [0, 0, 1, 1] },
      { atMs: 1000, box: target },
    ],
  };

  it.each(CAMERA_SHOTS)(
    '%s keeps the storyboard keyframes: wide at 0, near the target at landing',
    (id) => {
      const start = cameraAt(id, zoom, 0, 150).box;
      expect(start).toEqual([0, 0, 1, 1]);
      const landed = cameraAt(id, zoom, landingFrame(zoom), 150).box;
      // Within a few percent of the target (punch rebounds, breath and drift move slightly).
      expect(Math.abs(landed[2] - target[2])).toBeLessThan(0.03);
      expect(Math.abs(landed[0] + landed[2] / 2 - (target[0] + target[2] / 2))).toBeLessThan(0.03);
    },
  );

  it('flyover pulls out mid-flight, jump-in steps and ticks, glide drifts in while holding', () => {
    const glideMid = cameraAt('glide', zoom, 15, 150).box;
    const flyMid = cameraAt('flyover', zoom, 15, 150).box;
    expect(flyMid[2]).toBeGreaterThan(0.95 * glideMid[2]);
    expect(cameraAt('jump-in', zoom, 5, 150).box).toEqual([0, 0, 1, 1]);
    expect(cameraAt('jump-in', zoom, 10, 150).brightness).toBe(0.92);
    expect(cameraAt('glide', zoom, 140, 150).box[2]).toBeLessThan(target[2]);
  });

  it('freezes the footage on the key moment for 45 frames, annotates it, then plays on', () => {
    const from = landingFrame(zoom) + 6;
    expect(cameraAt('freeze-annotate', zoom, from + 10, 150).sourceFrame).toBe(from);
    expect(cameraAt('freeze-annotate', zoom, from + 20, 150).annotate?.box).toEqual(target);
    expect(cameraAt('freeze-annotate', zoom, from + FREEZE_FRAMES + 5, 150).sourceFrame).toBe(
      from + 5,
    );
  });

  it('pulls back on the crane curve, starting slowly', () => {
    const pullBack: SceneZoom = {
      keyframes: [
        { atMs: 0, box: target },
        { atMs: 2000, box: [0, 0, 1, 1] },
      ],
    };
    const early = cameraAt('glide', pullBack, 3, 150).box;
    expect(early[2] - target[2]).toBeLessThan(0.02);
  });
});

describe('full-bleed showcases', () => {
  function bleed(band: 'top' | 'bottom', ratio: '16:9' | '9:16' = '16:9') {
    const props = sampleProps({ ratio });
    const scenes: Scene[] = props.storyboard.scenes.map((scene) =>
      scene.kind === 'showcase'
        ? {
            ...scene,
            shot: {
              entrance: 'settle',
              camera: 'glide',
              text: 'blur-rise',
              transition: 'cut',
              framing: 'bleed',
              captionBand: band,
            },
          }
        : scene,
    );
    return { ...props, storyboard: StoryboardSchema.parse({ ...props.storyboard, scenes }) };
  }

  // Q3 A4: a lower third on a dark scrim, like the benchmark (it was a solid pill).
  it('fills a 16:9 frame with footage and puts the caption as a lower third on a scrim in the chosen band', () => {
    for (const band of ['top', 'bottom'] as const) {
      const layout = layoutFor(bleed(band));
      const showcase = layout.scenes.find((scene) => scene.kind === 'showcase');
      const footage = showcase?.elements.find((element) => element.type === 'box');
      expect(footage?.rect).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
      const scrim = showcase?.elements.find(
        (element) => element.type === 'box' && element.role === 'scrim',
      );
      expect(scrim?.rect.y).toBe(band === 'top' ? 0 : 1080 - (scrim?.rect.height ?? 0));
      const caption = showcase?.elements.find((element) => element.type === 'text');
      expect(caption?.type === 'text' && !caption.pill && caption.align === 'left').toBe(true);
      expect(caption?.type === 'text' && caption.background).toBe(SCRIM_INK);
      const safe = safeRect('16:9');
      if (band === 'top') {
        expect(caption?.rect.y).toBe(safe.y);
      } else {
        expect((caption?.rect.y ?? 0) + (caption?.rect.height ?? 0)).toBe(safe.y + safe.height);
      }
      expect(checkLayout(layout)).toEqual([]);
    }
  });

  it('keeps 9:16 framed: footage in a card with the caption below', () => {
    const layout = layoutFor(bleed('bottom', '9:16'));
    const showcase = layout.scenes.find((scene) => scene.kind === 'showcase');
    const footage = showcase?.elements.find((element) => element.type === 'box');
    expect(footage?.rect.width).toBeLessThan(1080);
    expect(checkLayout(layout)).toEqual([]);
  });
});
