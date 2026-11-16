import type {
  Brief,
  BriefFlag,
  LaunchAngles,
  Locale,
  MusicAlignment,
  OutputFlag,
  Storyboard,
} from '@shipreel/schema';
import { VIDEO_FPS } from '@shipreel/schema';

// Human-readable summaries of the brief and storyboard for the confirm prompts (PRD §2 principle 3).

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

export function flagLines(flags: readonly (BriefFlag | OutputFlag)[]): string[] {
  return flags.map((flag) => {
    const where = 'output' in flag ? `${flag.output} ${flag.field}` : flag.field;
    return `  ! [${flag.reason}] ${where}: ${flag.text}`;
  });
}

export function briefLines(brief: Brief): string[] {
  const lines = [
    'Brief',
    `  Claim:     ${brief.claim}`,
    `  Audience:  ${brief.audience}${brief.audienceNote === undefined ? '' : ` (${brief.audienceNote})`}`,
  ];
  if (brief.proofMoment !== undefined) {
    lines.push(
      `  Proof:     ${brief.proofMoment.assetId} at ${seconds(brief.proofMoment.atMs)}: ${brief.proofMoment.reason}`,
    );
  }
  lines.push(
    `  CTA:       ${brief.cta.label}${brief.cta.url === undefined ? '' : ` → ${brief.cta.url}`}`,
  );
  for (const [platform, hooks] of Object.entries(brief.hooks)) {
    hooks.options.forEach((hook, index) => {
      const mark = (hooks.chosen ?? 0) === index ? '*' : ' ';
      lines.push(`  Hook ${platform.padEnd(9)}${mark} ${hook}`);
    });
  }
  lines.push(
    `  Facts:     ${brief.userProvidedFacts.length === 0 ? '(none)' : brief.userProvidedFacts.join(' | ')}`,
  );
  lines.push(brief.flags.length === 0 ? '  Flags:     none' : '  Flags:');
  lines.push(...flagLines(brief.flags));
  return lines;
}

/** The Launch angles report (PRD v1.8 F-4 Research mode). */
export function anglesLines(report: LaunchAngles): string[] {
  const lines = ['Launch angles', `  Audience:  ${report.audience.kind}: ${report.audience.note}`];
  for (const competitor of report.competitorPhrases) {
    lines.push(
      `  Avoid (${competitor.url}): ${competitor.phrases.join(' | ') || '(nothing captured)'}`,
    );
  }
  report.angles.forEach((angle, index) => {
    lines.push(
      `  Angle ${String(index + 1)}: ${angle.claim}`,
      `    Hook:     ${angle.hook}`,
      `    Tone:     ${angle.tone} · ratios ${angle.suggestedRatios.join(', ')}`,
      ...angle.evidence.map((line) => `    Evidence: "${line}"`),
    );
  });
  if (report.blocked.length > 0) {
    lines.push(`  Blocked:   ${report.blocked.join(', ')}`);
  }
  lines.push(report.flags.length === 0 ? '  Flags:     none' : '  Flags:');
  lines.push(...flagLines(report.flags));
  return lines;
}

/** The music the storyboard picked and where its drop lands (PRD F-9 v1.7). */
export function renderAudioLines(
  track: { readonly id: string; readonly title: string; readonly author: string } | undefined,
  placement: MusicAlignment | undefined,
  times: { readonly claimStartMs: number; readonly videoMs: number },
  click: string | undefined,
): string[] {
  if (track === undefined) {
    return ['  Music: none (silent video)'];
  }
  const where =
    placement === undefined
      ? 'too short for this video, skipped'
      : placement.dropMs === undefined
        ? `from its start (no drop lands on the claim at ${seconds(times.claimStartMs)})`
        : `from ${seconds(placement.offsetMs)}; its drop at ${seconds(placement.dropMs)} lands on the claim at ${seconds(times.claimStartMs)}`;
  return [
    `  Music: "${track.title}" by ${track.author} (CC0, ${track.id}), ${where}; click on showcase cuts: ${click ?? 'none'}; mixed to -14 LUFS`,
  ];
}

export function storyboardLines(storyboard: Storyboard, locales: readonly Locale[]): string[] {
  const totalFrames = storyboard.scenes.reduce((sum, scene) => sum + scene.durationFrames, 0);
  const lines = [
    `Storyboard (${storyboard.templateId} ${storyboard.templateVersion}, ${seconds((totalFrames / VIDEO_FPS) * 1000)})`,
  ];
  storyboard.scenes.forEach((scene, index) => {
    const footage =
      scene.source === undefined
        ? ''
        : ` · ${scene.source.assetId} ${seconds(scene.source.startMs)}–${seconds(scene.source.endMs)}` +
          (scene.zoom === undefined ? '' : `, zoom ${String(scene.zoom.keyframes.length)} keys`) +
          (scene.masks === undefined || scene.masks.length === 0
            ? ''
            : `, ${String(scene.masks.length)} mask(s)`);
    lines.push(
      `  ${String(index + 1)}. ${scene.kind.padEnd(9)} ${seconds((scene.durationFrames / VIDEO_FPS) * 1000).padStart(6)}${footage}`,
    );
    if (scene.still !== undefined || scene.shot !== undefined) {
      const shot = scene.shot;
      const parts = [
        ...(scene.still === undefined ? [] : [`still ${seconds(scene.still.atMs)}`]),
        ...(shot === undefined
          ? []
          : [
              `in ${shot.transition}`,
              `entrance ${shot.entrance}`,
              `text ${shot.text}`,
              ...(shot.camera === undefined ? [] : [`camera ${shot.camera}`]),
              ...(shot.framing === undefined
                ? []
                : [
                    shot.captionBand === undefined
                      ? shot.framing
                      : `${shot.framing} (caption ${shot.captionBand})`,
                  ]),
            ]),
      ];
      lines.push(`       ${parts.join(' · ')}`);
    }
    for (const locale of locales) {
      lines.push(`       ${locale}: ${scene.captions[locale] ?? '(missing)'}`);
    }
  });
  return lines;
}
