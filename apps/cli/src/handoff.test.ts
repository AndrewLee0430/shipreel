import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { continueArgv, continueCommand, pendingRequests, resumeStepAfter } from './handoff.js';

// The CLI side of handoff mode (D48): what waits for the agent and how the kit continues after exit code 5.

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'shipreel-handoff-cli-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const step = async (name: string, data: object = {}, old = false): Promise<void> => {
  await mkdir(join(dir, 'steps'), { recursive: true });
  const path = join(dir, 'steps', `${name}.json`);
  await writeFile(path, JSON.stringify({ step: name, data }));
  if (old) {
    const past = new Date('2026-01-01T00:00:00Z');
    await utimes(path, past, past);
  }
};

describe('pendingRequests', () => {
  it('lists the requests without an answer file, sorted; none for a missing folder', async () => {
    await writeFile(join(dir, 'copy-1.request.json'), '{}');
    await writeFile(join(dir, 'brief-1.request.json'), '{}');
    await writeFile(join(dir, 'brief-1.answer.json'), '{}');
    await writeFile(join(dir, 'analyze-1.answer.rejected-1.json'), '{}');
    expect(await pendingRequests(dir)).toEqual([join(dir, 'copy-1.request.json')]);
    expect(await pendingRequests(join(dir, 'nothing'))).toEqual([]);
  });
});

describe('resumeStepAfter', () => {
  it('resumes after the steps this run wrote: copy once the render is saved', async () => {
    const started = Date.now();
    await step('ingest.upload');
    await step('analyze');
    expect(await resumeStepAfter(join(dir, 'steps'), started, undefined)).toBe('brief');
    await step('brief', { sceneText: {} });
    expect(await resumeStepAfter(join(dir, 'steps'), started, undefined)).toBe('storyboard');
    await step('storyboard');
    await step('render');
    await step('media.derive');
    expect(await resumeStepAfter(join(dir, 'steps'), started, undefined)).toBe('copy');
  });

  it('a text-only kit continues at copy right after its brief', async () => {
    const started = Date.now();
    await step('ingest.upload');
    await step('analyze');
    await step('brief', { claim: 'x' });
    expect(await resumeStepAfter(join(dir, 'steps'), started, undefined)).toBe('copy');
  });

  it('ignores files left by an earlier run unless this run reused them', async () => {
    await step('ingest.upload', {}, true);
    await step('analyze', {}, true);
    await step('brief', { sceneText: {} }, true);
    const started = Date.now();
    expect(await resumeStepAfter(join(dir, 'steps'), started, undefined)).toBeUndefined();
    expect(await resumeStepAfter(join(dir, 'steps'), started, 'brief')).toBe('brief');
    expect(await resumeStepAfter(join(dir, 'steps'), started, 'storyboard')).toBe('storyboard');
  });
});

describe('continueCommand', () => {
  it('repeats the arguments, replacing --from, and quotes what the shell would split', () => {
    expect(
      continueCommand(
        ['--update', 'notes/My Release.md', '--from', 'analyze', '--brain', 'agent'],
        'copy',
      ),
    ).toBe('pnpm cli kit --update "notes/My Release.md" --brain agent --from copy');
    expect(continueCommand(['--update', 'u.md', '--from=brief'], undefined)).toBe(
      'pnpm cli kit --update u.md',
    );
  });
});

describe('T42: pending since this run, continue as argv', () => {
  it('pendingRequests(dir, sinceMs) leaves out questions an earlier run wrote and this one did not ask', async () => {
    await writeFile(join(dir, 'copy-1.request.json'), '{}');
    const past = new Date('2026-01-01T00:00:00Z');
    await utimes(join(dir, 'copy-1.request.json'), past, past);
    const started = Date.now();
    await writeFile(join(dir, 'copy-2.request.json'), '{}');
    expect(await pendingRequests(dir, started)).toEqual([join(dir, 'copy-2.request.json')]);
    expect(await pendingRequests(dir)).toHaveLength(2);
  });

  it('continueArgv keeps the arguments as an array; --json continues with pnpm -s', () => {
    expect(continueArgv(['--update', 'a b.md', '--json', '--from', 'brief'], 'copy')).toEqual([
      'pnpm',
      '-s',
      'cli',
      'kit',
      '--update',
      'a b.md',
      '--json',
      '--from',
      'copy',
    ]);
    expect(continueArgv(['--update', 'u.md'], undefined)).toEqual([
      'pnpm',
      'cli',
      'kit',
      '--update',
      'u.md',
    ]);
  });
});
