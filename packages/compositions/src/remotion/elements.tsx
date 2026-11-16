import type {
  Box,
  CameraShot,
  EntranceShot,
  RenderAsset,
  SceneSource,
  SceneZoom,
  TextReveal,
} from '@shipreel/schema';
import type { CSSProperties, ReactNode } from 'react';
import { Freeze, Img, OffthreadVideo, spring, useCurrentFrame, useVideoConfig } from 'remotion';

import type { Rect } from '../geometry.js';
import type { TextElement } from '../layout.js';
import { cameraAt } from '../shots/camera.js';
import type { MotionStyle } from '../shots/entrances.js';
import { entranceAt } from '../shots/entrances.js';
import { revealAt } from '../shots/reveals.js';
import { LINE_HEIGHT } from '../text.js';
import { ENTRANCE_FRAMES, msToFrames } from '../timeline.js';
import { footageLayer, zoomTransform } from '../zoom.js';

// Building blocks that draw layout elements exactly where layout.ts puts them. Motion comes from the shot library
// (shots/*): entrances on panels and pills, reveals on text, camera moves on footage. Without a shot choice (older
// storyboards) the template's original fade-and-rise is used.

function place(rect: Rect): CSSProperties {
  return {
    position: 'absolute',
    left: rect.x,
    top: rect.y,
    width: rect.width,
    height: rect.height,
  };
}

export function motion(style: MotionStyle | undefined): CSSProperties {
  if (style === undefined) {
    return {};
  }
  return {
    opacity: style.opacity,
    transform: style.transform,
    ...(style.transformOrigin === undefined ? {} : { transformOrigin: style.transformOrigin }),
    ...(style.filter === undefined ? {} : { filter: style.filter }),
    ...(style.clipPath === undefined ? {} : { clipPath: style.clipPath }),
  };
}

/** 0 → 1 over the entrance, or 1 for stills (legacy fade-and-rise). */
export function useEntrance(animate: boolean, delay = 0): number {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  if (!animate) {
    return 1;
  }
  return spring({
    frame: frame - delay,
    fps,
    config: { damping: 200 },
    durationInFrames: ENTRANCE_FRAMES,
  });
}

/** Style of an element entering with a shot-library entrance (or the legacy fade-and-rise). */
export function useEntranceStyle(
  entrance: EntranceShot | undefined,
  rect: Rect,
  animate: boolean,
  delay: number,
): CSSProperties {
  const frame = useCurrentFrame();
  const legacy = useEntrance(animate && entrance === undefined, delay);
  if (!animate) {
    return {};
  }
  if (entrance === undefined) {
    return { opacity: legacy, transform: `translateY(${String((1 - legacy) * 24)}px)` };
  }
  return motion(entranceAt(entrance, frame, rect, delay).style);
}

function Caret({ color }: { color: string }) {
  return (
    <span style={{ display: 'inline-block', width: 0, position: 'relative' }}>
      <span
        style={{
          position: 'absolute',
          left: '0.03em',
          top: '0.08em',
          width: '0.06em',
          height: '0.95em',
          borderRadius: '0.03em',
          background: color,
        }}
      />
    </span>
  );
}

/** The text of an element, unit by unit when a reveal plays. Layout and line breaks match the plain text. */
function RevealText({
  text,
  reveal,
  delay,
  durationFrames,
  caption,
  accent,
  color,
}: {
  text: string;
  reveal: TextReveal;
  delay: number;
  durationFrames: number;
  caption: boolean;
  accent: string;
  color: string;
}) {
  const frame = useCurrentFrame();
  const state = revealAt(reveal, text, frame, { delay, durationFrames, caption });
  const parts: ReactNode[] = [];
  let offset = 0;
  state.units.forEach((unit, index) => {
    const unitFrame = state.frames[index] ?? {};
    const chars = Array.from(unit.text);
    const start = offset;
    offset += chars.length;
    const caretInside =
      state.caretAt !== undefined && state.caretAt > start && state.caretAt < offset;
    if (!unit.animated && unitFrame.style === undefined) {
      parts.push(unit.text);
    } else {
      // type-on: the untyped characters keep their place, invisible, so the word never wraps differently.
      const text =
        unitFrame.typed === undefined ? (
          unit.text
        ) : (
          <>
            {chars.slice(0, unitFrame.typed).join('')}
            {caretInside ? <Caret color={color} /> : null}
            <span style={{ opacity: 0 }}>{chars.slice(unitFrame.typed).join('')}</span>
          </>
        );
      const inner = (
        <span style={{ display: 'inline-block', whiteSpace: 'pre', ...motion(unitFrame.style) }}>
          {text}
        </span>
      );
      const content =
        unitFrame.masked === true ? (
          <span style={{ display: 'inline-block', clipPath: 'inset(0)' }}>{inner}</span>
        ) : (
          inner
        );
      parts.push(
        unitFrame.marker === undefined ? (
          <span key={index} style={{ display: 'inline-block' }}>
            {content}
          </span>
        ) : (
          <span key={index} style={{ display: 'inline-block', position: 'relative', zIndex: 0 }}>
            <span
              style={{
                position: 'absolute',
                left: '-0.04em',
                right: '-0.04em',
                bottom: '0.02em',
                height: '0.11em',
                borderRadius: '0.06em',
                background: accent,
                opacity: 0.9,
                zIndex: -1,
                transformOrigin: '0 50%',
                transform: `scaleX(${unitFrame.marker.toFixed(4)})`,
              }}
            />
            {content}
          </span>
        ),
      );
    }
    if (state.caretAt === offset && chars.length > 0) {
      parts.push(<Caret key={`caret-${String(index)}`} color={color} />);
    }
  });
  return <>{parts}</>;
}

export function TextBox({
  element,
  fontFamily,
  radius,
  animate,
  delay = 0,
  reveal,
  entrance,
  durationFrames = 1,
  accent = '#000000',
}: {
  element: TextElement;
  fontFamily: string;
  radius: number;
  animate: boolean;
  delay?: number;
  /** Shot-library reveal for the words; without it the whole box fades and rises. */
  reveal?: TextReveal;
  /** Entrance for pills (badge, CTA). */
  entrance?: EntranceShot;
  durationFrames?: number;
  /** Marker color. */
  accent?: string;
}) {
  const boxStyle = useEntranceStyle(
    reveal === undefined || element.pill ? entrance : undefined,
    element.rect,
    animate && (reveal === undefined || element.pill),
    delay,
  );
  const words =
    animate && reveal !== undefined ? (
      <RevealText
        text={element.text}
        reveal={reveal}
        delay={delay + (element.pill ? 6 : 0)}
        durationFrames={durationFrames}
        caption={element.role === 'caption'}
        accent={accent}
        color={element.color}
      />
    ) : (
      element.text
    );
  return (
    <div
      style={{
        ...place(element.rect),
        display: 'flex',
        alignItems: 'center',
        justifyContent: element.align === 'center' ? 'center' : 'flex-start',
        ...boxStyle,
      }}
    >
      <div
        style={{
          fontFamily,
          fontSize: element.fontSize,
          fontWeight: element.weight,
          lineHeight: LINE_HEIGHT,
          letterSpacing: element.caps === true ? '0.16em' : element.weight === 800 ? '-0.01em' : 0,
          color: element.color,
          textAlign: element.align,
          lineBreak: 'strict',
          overflowWrap: 'break-word',
          maxWidth: '100%',
          ...(element.pill
            ? {
                background: element.background,
                borderRadius: Math.max(radius, 12),
                padding: '12px 32px',
              }
            : {}),
        }}
      >
        {words}
      </div>
    </div>
  );
}

export function LogoBox({
  rect,
  src,
  animate,
  entrance,
  delay = 6,
  plate,
}: {
  rect: Rect;
  src: string;
  animate: boolean;
  entrance?: EntranceShot;
  delay?: number;
  /** Plate colour behind the logo (theme `logoPlate`), sized around the logo by its aspect. */
  plate?: { color: string; aspect: number };
}) {
  const style = useEntranceStyle(entrance, rect, animate, delay);
  if (plate === undefined) {
    return (
      <div style={{ ...place(rect), ...style }}>
        <Img src={src} style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
      </div>
    );
  }
  // The logo shrinks inside the rect to leave the plate's padding; the plate hugs it, centred like the plain logo.
  const pad = rect.height * 0.16;
  const inner = { width: rect.width - 2 * pad, height: rect.height - 2 * pad };
  const logoWidth = Math.min(inner.width, inner.height * plate.aspect);
  const logoHeight = logoWidth / plate.aspect;
  return (
    <div
      style={{
        ...place(rect),
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        ...style,
      }}
    >
      <div
        style={{
          padding: pad,
          background: plate.color,
          borderRadius: (logoHeight + 2 * pad) * 0.3,
          display: 'flex',
        }}
      >
        <Img src={src} style={{ width: logoWidth, height: logoHeight, objectFit: 'contain' }} />
      </div>
    </div>
  );
}

/** Recording frames: plays from the clip start, `sourceFrame` scene-relative; freezes on the clip's last frame. */
function Recording({
  asset,
  startMs,
  endMs,
  sourceFrame,
}: {
  asset: RenderAsset;
  startMs: number;
  endMs: number;
  sourceFrame: number;
}) {
  const frame = useCurrentFrame();
  const clipFrames = Math.max(1, msToFrames(endMs - startMs));
  const shown = Math.max(0, Math.min(sourceFrame, clipFrames - 1));
  const video = (
    <OffthreadVideo
      src={asset.src}
      trimBefore={msToFrames(startMs)}
      muted
      style={{ width: '100%', height: '100%', display: 'block' }}
    />
  );
  return shown === frame ? video : <Freeze frame={shown}>{video}</Freeze>;
}

function Masks({ masks }: { masks: readonly Box[] | undefined }) {
  return (
    <>
      {(masks ?? []).map(([x, y, w, h], index) => (
        <div
          key={index}
          style={{
            position: 'absolute',
            left: `${String(x * 100)}%`,
            top: `${String(y * 100)}%`,
            width: `${String(w * 100)}%`,
            height: `${String(h * 100)}%`,
            background: '#000000',
          }}
        />
      ))}
    </>
  );
}

/** A hand-drawn circle round the target (freeze-annotate), in the zoomed layer so it follows the footage. */
function Annotation({
  box,
  progress,
  opacity,
  color,
  scale,
  width,
  height,
}: {
  box: Box;
  progress: number;
  opacity: number;
  color: string;
  scale: number;
  width: number;
  height: number;
}) {
  const [x, y, w, h] = box;
  const pad = 0.04;
  return (
    <svg
      width={width}
      height={height}
      style={{ position: 'absolute', left: 0, top: 0, overflow: 'visible', opacity }}
    >
      <ellipse
        cx={(x + w / 2) * width}
        cy={(y + h / 2) * height}
        rx={((w / 2) * 1.08 + pad) * width}
        ry={((h / 2) * 1.08 + pad) * height}
        fill="none"
        stroke={color}
        strokeWidth={7 / scale}
        strokeLinecap="round"
        pathLength={1}
        strokeDasharray="1.08 1"
        strokeDashoffset={1.08 * (1 - progress)}
        transform={`rotate(-4 ${String((x + w / 2) * width)} ${String((y + h / 2) * height)})`}
      />
    </svg>
  );
}

const SHADOW = '0 24px 64px rgba(15, 23, 42, 0.28)';

/**
 * Product footage (recording or screenshot) with the camera move and opaque masks. The masks sit in the zoomed
 * layer, so they follow the footage (PRD F-5: opaque, never reversible). Full-bleed footage has no frame or shadow.
 */
export function Footage({
  rect,
  asset,
  source,
  zoom,
  masks,
  radius,
  frame,
  durationFrames,
  camera,
  entrance,
  accent,
  bleed = false,
}: {
  rect: Rect;
  asset: RenderAsset;
  source: SceneSource;
  zoom: SceneZoom | undefined;
  masks: readonly Box[] | undefined;
  radius: number;
  /** Scene-relative frame. */
  frame: number;
  durationFrames: number;
  camera?: CameraShot;
  entrance?: EntranceShot;
  accent: string;
  bleed?: boolean;
}) {
  const state = cameraAt(camera, zoom, frame, durationFrames);
  // The source keeps its own aspect, covering the rect (a 1.43:1 recording in a 16:9 full-bleed frame, Q3 A4).
  const layer = footageLayer(rect.width, rect.height, asset.width / asset.height);
  const transform = zoomTransform(state.box, rect.width, rect.height, layer);
  const enter = entrance === undefined ? undefined : entranceAt(entrance, frame, rect);
  const lift = enter?.lift ?? 0;
  const trace = enter?.trace;
  const shadow =
    lift > 0
      ? `0 ${(24 + 36 * lift).toFixed(1)}px ${(64 + 40 * lift).toFixed(1)}px rgba(15, 23, 42, ${(0.28 + 0.1 * lift).toFixed(3)})`
      : SHADOW;
  return (
    <>
      <div
        style={{
          ...place(rect),
          overflow: 'hidden',
          borderRadius: bleed ? 0 : radius,
          boxShadow: bleed ? 'none' : shadow,
          background: '#000000',
          ...motion(enter?.style),
        }}
      >
        <div
          style={{
            width: layer.width,
            height: layer.height,
            position: 'relative',
            transformOrigin: '0 0',
            transform: `translate(${String(transform.translateX)}px, ${String(transform.translateY)}px) scale(${String(transform.scale)})`,
            ...(state.brightness === undefined
              ? {}
              : { filter: `brightness(${String(state.brightness)})` }),
          }}
        >
          {asset.kind === 'recording' ? (
            <Recording
              asset={asset}
              startMs={source.startMs}
              endMs={source.endMs}
              sourceFrame={state.sourceFrame}
            />
          ) : (
            <Img src={asset.src} style={{ width: '100%', height: '100%', display: 'block' }} />
          )}
          <Masks masks={masks} />
          {state.annotate === undefined ? null : (
            <Annotation
              {...state.annotate}
              color={accent}
              scale={transform.scale}
              width={layer.width}
              height={layer.height}
            />
          )}
        </div>
      </div>
      {trace === undefined || trace.opacity <= 0 ? null : (
        <svg
          width={rect.width + 24}
          height={rect.height + 24}
          style={{
            position: 'absolute',
            left: rect.x - 12,
            top: rect.y - 12,
            opacity: trace.opacity,
            overflow: 'visible',
          }}
        >
          <rect
            x={6}
            y={6}
            width={rect.width + 12}
            height={rect.height + 12}
            rx={radius + 6}
            fill="none"
            stroke={accent}
            strokeWidth={trace.width}
            pathLength={1}
            strokeDasharray="1 1"
            strokeDashoffset={1 - trace.progress}
          />
        </svg>
      )}
    </>
  );
}

/**
 * A still of footage (carousel page, image card): the WHOLE source frame at `sourceMs`, scaled to fit, the key region
 * spotlit (the rest dimmed) and outlined in the brand color; masks stay opaque (PRD F-7 v1.7, decision C).
 */
export function FootageStill({
  rect,
  asset,
  sourceMs,
  spotlight,
  masks,
  radius,
  accent,
}: {
  rect: Rect;
  asset: RenderAsset;
  sourceMs: number;
  spotlight: Box | undefined;
  masks: readonly Box[] | undefined;
  radius: number;
  accent: string;
}) {
  const dim = 'rgba(15, 23, 42, 0.48)';
  const cover = (left: number, top: number, width: number, height: number, key: string) => (
    <div
      key={key}
      style={{
        position: 'absolute',
        left: `${String(left * 100)}%`,
        top: `${String(top * 100)}%`,
        width: `${String(width * 100)}%`,
        height: `${String(height * 100)}%`,
        background: dim,
      }}
    />
  );
  return (
    <div
      style={{
        ...place(rect),
        overflow: 'hidden',
        borderRadius: radius,
        boxShadow: SHADOW,
        background: '#000000',
      }}
    >
      <div style={{ width: rect.width, height: rect.height, position: 'relative' }}>
        {asset.kind === 'recording' ? (
          <Freeze frame={0}>
            <OffthreadVideo
              src={asset.src}
              trimBefore={msToFrames(sourceMs)}
              muted
              style={{ width: '100%', height: '100%', display: 'block' }}
            />
          </Freeze>
        ) : (
          <Img src={asset.src} style={{ width: '100%', height: '100%', display: 'block' }} />
        )}
        {spotlight === undefined ? null : (
          <>
            {cover(0, 0, 1, spotlight[1], 'top')}
            {cover(0, spotlight[1] + spotlight[3], 1, 1 - spotlight[1] - spotlight[3], 'bottom')}
            {cover(0, spotlight[1], spotlight[0], spotlight[3], 'left')}
            {cover(
              spotlight[0] + spotlight[2],
              spotlight[1],
              1 - spotlight[0] - spotlight[2],
              spotlight[3],
              'right',
            )}
            <div
              style={{
                position: 'absolute',
                left: `${String(spotlight[0] * 100)}%`,
                top: `${String(spotlight[1] * 100)}%`,
                width: `${String(spotlight[2] * 100)}%`,
                height: `${String(spotlight[3] * 100)}%`,
                boxSizing: 'border-box',
                border: `5px solid ${accent}`,
                borderRadius: 10,
              }}
            />
          </>
        )}
        <Masks masks={masks} />
      </div>
    </div>
  );
}
