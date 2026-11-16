import { describe, expect, it } from 'vitest';

import type { EnvChecks, EnvStatus } from './deps';
import { CACHE_KEY, checkEnv, envStatus, timed } from './deps';

// The startup banner's checks (UX3.1: the first /api/env took 44 s): parallel, a time limit each, cached.

const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

describe('environment checks', () => {
  it('runs the checks in parallel and reports a check that hangs as slow instead of waiting for it', async () => {
    const started = Date.now();
    const checks: EnvChecks = {
      mock: () => Promise.resolve(true),
      config: (area) => (area === 'capture' ? never() : Promise.resolve(['LLM_API_KEY'])),
      tool: (name) =>
        name === 'ffprobe'
          ? new Promise((done) => {
              setTimeout(() => {
                done(false);
              }, 40);
            })
          : new Promise((done) => {
              setTimeout(() => {
                done(true);
              }, 40);
            }),
    };
    const status = await checkEnv(checks, 150);
    const elapsed = Date.now() - started;
    expect(status).toEqual({
      mock: true,
      ai: ['LLM_API_KEY'],
      capture: [],
      tools: ['ffprobe'],
      slow: ['capture'],
    });
    // One time limit for all of them, not one after another.
    expect(elapsed).toBeLessThan(600);
  });

  it('timed: a value in time, slow after the limit', async () => {
    expect(await timed(() => Promise.resolve(3), 50)).toEqual({ value: 3, slow: false });
    expect(await timed(never, 20)).toEqual({ slow: true });
  });

  it('checks once per session, asks again after a slow answer or an error', async () => {
    const holder: { [CACHE_KEY]?: Promise<EnvStatus> } = {};
    let runs = 0;
    const done: EnvStatus = { mock: false, ai: [], capture: [], tools: [], slow: [] };
    const run = (status: EnvStatus) => () => {
      runs += 1;
      return Promise.resolve(status);
    };
    await Promise.all([envStatus(run(done), holder), envStatus(run(done), holder)]);
    await envStatus(run(done), holder);
    expect(runs).toBe(1);

    const other: { [CACHE_KEY]?: Promise<EnvStatus> } = {};
    runs = 0;
    await envStatus(run({ ...done, slow: ['ffmpeg'] }), other);
    await envStatus(run(done), other);
    await envStatus(run(done), other);
    expect(runs).toBe(2);

    const failing: { [CACHE_KEY]?: Promise<EnvStatus> } = {};
    await expect(envStatus(() => Promise.reject(new Error('boom')), failing)).rejects.toThrow(
      'boom',
    );
    expect(failing[CACHE_KEY]).toBeUndefined();
  });
});
