import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ConfigArea, EnvSource } from './env.js';
import {
  CONFIG_AREAS,
  ENV_VARS,
  EnvError,
  envPresence,
  loadBrainConfig,
  loadConfig,
} from './env.js';

/** ARCHITECTURE §16, in order, plus R2_ENDPOINT (local MinIO; BACKLOG D2). */
const ARCHITECTURE_16_VARS = [
  'DATABASE_URL',
  'REDIS_URL',
  'R2_ACCOUNT_ID',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'R2_BUCKET',
  'CLERK_PUBLISHABLE_KEY',
  'CLERK_SECRET_KEY',
  'PADDLE_API_KEY',
  'PADDLE_WEBHOOK_SECRET',
  'LLM_PROVIDER',
  'LLM_API_KEY',
  'LLM_MODEL_VISION',
  'LLM_MODEL_WRITER',
  'LLM_MODEL_CHEAP',
  'LLM_MODEL_JUDGE',
  'EVAL_MONTHLY_BUDGET_USD',
  'MOCK_LLM',
  'STORYBOARD_CRITIC',
  'ELEVENLABS_API_KEY',
  'CAPTURE_USER_AGENT',
  'REMOTION_LICENSE_KEY',
  'RESEND_API_KEY',
  'SENTRY_DSN',
  'POSTHOG_KEY',
  'LINKS_DOMAIN',
];
// Not in ARCHITECTURE §16 yet (BACKLOG Doc sync): the local MinIO endpoint and the Clerk webhook secret (S7-W5).
const EXTRA_VARS = ['R2_ENDPOINT', 'CLERK_WEBHOOK_SIGNING_SECRET'];

const FULL_ENV: EnvSource = {
  DATABASE_URL: 'postgres://shipreel:shipreel@localhost:5433/shipreel',
  REDIS_URL: 'redis://localhost:6379',
  R2_ACCOUNT_ID: 'acct123',
  R2_ACCESS_KEY_ID: 'key-id',
  R2_SECRET_ACCESS_KEY: 'secret',
  R2_BUCKET: 'shipreel-test',
  CLERK_PUBLISHABLE_KEY: 'pk_test',
  CLERK_SECRET_KEY: 'sk_test',
  PADDLE_API_KEY: 'paddle-key',
  PADDLE_WEBHOOK_SECRET: 'paddle-secret',
  LLM_API_KEY: 'or-key',
  LLM_MODEL_VISION: 'vendor/vision-model',
  LLM_MODEL_WRITER: 'vendor/writer-model',
  LLM_MODEL_CHEAP: 'vendor/cheap-model',
  LLM_MODEL_JUDGE: 'other-vendor/judge-model',
  CAPTURE_USER_AGENT: 'ShipReelBot/0.1 (+https://shipreel.example/bot)',
  RESEND_API_KEY: 're_test',
  LINKS_DOMAIN: 'go.example.com',
};

function loadError(areas: readonly ConfigArea[], env: EnvSource): EnvError {
  try {
    loadConfig(areas, env);
  } catch (error) {
    if (error instanceof EnvError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected loadConfig to throw');
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('ENV_VARS', () => {
  it('covers every ARCHITECTURE §16 variable plus R2_ENDPOINT, once each', () => {
    const names = ENV_VARS.map((spec) => spec.name);
    expect(new Set(names).size).toBe(names.length);
    expect([...names].sort()).toEqual([...ARCHITECTURE_16_VARS, ...EXTRA_VARS].sort());
  });

  it('matches .env.example exactly', () => {
    const example = readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8');
    const exampleNames = example
      .split(/\r?\n/)
      .map((line) => /^([A-Z0-9_]+)=/.exec(line)?.[1])
      .filter((name) => name !== undefined);
    expect([...exampleNames].sort()).toEqual(ENV_VARS.map((spec) => spec.name).sort());
  });

  it('documents the §16 defaults', () => {
    const defaults = Object.fromEntries(ENV_VARS.map((spec) => [spec.name, spec.defaultValue]));
    expect(defaults).toMatchObject({
      EVAL_MONTHLY_BUDGET_USD: '10',
      MOCK_LLM: 'false',
      STORYBOARD_CRITIC: 'false',
    });
  });

  it.each(CONFIG_AREAS)('agrees with the loader about which %s variables are required', (area) => {
    const expected = ENV_VARS.filter(
      (spec) => spec.area === area && spec.requirement !== 'optional',
    ).map((spec) => spec.name);
    if (expected.length === 0) {
      expect(() => loadConfig([area], {})).not.toThrow();
      return;
    }
    expect([...loadError([area], {}).missing].sort()).toEqual([...expected].sort());
  });
});

describe('loadConfig: missing and invalid variables', () => {
  it('throws naming the missing variable', () => {
    const error = loadError(['database'], {});
    expect(error.missing).toEqual(['DATABASE_URL']);
    expect(error.message).toBe(
      'Missing required environment variable: DATABASE_URL. See .env.example.',
    );
  });

  it('names every missing variable across the requested areas in one error', () => {
    const error = loadError(['database', 'queue', 'email'], {});
    expect(error.missing).toEqual(['DATABASE_URL', 'REDIS_URL', 'RESEND_API_KEY']);
    expect(error.message).toContain('DATABASE_URL, REDIS_URL, RESEND_API_KEY');
  });

  it('treats blank values as missing', () => {
    expect(loadError(['database'], { DATABASE_URL: '   ' }).missing).toEqual(['DATABASE_URL']);
  });

  it('names invalid values with the reason', () => {
    const error = loadError(['database', 'ai'], {
      DATABASE_URL: 'mysql://localhost/db',
      MOCK_LLM: 'yes',
    });
    expect(error.invalid).toEqual([
      {
        name: 'DATABASE_URL',
        reason: 'expected a URL starting with postgres:// or postgresql://',
      },
      { name: 'MOCK_LLM', reason: 'expected "true" or "false"' },
    ]);
    expect(error.message).toContain('Invalid environment variable MOCK_LLM');
  });

  it('checks only the requested areas', () => {
    const config = loadConfig(['capture'], { CAPTURE_USER_AGENT: FULL_ENV.CAPTURE_USER_AGENT });
    expect(Object.keys(config)).toEqual(['capture']);
  });

  it('reads process.env by default', () => {
    vi.stubEnv('CAPTURE_USER_AGENT', 'ShipReelBot/0.1 (+https://shipreel.example/bot)');
    expect(loadConfig(['capture']).capture.userAgent).toContain('ShipReelBot');
  });
});

describe('loadConfig: present variables', () => {
  it('loads every area from a complete environment', () => {
    const config = loadConfig(CONFIG_AREAS, FULL_ENV);
    expect(config.database.url).toBe(FULL_ENV.DATABASE_URL);
    expect(config.queue.redisUrl).toBe('redis://localhost:6379');
    expect(config.auth.clerkSecretKey).toBe('sk_test');
    expect(config.billing.paddleWebhookSecret).toBe('paddle-secret');
    expect(config.email.resendApiKey).toBe('re_test');
    expect(config.links.domain).toBe('go.example.com');
    expect(config.render.remotionLicenseKey).toBeUndefined();
    expect(config.observability).toEqual({ sentryDsn: undefined, posthogKey: undefined });
  });

  it('applies the defaults for EVAL_MONTHLY_BUDGET_USD, MOCK_LLM, STORYBOARD_CRITIC and LLM_PROVIDER', () => {
    const { ai, evals } = loadConfig(['ai', 'evals'], FULL_ENV);
    expect(evals.monthlyBudgetUsd).toBe(10);
    expect(ai.mock).toBe(false);
    expect(ai.storyboardCritic).toBe(false);
    expect(ai.provider).toBe('openrouter');
  });

  it('parses booleans and numbers', () => {
    const { ai, evals } = loadConfig(['ai', 'evals'], {
      ...FULL_ENV,
      STORYBOARD_CRITIC: 'TRUE',
      EVAL_MONTHLY_BUDGET_USD: '25.5',
    });
    expect(ai.storyboardCritic).toBe(true);
    expect(evals.monthlyBudgetUsd).toBe(25.5);
    expect(loadError(['evals'], { ...FULL_ENV, EVAL_MONTHLY_BUDGET_USD: '-1' }).invalid).toEqual([
      { name: 'EVAL_MONTHLY_BUDGET_USD', reason: 'expected a number ≥ 0' },
    ]);
  });
});

describe('loadConfig: area rules', () => {
  it('requires the LLM key and models unless MOCK_LLM=true', () => {
    expect(loadError(['ai', 'evals'], {}).missing).toEqual([
      'LLM_API_KEY',
      'LLM_MODEL_VISION',
      'LLM_MODEL_WRITER',
      'LLM_MODEL_CHEAP',
      'LLM_MODEL_JUDGE',
    ]);
    const { ai, evals } = loadConfig(['ai', 'evals'], { MOCK_LLM: 'true' });
    expect(ai.mock).toBe(true);
    expect(ai.apiKey).toBeUndefined();
    expect(evals.judgeModel).toBeUndefined();
  });

  it('loadBrainConfig("openrouter") needs the key and models; with them, or MOCK_LLM, it loads', () => {
    expect(() => loadBrainConfig('openrouter', {})).toThrow(EnvError);
    try {
      loadBrainConfig('openrouter', {});
    } catch (error) {
      expect((error as EnvError).missing).toEqual([
        'LLM_API_KEY',
        'LLM_MODEL_VISION',
        'LLM_MODEL_WRITER',
        'LLM_MODEL_CHEAP',
      ]);
    }
    const keyed = loadBrainConfig('openrouter', FULL_ENV);
    expect(keyed.brain).toBe('openrouter');
    expect(keyed.brain === 'openrouter' && keyed.ai.apiKey).toBe(FULL_ENV.LLM_API_KEY);
    const mocked = loadBrainConfig('openrouter', { MOCK_LLM: 'true' });
    expect(mocked.brain === 'openrouter' && mocked.ai.mock).toBe(true);
  });

  it('loadBrainConfig("agent") needs no key or model, with or without them set (D48)', () => {
    expect(loadBrainConfig('agent', {})).toEqual({
      brain: 'agent',
      ai: { provider: 'openrouter', storyboardCritic: false, elevenLabsApiKey: undefined },
    });
    const keyed = loadBrainConfig('agent', FULL_ENV);
    expect(keyed.brain).toBe('agent');
    expect(keyed.ai).not.toHaveProperty('apiKey');
    expect(keyed.ai).not.toHaveProperty('models');
    expect(() => loadBrainConfig('agent', { LLM_PROVIDER: 'openai' })).toThrow(EnvError);
  });

  it('accepts only openrouter as LLM_PROVIDER', () => {
    expect(loadConfig(['ai'], { ...FULL_ENV, LLM_PROVIDER: 'openrouter' }).ai.provider).toBe(
      'openrouter',
    );
    expect(loadError(['ai'], { ...FULL_ENV, LLM_PROVIDER: 'openai' }).invalid).toEqual([
      { name: 'LLM_PROVIDER', reason: 'expected "openrouter"' },
    ]);
  });

  it('derives the R2 endpoint from R2_ACCOUNT_ID', () => {
    expect(loadConfig(['storage'], FULL_ENV).storage.endpoint).toBe(
      'https://acct123.r2.cloudflarestorage.com',
    );
  });

  it('uses R2_ENDPOINT instead, and then does not need R2_ACCOUNT_ID (local MinIO)', () => {
    const { storage } = loadConfig(['storage'], {
      R2_ENDPOINT: 'http://localhost:9000',
      R2_ACCESS_KEY_ID: 'shipreel',
      R2_SECRET_ACCESS_KEY: 'shipreel-local-secret',
      R2_BUCKET: 'shipreel-local',
    });
    expect(storage).toEqual({
      endpoint: 'http://localhost:9000',
      accountId: undefined,
      accessKeyId: 'shipreel',
      secretAccessKey: 'shipreel-local-secret',
      bucket: 'shipreel-local',
    });
  });

  it('requires a contact URL in CAPTURE_USER_AGENT', () => {
    expect(loadError(['capture'], { CAPTURE_USER_AGENT: 'ShipReelBot/0.1' }).invalid).toEqual([
      { name: 'CAPTURE_USER_AGENT', reason: 'must include a contact URL (ARCHITECTURE §10)' },
    ]);
  });

  it('rejects a LINKS_DOMAIN with a scheme or path', () => {
    for (const domain of ['https://go.example.com', 'go.example.com/x']) {
      expect(loadError(['links'], { LINKS_DOMAIN: domain }).invalid[0]?.name, domain).toBe(
        'LINKS_DOMAIN',
      );
    }
    expect(loadConfig(['links'], { LINKS_DOMAIN: 'localhost:8787' }).links.domain).toBe(
      'localhost:8787',
    );
  });
});

describe('envPresence (T42 doctor)', () => {
  it('says set or missing, never the value; blank counts as missing', () => {
    const presence = envPresence(['LLM_API_KEY', 'LLM_MODEL_WRITER', 'LLM_MODEL_CHEAP'], {
      LLM_API_KEY: 'sk-secret-value',
      LLM_MODEL_WRITER: '   ',
    });
    expect(presence).toEqual({
      LLM_API_KEY: 'set',
      LLM_MODEL_WRITER: 'missing',
      LLM_MODEL_CHEAP: 'missing',
    });
    expect(JSON.stringify(presence)).not.toContain('secret');
  });
});
