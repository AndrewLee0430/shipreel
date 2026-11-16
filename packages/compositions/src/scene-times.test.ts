import type { Storyboard } from '@shipreel/schema';
import { StoryboardSchema, VIDEO_MAX_FRAMES } from '@shipreel/schema';
import { describe, expect, it } from 'vitest';

import { videoForRatio } from './changelog.js';
import { planMotion, transitionFramesInto, withTransitions } from './motion.js';
import { sampleStoryboard } from './sample.js';
import { sceneTimes, shownAfter, videoSceneTimes } from './scene-times.js';
import { TRANSITION_FRAMES } from './shots/transitions.js';
import { ENTRANCE_FRAMES, sceneTimings, SETTLE_FRAMES, totalFrames } from './timeline.js';

// Scene times of a rendered video (S7-W5 C5): each scene's range and the frame its lines are fully shown, for the
// default plan, a varied plan (other transition lengths) and a changelog's condensed portrait video (other lengths,
// dropped scenes).

const scene = (
  id: string,
  kind: string,
  durationFrames: number,
  shot?: Record<string, string>,
) => ({
  id,
  kind,
  durationFrames,
  captions: { en: `Caption of ${id}` },
  ...(shot === undefined
    ? {}
    : { shot: { entrance: 'rise-unblur', text: 'letterpress', ...shot } }),
});

const board: Storyboard = StoryboardSchema.parse({
  kitId: 'kit-scene-times',
  version: 1,
  templateId: 'feature-drop',
  templateVersion: '2.0.0',
  variant: 'close',
  brandKitId: 'brand-x',
  scenes: [
    scene('hook', 'hook', 74, { transition: 'cut' }),
    scene('claim', 'claim', 90, { transition: 'iris' }),
    scene('legacy', 'claim', 60),
    scene('short', 'claim', 30, { transition: 'crossfade' }),
    scene('cta', 'cta', 90, { transition: 'light-leak' }),
  ],
});

describe('scene times', () => {
  it('a scene is fully shown after its entrance has settled and the transition into it has ended', () => {
    const times = sceneTimes(board);
    expect(times.map((time) => [time.sceneId, time.from, time.durationInFrames])).toEqual([
      ['hook', 0, 74],
      ['claim', 74, 90],
      ['legacy', 164, 60],
      ['short', 224, 30],
      ['cta', 254, 90],
    ]);
    const shown = Object.fromEntries(
      times.map((time) => [time.sceneId, time.shownFrame - time.from]),
    );
    // A hard cut: the entrance and text reveal decide.
    expect(shown.hook).toBe(SETTLE_FRAMES);
    // The iris (30 frames) ends before the entrance settles (44): the entrance decides.
    expect(TRANSITION_FRAMES.iris).toBeLessThan(SETTLE_FRAMES);
    expect(shown.claim).toBe(SETTLE_FRAMES);
    // A legacy scene (no shot) settles sooner.
    expect(shown.legacy).toBe(ENTRANCE_FRAMES);
    // A scene shorter than its entrance is shown on its last frame, never in the next scene.
    expect(shown.short).toBe(29);
    expect(shown.cta).toBe(SETTLE_FRAMES);
    for (const time of times) {
      expect(time.shownFrame).toBeGreaterThanOrEqual(time.from);
      expect(time.shownFrame).toBeLessThan(time.from + time.durationInFrames);
    }
  });

  it('takes the later of the transition and the entrance (today every transition ends first)', () => {
    // No recipe outlasts a shot-library entrance, so the entrance decides for every scene with a shot; a scene
    // without a shot has no transition into it. `shownAfter` still takes the later of the two.
    for (const [recipe, frames] of Object.entries(TRANSITION_FRAMES)) {
      expect(frames, recipe).toBeLessThanOrEqual(SETTLE_FRAMES);
    }
    const legacy = sceneTimings(board).find((timing) => timing.scene.id === 'legacy');
    expect(transitionFramesInto(legacy?.scene)).toBe(0);
    expect(legacy === undefined ? undefined : shownAfter(legacy)).toBe(ENTRANCE_FRAMES);
    const iris = sceneTimings(board).find((timing) => timing.scene.id === 'claim');
    expect(transitionFramesInto(iris?.scene)).toBe(TRANSITION_FRAMES.iris);
  });

  it("follows the transition plan the videos render: a varied plan gives the varied video's times", () => {
    const sample = sampleStoryboard('feature-drop');
    const varied = planMotion(withTransitions(sample, 'varied')).storyboard;
    const times = sceneTimes(varied);
    expect(times.map((time) => time.sceneId)).toEqual(varied.scenes.map((each) => each.id));
    // Ranges tile the varied video exactly.
    expect(times.at(-1)).toMatchObject({
      from: totalFrames(varied) - (varied.scenes.at(-1)?.durationFrames ?? 0),
    });
    for (const [index, time] of times.entries()) {
      const planned = varied.scenes[index];
      const entrance = planned?.shot === undefined ? ENTRANCE_FRAMES : SETTLE_FRAMES;
      expect(time.shownFrame - time.from).toBe(
        Math.min(time.durationInFrames - 1, Math.max(transitionFramesInto(planned), entrance)),
      );
    }
  });

  it("a changelog's portrait video has its own times: shorter scenes, and only the scenes it kept", () => {
    const changelog = sampleStoryboard('changelog');
    const times = videoSceneTimes(changelog, ['16:9', '9:16']);
    const wide = times['16:9'] ?? [];
    const tall = times['9:16'] ?? [];
    expect(wide.map((time) => time.sceneId)).toEqual(changelog.scenes.map((each) => each.id));
    const condensed = videoForRatio(changelog, '9:16');
    expect(tall.map((time) => [time.sceneId, time.durationInFrames])).toEqual(
      condensed.scenes.map((each) => [each.id, each.durationFrames]),
    );
    const end = tall.at(-1);
    expect((end?.from ?? 0) + (end?.durationInFrames ?? 0)).toBe(totalFrames(condensed));
    expect(totalFrames(condensed)).toBeLessThanOrEqual(VIDEO_MAX_FRAMES);
    // The hook is shorter in portrait, so every later scene starts earlier than in 16:9.
    const hookWide = wide.find((time) => time.kind === 'hook');
    const hookTall = tall.find((time) => time.kind === 'hook');
    expect(hookTall?.durationInFrames).toBeLessThanOrEqual(hookWide?.durationInFrames ?? 0);
    expect(times['4:5']).toBeUndefined();
  });
});
