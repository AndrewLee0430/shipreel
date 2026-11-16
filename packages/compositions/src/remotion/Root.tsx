import type { CarouselPageProps, CompositionProps } from '@shipreel/schema';
import { Composition } from 'remotion';

import { BASE_SIZE } from '../geometry.js';
import { sampleProps } from '../sample.js';
import { totalFrames } from '../timeline.js';
import {
  CarouselPageComposition,
  ImageCardComposition,
  VideoComposition,
  WATERMARK_SIZE,
  WatermarkComposition,
} from './compositions.js';

const FPS = 30;
const SAMPLE = sampleProps();

export function RemotionRoot() {
  return (
    <>
      <Composition
        id="video"
        component={VideoComposition}
        fps={FPS}
        width={1920}
        height={1080}
        durationInFrames={totalFrames(SAMPLE.storyboard)}
        defaultProps={SAMPLE}
        calculateMetadata={({ props }: { props: CompositionProps }) => {
          const size = BASE_SIZE[props.spec.ratio ?? '16:9'];
          return {
            durationInFrames: totalFrames(props.storyboard),
            width: size.width,
            height: size.height,
          };
        }}
      />
      <Composition
        id="carousel-page"
        component={CarouselPageComposition}
        fps={FPS}
        width={BASE_SIZE['4:5'].width}
        height={BASE_SIZE['4:5'].height}
        durationInFrames={1}
        defaultProps={{ composition: SAMPLE, page: 0 } satisfies CarouselPageProps}
      />
      <Composition
        id="image-card"
        component={ImageCardComposition}
        fps={FPS}
        width={1920}
        height={1080}
        durationInFrames={1}
        defaultProps={SAMPLE}
        calculateMetadata={({ props }: { props: CompositionProps }) => {
          const size = BASE_SIZE[props.spec.ratio === '4:5' ? '4:5' : '16:9'];
          return { width: size.width, height: size.height };
        }}
      />
      <Composition
        id="watermark"
        component={WatermarkComposition}
        fps={FPS}
        width={WATERMARK_SIZE.width}
        height={WATERMARK_SIZE.height}
        durationInFrames={1}
      />
    </>
  );
}
