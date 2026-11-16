import type { CarouselPageProps, CompositionProps, Scene, TransitionShot } from '@shipreel/schema';
import type { ReactNode } from 'react';
import {
  AbsoluteFill,
  Html5Audio,
  interpolate,
  Sequence,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';

import { momentPage, planCarousel } from '../carousel.js';
import {
  carouselPageLayout,
  imageCardLayout,
  layoutContext,
  layoutFor,
  templateName,
  watermarkElement,
} from '../layout.js';
import type { SceneLayout, TemplateName } from '../layout.js';
import { transitionFramesInto } from '../motion.js';
import {
  FLASH_FRAMES,
  flashOpacity,
  incomingAt,
  outgoingAt,
  overlayAt,
  sweepX,
  TRANSITION_FRAMES,
} from '../shots/transitions.js';
import type { Theme } from '../theme.js';
import { msToFrames, musicFadeOutMs, totalFrames } from '../timeline.js';
import { motion, TextBox } from './elements.js';
import { FontGate } from './fonts.js';
import { SceneView } from './scene.js';

// The four registered compositions: video, carousel page, image card and the watermark overlay used by
// ffmpeg outputs (GIF, silent MP4). Props are Storyboard + BrandKit + OutputSpec + asset manifest.

function allTexts(layout: ReturnType<typeof layoutFor>): string[] {
  return layout.scenes.flatMap((scene) =>
    scene.elements.flatMap((element) => (element.type === 'text' ? [element.text] : [])),
  );
}

/**
 * Preview-only music (Remotion Player). Rendered videos are silent; the ffmpeg mix adds their audio (ADR 22). The
 * fade matches the mix: cubic, over the last `fadeFrames` (the CTA scene, Q2).
 */
function Music({
  src,
  durationInFrames,
  fadeFrames,
}: {
  src: string;
  durationInFrames: number;
  fadeFrames: number;
}) {
  return (
    <Html5Audio
      src={src}
      volume={(frame) =>
        0.6 *
        interpolate(frame, [durationInFrames - fadeFrames, durationInFrames], [1, 0], {
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        }) **
          3
      }
    />
  );
}

const transitionOf = (scene: Scene | undefined): TransitionShot => scene?.shot?.transition ?? 'cut';

/** Frames the transition into `scene` lasts (varied scenes play it faster, Q2); shared with `scene-times.ts`. */
const transitionFramesOf = transitionFramesInto;

/** How much faster than its recipe the transition into `scene` runs: 1 for every scene but the varied ones. */
const transitionPace = (scene: Scene | undefined): number => {
  const length = transitionFramesOf(scene);
  return length === 0 ? 1 : TRANSITION_FRAMES[transitionOf(scene)] / length;
};

/**
 * One scene inside its sequence, with the transition into it (its first frames) and the transition out of it
 * (the frames it keeps rendering under or over the next scene).
 */
function SceneSlot({
  sceneLayout,
  scene,
  next,
  props,
  template,
  theme,
  width,
  height,
}: {
  sceneLayout: SceneLayout;
  scene: Scene;
  next: Scene | undefined;
  props: CompositionProps;
  template: TemplateName;
  theme: Theme;
  width: number;
  height: number;
}) {
  const frame = useCurrentFrame();
  const size = { width, height };
  const view = (
    <SceneView
      layout={sceneLayout}
      scene={scene}
      props={props}
      template={template}
      theme={theme}
      width={width}
      height={height}
    />
  );
  const into = transitionOf(scene);
  const outOf = transitionOf(next);
  const after = frame - sceneLayout.durationInFrames;
  // Recipe time: a varied scene's transition runs the same curve in fewer frames.
  const intoFrame = frame * transitionPace(scene);
  if (after >= 0) {
    const out = outgoingAt(outOf, after * transitionPace(next), size);
    if (out.doors !== undefined) {
      const half = (side: 'left' | 'right', transform: string): ReactNode => (
        <AbsoluteFill
          style={{
            clipPath: side === 'left' ? 'inset(0 50% 0 0)' : 'inset(0 0 0 50%)',
            transform,
          }}
        >
          {view}
        </AbsoluteFill>
      );
      return (
        <AbsoluteFill style={{ zIndex: 2 }}>
          {half('left', out.doors.left)}
          {half('right', out.doors.right)}
          <div
            style={{
              position: 'absolute',
              left: width / 2 - 1,
              top: 0,
              width: 2,
              height,
              background: theme.accent,
              transform: `scaleY(${out.doors.crack.toFixed(3)})`,
              opacity: out.doors.crack,
            }}
          />
        </AbsoluteFill>
      );
    }
    return (
      <AbsoluteFill style={motion(out.style)}>
        {view}
        {out.dim === undefined ? null : (
          <AbsoluteFill style={{ background: '#000000', opacity: out.dim }} />
        )}
      </AbsoluteFill>
    );
  }
  const incoming = incomingAt(into, intoFrame, size);
  return (
    <AbsoluteFill style={motion(incoming)}>
      {view}
      {into === 'diagonal-wipe' && intoFrame < TRANSITION_FRAMES['diagonal-wipe'] ? (
        <div
          style={{
            position: 'absolute',
            left: sweepX(intoFrame / TRANSITION_FRAMES['diagonal-wipe'], size) - 2,
            top: -height * 0.05,
            width: 4,
            height: height * 1.1,
            background: theme.brand,
            transformOrigin: '50% 100%',
            transform: 'rotate(15deg)',
          }}
        />
      ) : null}
    </AbsoluteFill>
  );
}

/** The sweep's soft dark foreground or the warm light leak, above both scenes, in recipe time (`pace`). */
function TransitionOverlayView({
  id,
  pace,
  theme,
}: {
  id: TransitionShot;
  pace: number;
  theme: Theme;
}) {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const overlay = overlayAt(id, frame * pace, { width, height });
  if (overlay === undefined) {
    return null;
  }
  if (overlay.kind === 'sweep') {
    const edge = ((overlay.soft / overlay.width) * 100).toFixed(2);
    return (
      <AbsoluteFill>
        <div
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: overlay.width,
            height,
            transform: `translateX(${overlay.x.toFixed(1)}px)`,
            background: `linear-gradient(90deg, transparent 0%, ${theme.deep} ${edge}%, ${theme.deep} ${(100 - Number(edge)).toFixed(2)}%, transparent 100%)`,
          }}
        />
      </AbsoluteFill>
    );
  }
  // Three warm blobs stretched along the diagonal (shotcraft light-leak-burn colours), then a warm wash that hides
  // the cut at the peak.
  return (
    <AbsoluteFill style={{ pointerEvents: 'none' }}>
      <AbsoluteFill
        style={{
          opacity: overlay.intensity,
          mixBlendMode: 'screen',
          transform: `translate(${overlay.dx.toFixed(1)}px, ${overlay.dy.toFixed(1)}px) rotate(-34deg) scale(1.35, 1)`,
          background:
            'radial-gradient(ellipse at 50% 50%, rgba(255,179,71,0.95) 0%, rgba(255,179,71,0) 32%), radial-gradient(ellipse at 44% 52%, rgba(255,90,31,0.85) 0%, rgba(255,90,31,0) 48%), radial-gradient(ellipse at 38% 55%, rgba(194,49,26,0.7) 0%, rgba(194,49,26,0) 66%)',
        }}
      />
      <AbsoluteFill style={{ opacity: 0.96 * overlay.intensity ** 3, background: '#fff1dc' }} />
    </AbsoluteFill>
  );
}

function FlashBloom() {
  const frame = useCurrentFrame();
  return (
    <AbsoluteFill
      style={{
        opacity: flashOpacity(frame),
        background:
          'radial-gradient(ellipse at 50% 45%, rgba(255,248,235,0.98), rgba(255,244,224,0.55) 55%, rgba(255,244,224,0) 80%)',
      }}
    />
  );
}

export function VideoComposition(props: CompositionProps) {
  const { width, height } = useVideoConfig();
  const layout = layoutFor(props);
  const context = layoutContext(props, layout.ratio);
  const scenes = props.storyboard.scenes;
  return (
    <FontGate texts={allTexts(layout)}>
      <AbsoluteFill style={{ background: context.theme.surface }}>
        {layout.scenes.map((sceneLayout, index) => {
          const scene = scenes[index];
          const next = scenes[index + 1];
          if (scene === undefined) {
            return null;
          }
          const overlap = next === undefined ? 0 : transitionFramesOf(next);
          return (
            <Sequence
              key={scene.id}
              from={sceneLayout.from}
              durationInFrames={sceneLayout.durationInFrames + overlap}
              name={`${scene.kind}:${scene.id}`}
            >
              <SceneSlot
                sceneLayout={sceneLayout}
                scene={scene}
                next={next}
                props={props}
                template={context.template}
                theme={context.theme}
                width={width}
                height={height}
              />
            </Sequence>
          );
        })}
        {layout.scenes.map((sceneLayout, index) =>
          index > 0 && transitionOf(scenes[index]) === 'flash' ? (
            <Sequence
              key={`flash-${sceneLayout.sceneId}`}
              from={Math.max(0, sceneLayout.from - FLASH_FRAMES / 2)}
              durationInFrames={FLASH_FRAMES}
              name="flash"
            >
              <FlashBloom />
            </Sequence>
          ) : null,
        )}
        {layout.scenes.map((sceneLayout, index) => {
          const scene = scenes[index];
          const id = transitionOf(scene);
          return index > 0 && (id === 'sweep-cut' || id === 'light-leak') ? (
            <Sequence
              key={`overlay-${sceneLayout.sceneId}`}
              from={sceneLayout.from}
              durationInFrames={transitionFramesOf(scene)}
              name={id}
            >
              <TransitionOverlayView id={id} pace={transitionPace(scene)} theme={context.theme} />
            </Sequence>
          ) : null;
        })}
        {props.music === undefined ? null : (
          <Music
            src={props.music.src}
            durationInFrames={totalFrames(props.storyboard)}
            fadeFrames={msToFrames(musicFadeOutMs(props.storyboard))}
          />
        )}
      </AbsoluteFill>
    </FontGate>
  );
}

export function CarouselPageComposition({ composition, page }: CarouselPageProps) {
  const { width, height } = useVideoConfig();
  const pages = planCarousel(composition.storyboard);
  const plan = pages[page];
  if (plan === undefined) {
    throw new Error(`Carousel page ${String(page)} does not exist (${String(pages.length)} pages)`);
  }
  const layout = carouselPageLayout(composition, plan);
  const context = layoutContext(composition, '4:5');
  const sceneLayout = layout.scenes[0];
  if (sceneLayout === undefined) {
    throw new Error('empty carousel layout');
  }
  return (
    <FontGate texts={allTexts(layout)}>
      <SceneView
        layout={sceneLayout}
        scene={plan.scene}
        props={composition}
        template={templateName(composition.storyboard.templateId)}
        theme={context.theme}
        width={width}
        height={height}
        still={layout.footage === undefined ? {} : { footage: layout.footage }}
      />
    </FontGate>
  );
}

export function ImageCardComposition(props: CompositionProps) {
  const { width, height } = useVideoConfig();
  const scene = props.storyboard.scenes.find(
    (candidate) => candidate.kind === 'showcase' && candidate.source !== undefined,
  );
  if (scene === undefined) {
    throw new Error('An image card needs a footage scene');
  }
  const proof = momentPage(scene);
  const layout = imageCardLayout(props, {
    scene,
    sourceMs: proof.sourceMs ?? 0,
    ...(proof.spotlight === undefined ? {} : { spotlight: proof.spotlight }),
  });
  const context = layoutContext(props, layout.ratio);
  const sceneLayout = layout.scenes[0];
  if (sceneLayout === undefined) {
    throw new Error('empty image card layout');
  }
  return (
    <FontGate texts={allTexts(layout)}>
      <SceneView
        layout={sceneLayout}
        scene={scene}
        props={props}
        template={context.template}
        theme={context.theme}
        width={width}
        height={height}
        still={layout.footage === undefined ? {} : { footage: layout.footage }}
      />
    </FontGate>
  );
}

/** Transparent watermark pill, overlaid on GIF and silent MP4 by ffmpeg for the free plan. */
export function WatermarkComposition() {
  const element = watermarkElement('16:9');
  const local = {
    ...element,
    rect: { x: 0, y: 0, width: element.rect.width, height: element.rect.height },
  };
  return (
    <FontGate texts={[element.text]}>
      <AbsoluteFill style={{ background: 'transparent' }}>
        <TextBox
          element={local}
          fontFamily='"Inter", "Noto Sans TC", sans-serif'
          radius={32}
          animate={false}
        />
      </AbsoluteFill>
    </FontGate>
  );
}

export const WATERMARK_SIZE = { width: 440, height: 64 } as const;
