import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { RenderKitDeps } from '@shipreel/compositions';
import { DEFAULT_RENDER_DEPS, SAMPLE_ASSET_ID, sampleProps } from '@shipreel/compositions';
import { DEFAULT_TOOLS } from '@shipreel/media';
import { describe, expect, it } from 'vitest';

import { runMatrix } from './matrix.js';

describe('pnpm cli matrix', () => {
  it('re-renders a saved storyboard under each template and ratio, bundling once', async () => {
    const kitDir = await mkdtemp(join(tmpdir(), 'shipreel-matrix-kit-'));
    const outDir = await mkdtemp(join(tmpdir(), 'shipreel-matrix-'));
    const props = sampleProps();
    await mkdir(join(kitDir, 'steps'), { recursive: true });
    const save = (step: string, data: unknown) =>
      writeFile(join(kitDir, 'steps', `${step}.json`), JSON.stringify({ step, data }));
    await save('ingest.upload', {
      assets: [
        {
          id: SAMPLE_ASSET_ID,
          kind: 'recording',
          path: join(kitDir, 'work', 'assets', 'rec.mp4'),
          width: 1280,
          height: 720,
          durationMs: 8000,
        },
      ],
      brandKit: props.brandKit,
    });
    await save('storyboard', { storyboard: props.storyboard, flags: [] });

    const rendered: {
      template: string;
      version: string;
      ratio?: string;
      resolution: string;
      watermark: boolean;
    }[] = [];
    let bundles = 0;
    const render: RenderKitDeps = {
      ...DEFAULT_RENDER_DEPS,
      bundle: () => {
        bundles += 1;
        return Promise.resolve('bundle://fake');
      },
      serve: () =>
        Promise.resolve({
          origin: 'http://127.0.0.1:1',
          urlFor: (path: string) => path,
          close: () => Promise.resolve(),
        }),
      renderVideo: async ({ props: input, output }) => {
        rendered.push({
          template: input.storyboard.templateId,
          version: input.storyboard.templateVersion,
          ...(input.spec.ratio === undefined ? {} : { ratio: input.spec.ratio }),
          resolution: input.spec.resolution,
          watermark: input.spec.watermark,
        });
        await writeFile(output, 'video');
        return { path: output, seconds: 2 };
      },
      extractStill: async (_video, _atMs, output) => {
        await writeFile(output, 'cover');
        return output;
      },
    };
    const rows = await runMatrix(
      {
        kitDirs: [kitDir],
        outDir,
        plan: 'free',
        templates: ['feature-drop', 'integration'],
        ratios: ['16:9', '4:5'],
      },
      {
        render,
        tools: DEFAULT_TOOLS,
        log: () => undefined,
        probe: () => Promise.resolve({ width: 1280, height: 720, durationMs: 12_000 }),
      },
    );
    expect(bundles).toBe(1);
    expect(
      rendered.map((entry) => `${entry.template}@${entry.version} ${entry.ratio ?? ''}`),
    ).toEqual([
      'feature-drop@2.1.0 16:9',
      'feature-drop@2.1.0 4:5',
      'integration@2.1.0 16:9',
      'integration@2.1.0 4:5',
    ]);
    expect(rendered.every((entry) => entry.resolution === '720p' && entry.watermark)).toBe(true);
    expect(rows).toHaveLength(4);
    expect(rows[0]?.file).toMatch(/\/feature-drop\/video-16x9-en-\w+\.mp4$/);
    const table = await readFile(join(outDir, 'matrix.md'), 'utf8');
    expect(
      table.split('\n').filter((line) => line.startsWith('| ') && !line.startsWith('| Kit')),
    ).toHaveLength(4);
  });
});
