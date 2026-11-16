import { NextResponse } from 'next/server';

import { envStatus } from '../../../../lib/deps';

// GET /api/local/env: what is missing (env vars, ffmpeg), for the banner above the thread. The checks run in parallel with
// 3 s each and are cached for the dev session; the page never waits on this route.

export async function GET(): Promise<NextResponse> {
  return NextResponse.json(await envStatus());
}
