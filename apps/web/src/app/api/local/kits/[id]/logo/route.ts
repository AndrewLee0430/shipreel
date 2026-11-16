import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { NextResponse } from 'next/server';

import { jobLogoPath } from '../../../../../../lib/jobs';

// GET /api/local/kits/:id/logo: the brand logo of a kit of the UX3 founder tool (local dev workspace only).

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await context.params;
  const url = await jobLogoPath(id);
  if (url === undefined) {
    return NextResponse.json({ error: 'No logo.' }, { status: 404 });
  }
  const path = fileURLToPath(url);
  const bytes = await readFile(path);
  return new Response(new Uint8Array(bytes), {
    headers: {
      'content-type': path.toLowerCase().endsWith('.svg') ? 'image/svg+xml' : 'image/png',
      'cache-control': 'no-store',
    },
  });
}
