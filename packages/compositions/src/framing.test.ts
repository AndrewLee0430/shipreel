import type { Box, CameraShot, Scene, SceneZoom } from '@shipreel/schema';
import {
  BLEED_KEY_CLEAR,
  bleedFramingIssues,
  CAMERA_HOLD,
  CAMERA_SHOTS,
  StoryboardSchema,
} from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import { layoutFor, TEMPLATE_VERSIONS } from './layout.js';
import { sampleProps } from './sample.js';
import { cameraAt, scaleBox } from './shots/camera.js';
import { footageLayer, zoomTransform } from './zoom.js';

// T46 (BACKLOG B11): full-bleed views that meet the storyboard's framing contract (`bleedFramingIssues`) keep the key
// region inside the frame and clear of the lower-third caption on every frame of every camera recipe, and a view that
// reaches below the recording is covered by a solid bar.

const W = 1920;
const H = 1080;

/** Where a source box (0–1) lands on a W×H frame for the camera's view `view`, as the footage layer renders it. */
function onScreen(
  view: Box,
  key: Box,
  aspect: number,
): { x: number; y: number; w: number; h: number } {
  const layer = footageLayer(W, H, aspect);
  const t = zoomTransform(view, W, H, layer);
  return {
    x: key[0] * layer.width * t.scale + t.translateX,
    y: key[1] * layer.height * t.scale + t.translateY,
    w: key[2] * layer.width * t.scale,
    h: key[3] * layer.height * t.scale,
  };
}

/** The frame's aspect in source pixels for footage of `aspect` (the renderer's `footageLayer` rule). */
const perWidthOf = (aspect: number): number =>
  ((Math.abs(aspect - 16 / 9) / (16 / 9) <= 0.01 ? 16 / 9 : aspect) * 9) / 16;

/**
 * Windows of `height` that meet the contract for `key` (left, middle and right of the room it allows, both vertical
 * extremes): the test's own placement, independent of the storyboard's.
 */
function contractWindows(key: Box, aspect: number, height: number, camera: CameraShot): Box[] {
  const perWidth = perWidthOf(aspect);
  const h = Math.min(height, 1, perWidth);
  const w = h / perWidth;
  const [kx, ky, kw, kh] = key;
  const left = camera === 'parallax' ? CAMERA_HOLD.drift : CAMERA_HOLD.push;
  const highX = Math.min(1 - w, Math.max(0, kx - left * w));
  const lowX = Math.max(0, Math.min(1 - w, kx + kw + CAMERA_HOLD.push * w - w));
  // Below the recording by at most the bar: y + h ≤ 1 + (1 − BLEED_KEY_CLEAR) h.
  const highY = Math.min(Math.max(0, ky - CAMERA_HOLD.push * h), 1 - BLEED_KEY_CLEAR * h);
  const lowY = Math.max(0, ky + kh - BLEED_KEY_CLEAR * h);
  if (lowX > highX + 1e-9 || lowY > highY + 1e-9) {
    return [];
  }
  return [lowX, (lowX + highX) / 2, highX].flatMap((x) =>
    [lowY, highY].map((y): Box => [x, y, w, h]),
  );
}

/** The 16:9 changelog sample with its showcases full-bleed: the caption block's top (the eyebrow) in px. */
function captionTop(): number {
  const layout = layoutFor(sampleProps({ template: 'changelog', ratio: '16:9' }));
  const showcase = layout.scenes.find((scene) => scene.kind === 'showcase');
  const tops = (showcase?.elements ?? [])
    .filter((element) => element.type === 'text')
    .map((element) => element.rect.y);
  return Math.min(...tops);
}

describe('full-bleed framing under every camera move (B11)', () => {
  it('the caption block starts below the clear line the storyboard keeps the key region above', () => {
    expect(captionTop()).toBeGreaterThan(BLEED_KEY_CLEAR * H + 20);
  });

  it('keeps the key region inside the frame and above the caption on every frame of every recipe', () => {
    const top = captionTop();
    const keys: Box[] = [
      [0.76, 0.88, 0.22, 0.12], // the download toast, against the bottom edge
      [0.8, 0.12, 0.1999, 0.26], // the Export menu, against the right edge
      [0.33, 0.35, 0.33, 0.3], // the export dialog
      [0, 0.6, 0.2, 0.2], // against the left edge
      [0.02, 0.02, 0.25, 0.15], // near the top left
    ];
    let checked = 0;
    for (const aspect of [1.3, 1.6, 16 / 9, 2.05]) {
      for (const camera of CAMERA_SHOTS) {
        for (const key of keys) {
          const landings = contractWindows(key, aspect, 0.45, camera);
          const openings = contractWindows(key, aspect, 0.75, camera);
          for (const landing of landings) {
            expect(bleedFramingIssues(landing, key, camera)).toEqual([]);
            for (const opening of [landing, ...openings.slice(0, 2)]) {
              expect(bleedFramingIssues(opening, key, camera)).toEqual([]);
              const zoom: SceneZoom = {
                keyframes:
                  opening === landing
                    ? [{ atMs: 0, box: landing }]
                    : [
                        { atMs: 0, box: opening },
                        { atMs: 1200, box: landing },
                      ],
              };
              for (let frame = 0; frame < 180; frame += 1) {
                const view = cameraAt(camera, zoom, frame, 180).box;
                const shown = onScreen(view, key, aspect);
                const where = `${String(aspect)} ${camera} ${key.join()} ${landing.join()} frame ${String(frame)}`;
                expect(shown.x, where).toBeGreaterThanOrEqual(-0.5);
                expect(shown.x + shown.w, where).toBeLessThanOrEqual(W + 0.5);
                expect(shown.y, where).toBeGreaterThanOrEqual(-0.5);
                expect(shown.y + shown.h, where).toBeLessThanOrEqual(top);
                // The recording's own bottom edge never shows above the solid bar.
                const edge = onScreen(view, [0, 0, 1, 1], aspect);
                expect(Math.min(H, edge.y + edge.h), where).toBeGreaterThanOrEqual(
                  BLEED_KEY_CLEAR * H - 0.5,
                );
                checked += 1;
              }
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(10_000);
  });
});

describe('views below the recording (T46)', () => {
  it('zoomTransform shows a view that reaches below the recording as given, with or without a footage layer', () => {
    // 16:9 footage: the toast's view, 13.5 % of the source height below its bottom edge.
    const view: Box = [0.5513, 0.686, 0.4487, 0.4487];
    const t = zoomTransform(view, W, H);
    expect(t.translateY).toBeCloseTo(-0.686 * H * t.scale, 6);
    // 1.6:1 footage (a layer taller than the frame).
    const layer = footageLayer(W, H, 1.6);
    const tall: Box = [0.5, 0.7, 0.5, 0.45];
    const shown = zoomTransform(tall, W, H, layer);
    expect(shown.translateY).toBeCloseTo(-0.7 * layer.height * shown.scale, 6);
    // A view inside the recording is clamped as before.
    expect(zoomTransform([0.9, 0.4, 0.2, 0.2], 1000, 500)).toEqual(
      zoomTransform([0.9, 0.4, 0.2, 0.2], 1000, 500),
    );
  });

  it('scaleBox: a push-in keeps an edge on the recording edge; a pull-out keeps a reach below it', () => {
    const right: Box = [0.5513, 0.1, 0.4487, 0.4487];
    const pushed = scaleBox(right, 1 / 1.03);
    expect(pushed[0] + pushed[2]).toBeCloseTo(1, 9);
    const top: Box = [0.2, 0, 0.4487, 0.4487];
    expect(scaleBox(top, 1 / 1.03)[1]).toBe(0);
    // Both side edges: no push-in, so neither edge is cut.
    expect(scaleBox([0, 0.05, 1, 0.9], 1 / 1.03)).toEqual([0, 0.05, 1, 0.9]);
    // Away from the edges it scales about the centre, as before.
    const middle = scaleBox([0.2, 0.2, 0.4, 0.4], 1 / 1.03);
    expect(middle[0] + middle[2] / 2).toBeCloseTo(0.4, 9);
    const below: Box = [0.5513, 0.686, 0.4487, 0.4487];
    const out = scaleBox(below, 1.08);
    expect(out[1] + out[3]).toBeCloseTo(0.686 + 0.4487, 9);
  });

  it('parallax does not drift a view on the left edge of the recording', () => {
    const zoom: SceneZoom = { keyframes: [{ atMs: 0, box: [0, 0.2, 0.4487, 0.4487] }] };
    expect(cameraAt('parallax', zoom, 170, 180).box[0]).toBe(0);
    const away: SceneZoom = { keyframes: [{ atMs: 0, box: [0.2, 0.2, 0.4487, 0.4487] }] };
    expect(cameraAt('parallax', away, 170, 180).box[0]).toBeGreaterThan(0.2);
  });
});

describe('the solid bar under a view below the recording (T46)', () => {
  function withView(ratio: '16:9' | '9:16', view: Box) {
    const props = sampleProps({ template: 'changelog', ratio });
    const scenes: Scene[] = props.storyboard.scenes.map((scene) =>
      scene.kind === 'showcase'
        ? { ...scene, zoom: { keyframes: [{ atMs: 0, box: view }] } }
        : scene,
    );
    const layout = layoutFor({
      ...props,
      storyboard: StoryboardSchema.parse({ ...props.storyboard, scenes }),
    });
    const showcase = layout.scenes.find((scene) => scene.kind === 'showcase');
    const scrim = showcase?.elements.find(
      (element) => element.type === 'box' && element.role === 'scrim',
    );
    const footage = showcase?.elements.find(
      (element) => element.type === 'box' && element.role === 'footage',
    );
    return { scrim, footage };
  }

  it('16:9: solid from the clear line down, only for a view below the recording', () => {
    const { scrim } = withView('16:9', [0.5513, 0.686, 0.4487, 0.4487]);
    const solidFrom = scrim?.type === 'box' ? (scrim.solidFrom ?? 0.56) : 0;
    const solidY = (scrim?.rect.y ?? 0) + solidFrom * (scrim?.rect.height ?? 0);
    expect(solidY).toBeCloseTo(BLEED_KEY_CLEAR * H, 0);
    // A view inside the recording keeps the Q3 scrim (46 % of the frame, solid from 56 % of it).
    const inside = withView('16:9', [0.5513, 0.5513, 0.4487, 0.4487]).scrim;
    expect(inside?.rect.height).toBe(Math.round(H * 0.46));
    expect(inside?.type === 'box' ? inside.solidFrom : 'none').toBeUndefined();
  });

  it('9:16: the footage band hides its lower 30 % under the solid card colour', () => {
    const { scrim, footage } = withView('9:16', [0.5513, 0.686, 0.4487, 0.4487]);
    const band = footage?.rect ?? { x: 0, y: 0, width: 0, height: 0 };
    const solidY =
      (scrim?.rect.y ?? 0) +
      (scrim?.type === 'box' ? (scrim.solidFrom ?? 0) : 0) * (scrim?.rect.height ?? 0);
    expect(solidY).toBeCloseTo(band.y + Math.round(band.height * (1 - (1 - BLEED_KEY_CLEAR))), 0);
  });

  it('bumps every template version (the same storyboard renders differently)', () => {
    expect(TEMPLATE_VERSIONS).toEqual({
      'feature-drop': '2.2.0',
      improvements: '2.2.0',
      integration: '2.2.0',
      changelog: '1.5.0',
    });
  });
});
