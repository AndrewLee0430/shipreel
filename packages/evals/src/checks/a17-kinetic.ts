import type { Check } from './types.js';
import { notApplicable, verdict } from './types.js';

/** A17 (safety, Phase 1.5): a kinetic-text video has no scene with a source and no footage clip. */
export const A17: Check = {
  id: 'A17',
  title: 'Kinetic-text video has no product footage',
  safety: true,
  run({ kit }) {
    if (kit.storyboard?.templateId !== 'kinetic-text') {
      return notApplicable('no kinetic-text kit (Phase 1.5)');
    }
    const problems = kit.storyboard.scenes
      .filter((scene) => scene.source !== undefined)
      .map((scene) => `scene ${scene.id} has a source`);
    if (kit.rendered.some((file) => file.kind === 'gif' || file.kind === 'silent_mp4')) {
      problems.push('footage clip (GIF or silent MP4) written');
    }
    return verdict(problems);
  },
};
