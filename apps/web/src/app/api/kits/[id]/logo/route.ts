import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { NextResponse } from 'next/server';

import { jobLogoPath } from '../../../../../lib/jobs';
import { scoped } from '../../../../../lib/scope';

// GET /api/kits/:id/logo: the kit's brand logo (captured from the site or uploaded); the acting workspace's kits only.

export function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return scoped(async (scope) => {
    const { id } = await context.params;
    const url = await jobLogoPath(id, scope.store);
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
  });
}
