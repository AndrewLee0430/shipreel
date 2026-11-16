import { describe, expect, it } from 'vitest';

import { rootCause, servicesErrorResponse, serviceHint } from './service-errors';

// The 503 of a route whose services are down names the root cause and the step that fixes it (2026-11-10: the founder
// saw only drizzle's "Failed query: insert into workspaces…" while Docker's containers had exited).

describe('services error answer', () => {
  it('gives the wrapped cause of a failed query and what to start', async () => {
    const refused = Object.assign(
      new AggregateError([new Error('connect ECONNREFUSED 127.0.0.1:5433')], ''),
      { code: 'ECONNREFUSED' },
    );
    const query = new Error(
      'Failed query: insert into "workspaces" … params: ws_dev,Dev workspace',
      {
        cause: refused,
      },
    );
    expect(rootCause(query)).toBe('connect ECONNREFUSED 127.0.0.1:5433');
    const response = servicesErrorResponse(query);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error:
        'The local database or storage is not reachable: start Docker Desktop, then docker compose up -d. (connect ECONNREFUSED 127.0.0.1:5433)',
    });
  });

  it('names the step for missing tables, a missing bucket and wrong credentials', () => {
    expect(serviceHint('relation "workspaces" does not exist')).toMatch(/pnpm db:migrate/);
    expect(serviceHint('NoSuchBucket: The specified bucket does not exist')).toMatch(/minio-init/);
    expect(serviceHint('password authentication failed for user "shipreel"')).toMatch(
      /docker-compose\.yml/,
    );
  });

  it('passes a missing variable through as it is', async () => {
    const missing = Object.assign(
      new Error('Missing required environment variable: DATABASE_URL.'),
      {
        name: 'EnvError',
      },
    );
    expect(await servicesErrorResponse(missing).json()).toEqual({
      error: 'Missing required environment variable: DATABASE_URL.',
    });
  });
});
