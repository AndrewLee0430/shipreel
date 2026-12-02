import type { CompositionProps, Scene } from '@shipreel/schema';
import type { CSSProperties } from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';

import type { SceneLayout, StillFootage, TemplateName, TextElement } from '../layout.js';
import { revealsShotText } from '../layout.js';
import { pushZoom } from '../motion.js';
import { cameraAt } from '../shots/camera.js';
import { entranceAt } from '../shots/entrances.js';
import { SHAPE_REVEALS } from '../shots/transitions.js';
import type { Theme } from '../theme.js';
import { logoPlate } from '../theme.js';
import { Footage, FootageStill, LogoBox, TextBox } from './elements.js';

// One scene (or still) drawn from its layout, with a per-template decoration kept at the frame edges so it
// never sits behind text (contrast stays as checked by EVALS A06). The scene's shot picks (Scene.shot) drive the
// entrance of its hero element, the text reveal, the camera move and the frame-drop bands.

function Decoration({
  template,
  kind,
  theme,
  width,
  height,
}: {
  template: TemplateName;
  kind: Scene['kind'];
  theme: Theme;
  width: number;
  height: number;
}) {
  if (template === 'changelog') {
    // Cards: a soft accent glow in two corners, away from the text (the benchmark's lit dark cards).
    return kind === 'showcase' ? null : (
      <>
        <div
          style={{
            position: 'absolute',
            right: -width * 0.25,
            top: -height * 0.45,
            width: width * 0.75,
            height: height * 1.1,
            background: `radial-gradient(closest-side, ${theme.accent}59, ${theme.accent}00)`,
          }}
        />
        <div
          style={{
            position: 'absolute',
            left: -width * 0.3,
            bottom: -height * 0.6,
            width: width * 0.7,
            height: height,
            background: `radial-gradient(closest-side, ${theme.brand}66, ${theme.brand}00)`,
          }}
        />
      </>
    );
  }
  if (kind === 'showcase') {
    return template === 'improvements' ? (
      <div
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: 12,
          height,
          background: theme.brand,
        }}
      />
    ) : (
      <div
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width,
          height: 10,
          background: theme.brand,
        }}
      />
    );
  }
  const size = Math.min(width, height) * 0.5;
  switch (template) {
    case 'feature-drop':
      return (
        <div
          style={{
            position: 'absolute',
            right: -size * 0.45,
            bottom: -size * 0.45,
            width: size,
            height: size,
            borderRadius: size * 0.18,
            background: theme.accent,
            opacity: 0.22,
            transform: 'rotate(18deg)',
          }}
        />
      );
    case 'improvements':
      return (
        <div
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            width: 16,
            height,
            background: theme.brand,
          }}
        />
      );
    case 'integration':
      return (
        <>
          <div
            style={{
              position: 'absolute',
              left: -size * 0.35,
              top: -size * 0.35,
              width: size * 0.7,
              height: size * 0.7,
              borderRadius: '50%',
              background: theme.brand,
              opacity: 0.2,
            }}
          />
          <div
            style={{
              position: 'absolute',
              left: -size * 0.05,
              top: -size * 0.35,
              width: size * 0.7,
              height: size * 0.7,
              borderRadius: '50%',
              background: theme.accent,
              opacity: 0.2,
            }}
          />
        </>
      );
  }
}

export interface SceneViewProps {
  readonly layout: SceneLayout;
  readonly scene: Scene;
  readonly props: CompositionProps;
  readonly template: TemplateName;
  readonly theme: Theme;
  readonly width: number;
  readonly height: number;
  /** Stills render their final state; footage shows the whole source frame at `sourceMs` with a spotlight. */
  readonly still?: { readonly footage?: StillFootage };
}

/** frame-drop: brand bands grow in from the frame edges behind the panel. */
function Bands({ thickness, color }: { thickness: number; color: string }) {
  if (thickness <= 0.5) {
    return null;
  }
  const band = (style: CSSProperties, key: string) => (
    <div key={key} style={{ position: 'absolute', background: color, ...style }} />
  );
  return (
    <>
      {band({ left: 0, top: 0, right: 0, height: thickness }, 'top')}
      {band({ left: 0, bottom: 0, right: 0, height: thickness }, 'bottom')}
      {band({ left: 0, top: 0, bottom: 0, width: thickness }, 'left')}
      {band({ right: 0, top: 0, bottom: 0, width: thickness }, 'right')}
    </>
  );
}

export function SceneView({
  layout,
  scene,
  props,
  template,
  theme,
  width,
  height,
  still,
}: SceneViewProps) {
  const frame = useCurrentFrame();
  const animate = still === undefined;
  const shot = scene.shot;
  const asset = scene.source === undefined ? undefined : props.assets[scene.source.assetId];
  const footageBox = layout.elements.find(
    (element) => element.type === 'box' && element.role === 'footage',
  );
  const footageRect = footageBox?.rect;
  // Filling the frame (16:9), or a portrait band across the width (Q4 T18).
  const bleed =
    footageRect !== undefined &&
    ((footageBox?.type === 'box' && footageBox.bleed === true) ||
      (footageRect.width >= width && footageRect.height >= height));
  // Opened through a shape, or filling the frame: the transition brings the footage in, already in place (Q3: a
  // trace-in on full-bleed footage left the frame dark for most of a second after a chapter card).
  const footageEntrance =
    shot === undefined || bleed || SHAPE_REVEALS.has(shot.transition) ? undefined : shot.entrance;
  const bands =
    animate && footageEntrance === 'frame-drop' && footageRect !== undefined
      ? (entranceAt('frame-drop', frame, footageRect).bands ?? 0)
      : 0;
  const parallax =
    animate && shot?.camera === 'parallax' && scene.zoom !== undefined
      ? (cameraAt('parallax', scene.zoom, frame, layout.durationInFrames).parallax ?? 0) * width
      : 0;
  let textIndex = 0;
  return (
    <AbsoluteFill style={{ background: layout.background, overflow: 'hidden' }}>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          transform: `translateX(${parallax.toFixed(1)}px)`,
        }}
      >
        <Decoration
          template={template}
          kind={scene.kind}
          theme={theme}
          width={width}
          height={height}
        />
      </div>
      <Bands thickness={bands} color={theme.brand} />
      {layout.elements.map((element, index) => {
        if (element.type === 'text') {
          const delay = element.role === 'watermark' ? 0 : 4 + textIndex * 6;
          textIndex += 1;
          const pillEntrance =
            element.role === 'badge' || element.role === 'cta' ? shot?.entrance : undefined;
          return (
            <TextBox
              key={index}
              element={element satisfies TextElement}
              fontFamily={theme.fontFamily}
              radius={theme.radius}
              animate={animate && element.role !== 'watermark'}
              delay={delay}
              {...(shot === undefined || !revealsShotText(template, scene.kind, element.role)
                ? {}
                : { reveal: shot.text })}
              {...(pillEntrance === undefined ? {} : { entrance: pillEntrance })}
              durationFrames={layout.durationInFrames}
              accent={theme.accent}
            />
          );
        }
        if (element.role === 'scrim') {
          const up = element.rect.y === 0;
          // The 16:9 lower third turns solid ink at 56 %; a portrait scrim gives its own point and colour (Q4 T18).
          const solid = element.solidFrom ?? 0.56;
          const rgb =
            element.color === undefined
              ? '8, 10, 18'
              : [1, 3, 5]
                  .map((at) => parseInt(element.color?.slice(at, at + 2) ?? '0', 16))
                  .join(', ');
          return (
            <div
              key={index}
              style={{
                position: 'absolute',
                left: element.rect.x,
                top: element.rect.y,
                width: element.rect.width,
                height: element.rect.height,
                background: `linear-gradient(${up ? 'to top' : 'to bottom'}, rgba(${rgb}, 0) 0%, rgba(${rgb}, 0.78) ${(solid * 60.7).toFixed(1)}%, rgba(${rgb}, 1) ${(solid * 100).toFixed(1)}%, rgba(${rgb}, 1) 100%)`,
              }}
            />
          );
        }
        if (element.role === 'logo') {
          const plate = logoPlate(props.brandKit, layout.background, theme);
          const aspect = props.brandKit.logoStyle?.aspect;
          return props.brandKit.logoUrl === undefined ? null : (
            <LogoBox
              key={index}
              rect={element.rect}
              src={props.brandKit.logoUrl}
              animate={animate}
              {...(shot === undefined || scene.kind === 'showcase'
                ? {}
                : { entrance: shot.entrance })}
              {...(plate === undefined || aspect === undefined
                ? {}
                : { plate: { color: plate, aspect } })}
            />
          );
        }
        if (asset === undefined || scene.source === undefined) {
          return null;
        }
        if (still !== undefined) {
          return still.footage === undefined ? null : (
            <FootageStill
              key={index}
              rect={element.rect}
              asset={asset}
              sourceMs={still.footage.sourceMs}
              spotlight={still.footage.spotlight}
              masks={scene.masks}
              radius={theme.radius}
              accent={theme.brand}
            />
          );
        }
        return (
          <Footage
            key={index}
            rect={element.rect}
            asset={asset}
            source={scene.source}
            zoom={
              // T46: a full-bleed view is framed around its key region (in view, clear of the caption): no extra push.
              shot?.level === 'varied' && shot.framing !== 'bleed'
                ? pushZoom(scene.zoom, element.rect, asset)
                : scene.zoom
            }
            masks={scene.masks}
            radius={theme.radius}
            frame={frame}
            durationFrames={layout.durationInFrames}
            {...(shot?.camera === undefined ? {} : { camera: shot.camera })}
            {...(footageEntrance === undefined ? {} : { entrance: footageEntrance })}
            accent={theme.brand}
            bleed={bleed}
          />
        );
      })}
    </AbsoluteFill>
  );
}
