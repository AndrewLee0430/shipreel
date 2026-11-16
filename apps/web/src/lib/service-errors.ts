import { NextResponse } from 'next/server';

// Infrastructure errors of the routes that need the local services (S7-W3): the database or storage not reachable
// (docker compose down) or not configured. Answered as JSON 503 whose message gives the root cause (a query error
// wraps it: "Failed query: …" hides a refused connection) and the step that fixes it.

/** The innermost error message: drizzle and the AWS SDK wrap the network or SQL error in `cause`. */
export function rootCause(error: unknown): string {
  let current: unknown = error;
  for (let depth = 0; depth < 5; depth += 1) {
    const cause = current instanceof Error ? current.cause : undefined;
    if (cause === undefined || cause === null) {
      break;
    }
    current = cause;
  }
  if (current instanceof AggregateError && current.errors.length > 0) {
    current = current.errors[0];
  }
  return current instanceof Error ? current.message : String(current);
}

/** What to do about it, by the root cause. */
export function serviceHint(cause: string): string {
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|connect /i.test(cause)) {
    return 'The local database or storage is not reachable: start Docker Desktop, then docker compose up -d';
  }
  if (/relation .* does not exist/i.test(cause)) {
    return 'The database has no tables yet: run pnpm db:migrate';
  }
  if (/NoSuchBucket/i.test(cause)) {
    return 'The storage bucket is missing: run docker compose up -d (its minio-init job creates it)';
  }
  if (/InvalidAccessKeyId|SignatureDoesNotMatch|password authentication failed/i.test(cause)) {
    return 'The credentials in .env do not match docker-compose.yml (DATABASE_URL, R2_*)';
  }
  return 'This needs the local database and storage (docker compose up -d, then pnpm db:migrate)';
}

export function servicesErrorResponse(error: unknown): NextResponse {
  if (error instanceof Error && error.name === 'EnvError') {
    return NextResponse.json({ error: error.message }, { status: 503 });
  }
  const cause = rootCause(error);
  return NextResponse.json({ error: `${serviceHint(cause)}. (${cause})` }, { status: 503 });
}
