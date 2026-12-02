import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { measureLoudness, musicTracks, sfxFor } from '@shipreel/audio';
import { DEFAULT_TOOLS, GIF_MAX_BYTES, runTool } from '@shipreel/media';
import type { CompositionProps, Ratio, Scene, ShotChoice } from '@shipreel/schema';
import {
  CAMERA_SHOTS,
  ENTRANCE_SHOTS,
  musicPlacement,
  STORYBOARD_TRANSITIONS,
  StoryboardSchema,
  TEXT_REVEALS,
  TRANSITIONS,
} from '@shipreel/schema';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { BASE_SIZE } from './geometry.js';
import type { TemplateName } from './layout.js';
import { layoutFor, TEMPLATE_VERSIONS, watermarkElement } from './layout.js';
import type { AssetServer } from './node/asset-server.js';
import { serveFiles } from './node/asset-server.js';
import type { RenderKitInput } from './node/kit.js';
import { DEFAULT_RENDER_DEPS, renderKit } from './node/kit.js';
import {
  bundleCompositions,
  renderCarousel,
  renderImageCard,
  renderPreviewStills,
  renderVideo,
  renderVideoFrame,
  renderWatermark,
} from './node/render.js';
import type { SampleOptions } from './sample.js';
import { SAMPLE_ASSET_ID, sampleProps } from './sample.js';
import { planMotion, withTransitions } from './motion.js';
import { TRANSITION_FRAMES } from './shots/transitions.js';
import { coverFrame, sceneTimings, totalFrames } from './timeline.js';

// Real renders with Remotion (bundle once, Chrome Headless Shell already installed by setup). Footage is a
// synthetic recording served from a temp directory on 127.0.0.1; nothing touches the internet.

let dir: string;
let server: AssetServer;
let serveUrl: string;
let recording: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'shipreel-render-'));
  recording = join(dir, 'rec.mp4');
  await runTool(DEFAULT_TOOLS.ffmpeg, [
    '-y',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=1280x720:rate=30:duration=8',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    recording,
  ]);
  server = await serveFiles(dir);
  serveUrl = await bundleCompositions();
});

afterAll(async () => {
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

function props(options: SampleOptions = {}) {
  return sampleProps({ assetSrc: server.urlFor(recording), ...options });
}

async function frame(name: string, options: SampleOptions, at: number): Promise<string> {
  const output = join(dir, `${name}.png`);
  await renderVideoFrame({ serveUrl, props: props(options), frame: at, output });
  return output;
}

async function hash(path: string): Promise<string> {
  return createHash('sha256')
    .update(await readFile(path))
    .digest('hex');
}

// Mismatched renders land here (git-ignored) so CI can upload them as artifacts (BACKLOG B2).
const DIFF_DIR = fileURLToPath(new URL('../render-diffs/', import.meta.url));

/**
 * Expects two renders of the same frame to be byte-identical. On a mismatch it first saves both PNGs and a diff
 * image (changed pixels in red over a dimmed copy) to DIFF_DIR and logs the changed region.
 */
async function expectSameRender(actual: string, expected: string, name: string): Promise<void> {
  const actualHash = await hash(actual);
  const expectedHash = await hash(expected);
  if (actualHash !== expectedHash) {
    const a = await sharp(actual).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const b = await sharp(expected).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const { width, height } = b.info;
    const out = Buffer.alloc(width * height * 4);
    let changed = 0;
    let maxDelta = 0;
    let box = { left: width, top: height, right: -1, bottom: -1 };
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = (y * width + x) * 4;
        let delta = 0;
        for (let c = 0; c < 4; c += 1) {
          delta = Math.max(delta, Math.abs((a.data[i + c] ?? 0) - (b.data[i + c] ?? 0)));
        }
        const grey = Math.round(
          ((b.data[i] ?? 0) + (b.data[i + 1] ?? 0) + (b.data[i + 2] ?? 0)) / 12,
        );
        out[i] = delta > 0 ? 255 : grey;
        out[i + 1] = delta > 0 ? 0 : grey;
        out[i + 2] = delta > 0 ? 0 : grey;
        out[i + 3] = 255;
        if (delta > 0) {
          changed += 1;
          maxDelta = Math.max(maxDelta, delta);
          box = {
            left: Math.min(box.left, x),
            top: Math.min(box.top, y),
            right: Math.max(box.right, x),
            bottom: Math.max(box.bottom, y),
          };
        }
      }
    }
    await mkdir(DIFF_DIR, { recursive: true });
    await copyFile(actual, join(DIFF_DIR, `${name}-actual.png`));
    await copyFile(expected, join(DIFF_DIR, `${name}-expected.png`));
    await sharp(out, { raw: { width, height, channels: 4 } })
      .png()
      .toFile(join(DIFF_DIR, `${name}-diff.png`));
    console.error(
      `[render-diff] ${name}: ${String(changed)} of ${String(width * height)} pixels differ, max channel delta ` +
        `${String(maxDelta)}, box x ${String(box.left)}–${String(box.right)} y ${String(box.top)}–${String(box.bottom)}`,
    );
  }
  expect(actualHash, name).toBe(expectedHash);
}

async function pixel(path: string, x: number, y: number): Promise<[number, number, number]> {
  const { data, info } = await sharp(path)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const i = (Math.round(y) * info.width + Math.round(x)) * info.channels;
  return [data[i] ?? -1, data[i + 1] ?? -1, data[i + 2] ?? -1];
}

/**
 * The sample storyboard with three showcases and shot picks taken in turn from the library, offset by `plan`, so a
 * few plans cover every entrance, camera move, reveal and transition. Barn doors only follow text scenes.
 */
function shotProps(plan: number, options: SampleOptions = {}): CompositionProps {
  const base = props(options);
  const [hook, showcase, claim, cta] = base.storyboard.scenes;
  if (hook === undefined || showcase === undefined || claim === undefined || cta === undefined) {
    throw new Error('sample storyboard changed');
  }
  const scenes: Scene[] = [
    hook,
    { ...showcase, id: 's1', still: { atMs: 2500 } },
    { ...showcase, id: 's2' },
    { ...showcase, id: 's3' },
    claim,
    cta,
  ];
  function pick<T>(ids: readonly T[], index: number, offset = plan * 6): T {
    const value = ids[(index + offset) % ids.length];
    if (value === undefined) {
      throw new Error('empty id list');
    }
    return value;
  }
  // The storyboard step's transitions only (the Q2 ones have their own test), so these plans stay as they were.
  const transitions = STORYBOARD_TRANSITIONS.filter((id) => id !== 'barn-door');
  let showcaseIndex = 0;
  const withShots = scenes.map((scene, index): Scene => {
    const footage = scene.source !== undefined;
    const previousHasFootage = scenes[index - 1]?.source !== undefined;
    const transition =
      index === 0 ? 'cut' : previousHasFootage ? pick(transitions, index, plan * 3) : 'barn-door';
    const framing = footage ? (showcaseIndex === 1 ? 'bleed' : 'framed') : undefined;
    const shot: ShotChoice = {
      entrance: pick(ENTRANCE_SHOTS, index),
      text: pick(TEXT_REVEALS, index),
      transition,
      ...(footage ? { camera: pick(CAMERA_SHOTS, showcaseIndex, plan * 3) } : {}),
      ...(framing === undefined ? {} : { framing }),
      ...(framing === 'bleed' ? { captionBand: 'bottom' as const } : {}),
    };
    if (footage) {
      showcaseIndex += 1;
    }
    return { ...scene, shot };
  });
  return {
    ...base,
    storyboard: StoryboardSchema.parse({ ...base.storyboard, scenes: withShots }),
  };
}

describe('shot library renders (ARCHITECTURE §8 v1.6)', () => {
  for (const plan of [0, 1, 2]) {
    it(`plan ${String(plan)}: entrances, transitions, reveals and camera moves render deterministically`, async () => {
      const shotted = shotProps(plan, { resolution: '720p' });
      const rendered = new Map<number, string>();
      for (const timing of sceneTimings(shotted.storyboard)) {
        const frames = [
          timing.from + 6,
          ...(timing.scene.source === undefined ? [] : [timing.from + 75]),
        ];
        for (const at of frames) {
          const output = join(dir, `shots-${String(plan)}-${String(at)}.png`);
          await renderVideoFrame({ serveUrl, props: shotted, frame: at, output });
          rendered.set(at, output);
          const meta = await sharp(output).metadata();
          expect({ width: meta.width, height: meta.height }).toEqual({ width: 1280, height: 720 });
        }
      }
      const at = (sceneTimings(shotted.storyboard)[2]?.from ?? 0) + 6;
      const again = join(dir, `shots-${String(plan)}-again.png`);
      await renderVideoFrame({ serveUrl, props: shotted, frame: at, output: again });
      await expectSameRender(
        again,
        rendered.get(at) ?? '',
        `shots-plan-${String(plan)}-frame-${String(at)}`,
      );
    });
  }

  it('covers every recipe across the three plans', () => {
    const used = new Set<string>();
    for (const plan of [0, 1, 2]) {
      for (const scene of shotProps(plan).storyboard.scenes) {
        const shot = scene.shot;
        for (const id of [shot?.entrance, shot?.text, shot?.transition, shot?.camera]) {
          if (id !== undefined) {
            used.add(id);
          }
        }
      }
    }
    for (const id of [
      ...ENTRANCE_SHOTS,
      ...CAMERA_SHOTS,
      ...TEXT_REVEALS,
      ...STORYBOARD_TRANSITIONS,
    ]) {
      expect(used.has(id), id).toBe(true);
    }
  });

  it('renders the four preview stills from the video composition', async () => {
    const result = await renderPreviewStills({
      serveUrl,
      props: shotProps(0),
      outDir: join(dir, 'preview'),
    });
    expect(result.stills.map((still) => still.sceneId)).toEqual(['hook', 's1', 's3', 'claim']);
    for (const still of result.stills) {
      const meta = await sharp(still.path).metadata();
      expect({ width: meta.width, height: meta.height }).toEqual({ width: 1920, height: 1080 });
    }
  });
});

describe('deterministic rendering (Stage map S3 exit check)', () => {
  it('renders the same props to identical pixels, and different props to different pixels', async () => {
    const a = await frame('det-a', { template: 'feature-drop' }, 100);
    const b = await frame('det-b', { template: 'feature-drop' }, 100);
    const c = await frame('det-c', { template: 'feature-drop', locale: 'zh-TW' }, 100);
    expect(await hash(a)).toBe(await hash(b));
    expect(await hash(c)).not.toBe(await hash(a));
  });
});

describe('transition levels (Q2)', () => {
  const proof = { assetId: SAMPLE_ASSET_ID, atMs: 2500 };
  const track = {
    id: 'sample-track',
    durationMs: 100_000,
    bpm: 120,
    drops: [{ atMs: 30_000, strengthDb: 8 }],
  };
  const render = async (name: string, at: number, input: CompositionProps): Promise<string> => {
    const output = join(dir, `${name}.png`);
    await renderVideoFrame({ serveUrl, props: input, frame: at, output });
    return output;
  };

  it.each(['varied', 'fewer'] as const)(
    '%s: the cover frame is unchanged, the transitions differ, and the pixels are the same every time',
    async (level) => {
      const standard = shotProps(0, { resolution: '720p' });
      const plan = planMotion(withTransitions(standard.storyboard, level), { track, proof });
      expect(plan.beat).toEqual(level === 'varied' ? { bpm: 120, anchor: 'claim' } : undefined);
      const changed: CompositionProps = { ...standard, storyboard: plan.storyboard };
      // The cover scene keeps its shot and length: the frame the cover is cut from is the same picture.
      const standardCover = await render(
        `${level}-cover-std`,
        coverFrame(standard.storyboard, proof),
        standard,
      );
      const levelCover = await render(
        `${level}-cover`,
        coverFrame(plan.storyboard, proof),
        changed,
      );
      expect(await hash(levelCover)).toBe(await hash(standardCover));
      // The second showcase enters with another transition: a different picture early in it, the same every time.
      const second = (board: typeof standard.storyboard) =>
        sceneTimings(board).find((timing) => timing.scene.id === 's2')?.from ?? 0;
      const standardIn = await render(`${level}-in-std`, second(standard.storyboard) + 5, standard);
      const levelIn = await render(`${level}-in`, second(plan.storyboard) + 5, changed);
      expect(await hash(levelIn)).not.toBe(await hash(standardIn));
      const again = await render(`${level}-in-2`, second(plan.storyboard) + 5, changed);
      await expectSameRender(again, levelIn, `${level}-in`);
    },
  );

  it('renders every Q2 transition midway, the same pixels every time', async () => {
    const base = shotProps(0, { resolution: '720p' });
    const q2 = TRANSITIONS.slice(TRANSITIONS.indexOf('crossfade'));
    const pictures = new Set<string>();
    for (const id of q2) {
      // Into s2 (after footage), so both scenes decode footage during the transition.
      const storyboard = StoryboardSchema.parse({
        ...base.storyboard,
        scenes: base.storyboard.scenes.map((scene) =>
          scene.id === 's2' && scene.shot !== undefined
            ? { ...scene, shot: { ...scene.shot, transition: id } }
            : scene,
        ),
      });
      const props: CompositionProps = { ...base, storyboard };
      const at =
        (sceneTimings(storyboard).find((timing) => timing.scene.id === 's2')?.from ?? 0) +
        Math.floor(TRANSITION_FRAMES[id] / 2) -
        (id === 'light-leak' ? 3 : 0);
      const first = await render(`q2-${id}`, at, props);
      const again = await render(`q2-${id}-2`, at, props);
      await expectSameRender(again, first, `q2-${id}`);
      pictures.add(await hash(first));
    }
    // Ten transitions, ten different mid-transition pictures.
    expect(pictures.size).toBe(q2.length);
  });
});

/** Share of the pixels inside a circle that are near-white (every channel ≥ 240). */
async function whiteShareInCircle(
  path: string,
  circle: { x: number; y: number; r: number },
): Promise<number> {
  const { data, info } = await sharp(path)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let inside = 0;
  let white = 0;
  for (let y = 0; y < info.height; y += 2) {
    for (let x = 0; x < info.width; x += 2) {
      if (Math.hypot(x - circle.x, y - circle.y) > circle.r) continue;
      const i = (y * info.width + x) * info.channels;
      inside += 1;
      if ((data[i] ?? 0) >= 240 && (data[i + 1] ?? 0) >= 240 && (data[i + 2] ?? 0) >= 240) {
        white += 1;
      }
    }
  }
  return white / Math.max(1, inside);
}

describe('Q3 defects', () => {
  // Founder kit 2026-10-22 (0:02, 0:09): the iris opened on the showcase's empty white surface while the footage was
  // still tracing in, a white disc with a black arc over the hook.
  it('iris: the incoming footage shows inside the disc, not a flat white surface', async () => {
    const base = shotProps(0, { resolution: '720p' });
    const storyboard = StoryboardSchema.parse({
      ...base.storyboard,
      scenes: base.storyboard.scenes.map((scene) =>
        scene.id === 's1' && scene.shot !== undefined
          ? {
              ...scene,
              shot: {
                ...scene.shot,
                entrance: 'trace-in',
                transition: 'iris',
                framing: 'framed',
                captionBand: undefined,
              },
            }
          : scene,
      ),
    });
    const at =
      (sceneTimings(storyboard).find((timing) => timing.scene.id === 's1')?.from ?? 0) + 14;
    const output = join(dir, 'q3-iris.png');
    await renderVideoFrame({ serveUrl, props: { ...base, storyboard }, frame: at, output });
    const meta = await sharp(output).metadata();
    const width = meta.width;
    const height = meta.height;
    // Mid-transition the disc is ~45 % of its final radius; sample well inside it.
    const share = await whiteShareInCircle(output, {
      x: width / 2,
      y: height / 2,
      r: height * 0.3,
    });
    expect(share).toBeLessThan(0.5);
  });

  // Founder kit 2026-10-22: the 1766×1232 recording sat small in a framed card, its caption on a white pill. A
  // full-bleed showcase now fills the frame with the recording at its own aspect and puts the caption on a scrim.
  it('full-bleed: a 1.43:1 recording fills the 16:9 frame and the caption sits on a dark scrim', async () => {
    const tall = join(dir, 'rec-143.mp4');
    await runTool(DEFAULT_TOOLS.ffmpeg, [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=1430x1000:rate=30:duration=8',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      tall,
    ]);
    const base = shotProps(0, { resolution: '720p' });
    const input: CompositionProps = {
      ...base,
      assets: {
        [SAMPLE_ASSET_ID]: {
          kind: 'recording',
          src: server.urlFor(tall),
          width: 1430,
          height: 1000,
          durationMs: 8000,
        },
      },
    };
    // s2 is the full-bleed showcase of the shot plans; well after its transition and entrance.
    const s2 = sceneTimings(input.storyboard).find((timing) => timing.scene.id === 's2');
    expect(s2?.scene.shot?.framing).toBe('bleed');
    const output = join(dir, 'q3-bleed.png');
    await renderVideoFrame({ serveUrl, props: input, frame: (s2?.from ?? 0) + 60, output });
    const meta = await sharp(output).metadata();
    // Footage in both top corners: the testsrc2 pattern, never the white page surface.
    for (const [x, y] of [
      [4, 4],
      [meta.width - 5, 4],
    ] as const) {
      const [r, g, b] = await pixel(output, x, y);
      expect(r + g + b, `corner ${String(x)},${String(y)}`).toBeLessThan(720);
    }
    // In the caption band, right of the lower third: the scrim (dark), not the old white caption pill.
    const [r, g, b] = await pixel(output, meta.width * 0.86, meta.height * 0.86);
    expect(Math.max(r, g, b)).toBeLessThan(90);
  });
});

describe('Q4 T18 portrait changelog', () => {
  // The founder's 9:16 Plausible kit showed small framed footage with the page's banner under it. A changelog
  // full-bleed showcase now runs its 16:9 crop across the width, the crop's lower 22 % under a solid scrim.
  it.each(['9:16', '4:5'] as const)(
    '%s: footage reaches both side edges, the banner band and the caption area are the card colour',
    async (ratio) => {
      const tall = join(dir, 'rec-143-portrait.mp4');
      await runTool(DEFAULT_TOOLS.ffmpeg, [
        '-y',
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=1430x1000:rate=30:duration=8',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        tall,
      ]);
      const input = sampleProps({
        template: 'changelog',
        ratio,
        assetSrc: server.urlFor(tall),
        assetSize: { width: 1430, height: 1000, durationMs: 8000 },
      });
      const timing = sceneTimings(input.storyboard).find((t) => t.scene.id === 'showcase-1');
      expect(timing?.scene.shot?.framing).toBe('bleed');
      const scene = layoutFor(input).scenes.find((item) => item.sceneId === 'showcase-1');
      const elements = scene?.elements ?? [];
      const card = [1, 3, 5].map((at) => parseInt(scene?.background.slice(at, at + 2) ?? '0', 16));
      const band = elements.find((element) => element.role === 'footage')?.rect;
      const caption = elements.find((element) => element.role === 'caption')?.rect;
      if (band === undefined || caption === undefined) throw new Error('layout changed');
      const output = join(dir, `t18-${ratio.replace(':', 'x')}.png`);
      await renderVideoFrame({ serveUrl, props: input, frame: (timing?.from ?? 0) + 60, output });
      const background = await pixel(output, 4, 4);
      // Footage at both side edges of the band's visible top half: the testsrc2 pattern, not the card surface.
      for (const x of [3, 1076]) {
        const [r, g, b] = await pixel(output, x, band.y + band.height * 0.3);
        const [br, bg, bb] = background;
        expect(
          Math.abs(r - br) + Math.abs(g - bg) + Math.abs(b - bb),
          `edge x=${String(x)}`,
        ).toBeGreaterThan(40);
      }
      // The crop's caption band (where a page banner sits) and the space under the caption: the solid card colour.
      for (const y of [band.y + band.height * 0.92, caption.y + caption.height + 20]) {
        const [r, g, b] = await pixel(output, 1040, y);
        const [cr = 0, cg = 0, cb = 0] = card;
        expect(
          Math.abs(r - cr) + Math.abs(g - cg) + Math.abs(b - cb),
          `y=${String(Math.round(y))}`,
        ).toBeLessThan(12);
      }
    },
  );
});

describe('templates × ratios', () => {
  const templates = Object.keys(TEMPLATE_VERSIONS) as TemplateName[];
  const ratios: Ratio[] = ['16:9', '9:16', '4:5'];
  for (const template of templates) {
    for (const ratio of ratios) {
      it(`${template} ${ratio} renders hook and showcase frames at ${String(BASE_SIZE[ratio].width)}×${String(BASE_SIZE[ratio].height)}`, async () => {
        for (const at of [30, 120]) {
          const output = await frame(
            `${template}-${ratio.replace(':', 'x')}-${String(at)}`,
            { template, ratio },
            at,
          );
          const meta = await sharp(output).metadata();
          expect({ width: meta.width, height: meta.height }).toEqual(BASE_SIZE[ratio]);
          const { channels } = await sharp(output).stats();
          expect(channels.some((channel) => channel.stdev > 10)).toBe(true);
        }
      });
    }
  }

  it('renders 720p at 2/3 scale', async () => {
    const output = await frame('hd-720', { ratio: '9:16', resolution: '720p' }, 120);
    const meta = await sharp(output).metadata();
    expect({ width: meta.width, height: meta.height }).toEqual({ width: 720, height: 1280 });
  });
});

describe('masks and watermark', () => {
  it('draws masks as opaque black boxes over the footage', async () => {
    const options = { template: 'feature-drop' as const, ratio: '16:9' as const };
    const output = await frame('mask', options, 60);
    const footage = layoutFor(props(options)).scenes[1]?.elements.find(
      (element) => element.role === 'footage',
    );
    if (footage === undefined) {
      throw new Error('no footage element');
    }
    // Mask [0.8, 0.02, 0.15, 0.05]; at the scene start the view is the full frame.
    const [r, g, b] = await pixel(
      output,
      footage.rect.x + 0.875 * footage.rect.width,
      footage.rect.y + 0.045 * footage.rect.height,
    );
    expect(r + g + b).toBeLessThan(30);
  });

  it('adds the watermark only when the spec asks for it', async () => {
    const element = watermarkElement('16:9');
    const x = element.rect.x + element.rect.width / 2;
    const y = element.rect.y + 6;
    const marked = await pixel(
      await frame('wm-on', { template: 'improvements', watermark: true }, 330),
      x,
      y,
    );
    const clean = await pixel(
      await frame('wm-off', { template: 'improvements', watermark: false }, 330),
      x,
      y,
    );
    expect(marked).not.toEqual(clean);
    expect(marked[0] + marked[1] + marked[2]).toBeLessThan(120);
  });

  it('renders a transparent watermark overlay for ffmpeg outputs', async () => {
    const output = join(dir, 'watermark.png');
    await renderWatermark({ serveUrl, output });
    const { data, info } = await sharp(output)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(info.channels).toBe(4);
    expect(data[3]).toBe(0);
    expect(data[((info.height >> 1) * info.width + (info.width >> 1)) * 4 + 3]).toBeGreaterThan(
      200,
    );
  });
});

describe('stills', () => {
  it('renders 5 carousel pages at 1080×1350', async () => {
    const result = await renderCarousel({
      serveUrl,
      props: props({ ratio: '4:5', watermark: true }),
      outDir: join(dir, 'carousel'),
    });
    expect(result.pages).toHaveLength(5);
    for (const page of result.pages) {
      const meta = await sharp(page).metadata();
      expect({ width: meta.width, height: meta.height }).toEqual({ width: 1080, height: 1350 });
    }
  });

  it('renders image cards at 1920×1080 and 1080×1350', async () => {
    for (const ratio of ['16:9', '4:5'] as const) {
      const base = props();
      const output = join(dir, `card-${ratio.replace(':', 'x')}.png`);
      await renderImageCard({
        serveUrl,
        props: { ...base, spec: { ...base.spec, kind: 'image_card', ratio } },
        output,
      });
      const meta = await sharp(output).metadata();
      expect({ width: meta.width, height: meta.height }).toEqual(BASE_SIZE[ratio]);
    }
  });
});

describe('full video', () => {
  it('renders a 12 s 720p H.264 video with overlapping transitions and a flash', async () => {
    const output = join(dir, 'video.mp4');
    const base = props({ resolution: '720p' });
    const transitions = ['cut', 'iris', 'flash', 'push-up'] as const;
    const storyboard = StoryboardSchema.parse({
      ...base.storyboard,
      scenes: base.storyboard.scenes.map((scene, index) => ({
        ...scene,
        shot: {
          entrance: 'settle',
          text: 'blur-rise',
          transition: transitions[index] ?? 'cut',
          ...(scene.source === undefined ? {} : { camera: 'glide', framing: 'framed' }),
        },
      })),
    });
    expect(totalFrames(storyboard)).toBe(360);
    const result = await renderVideo({ serveUrl, props: { ...base, storyboard }, output });
    const { stdout } = await runTool(DEFAULT_TOOLS.ffprobe, [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=codec_name,width,height,r_frame_rate:format=duration',
      '-of',
      'json',
      output,
    ]);
    const info = JSON.parse(stdout) as {
      streams: { codec_name: string; width: number; height: number; r_frame_rate: string }[];
      format: { duration: string };
    };
    expect(info.streams[0]).toMatchObject({
      codec_name: 'h264',
      width: 1280,
      height: 720,
      r_frame_rate: '30/1',
    });
    expect(Number(info.format.duration)).toBeCloseTo(12, 0);
    expect(result.seconds).toBeGreaterThan(0);
  });
});

describe('renderKit end to end (Stage map S4 exit check)', () => {
  it('writes only the selected formats: free-plan 16:9 video with CC0 music, cover, GIF and silent MP4', async () => {
    const sample = sampleProps();
    const [track] = musicTracks();
    const click = sfxFor('click');
    if (track === undefined) {
      throw new Error('the CC0 library has no tracks');
    }
    const placement = musicPlacement(track, 6000, 12_000);
    const outDir = join(dir, 'kit-out');
    const input: RenderKitInput = {
      storyboard: sample.storyboard,
      brandKit: sample.brandKit,
      selection: {
        videoRatios: ['16:9'],
        carousel: false,
        imageCardRatios: [],
        gif: true,
        copyPlatforms: ['x'],
        changelog: true,
        newsletter: false,
        locales: ['en'],
      },
      plan: 'free',
      assets: {
        [SAMPLE_ASSET_ID]: {
          path: recording,
          kind: 'recording',
          width: 1280,
          height: 720,
          durationMs: 8000,
        },
      },
      assetRoot: dir,
      outDir,
      workDir: join(dir, 'kit-work'),
      audio: {
        music: { path: track.src, offsetMs: placement?.offsetMs ?? 0 },
        ...(click === undefined ? {} : { click: click.src }),
      },
    };
    const deps = { ...DEFAULT_RENDER_DEPS, bundle: () => Promise.resolve(serveUrl) };
    const result = await renderKit(input, deps);
    // In render order (`renderOrder`, T16 C): the ffmpeg clips first, then the video and its cover. This test kept
    // the order before T16 C until T46 ran the render tests again.
    expect(result.files.map((file) => file.kind)).toEqual([
      'gif',
      'silent_mp4',
      'video',
      'thumbnail',
    ]);
    expect((await readdir(outDir)).length).toBe(4);
    const cover = result.files.find((file) => file.kind === 'thumbnail');
    const meta = await sharp(cover?.path).metadata();
    expect({ width: meta.width, height: meta.height }).toEqual({ width: 1280, height: 720 });
    // The video carries the mixed audio at the -14 LUFS target (PRD F-9).
    const video = result.files.find((file) => file.kind === 'video');
    const loudness = await measureLoudness(video?.path ?? '');
    expect(Math.abs(loudness.integratedLufs + 14)).toBeLessThanOrEqual(1);
    const gif = result.files.find((file) => file.kind === 'gif');
    expect(gif?.bytes).toBeGreaterThan(0);
    expect(gif?.bytes).toBeLessThan(GIF_MAX_BYTES);
    expect(result.renderSeconds).toBeGreaterThan(0);

    const again = await renderKit(input, deps);
    expect(again.files.every((file) => file.reused)).toBe(true);
    expect(again.files.map((file) => file.path)).toEqual(result.files.map((file) => file.path));
  });
});
