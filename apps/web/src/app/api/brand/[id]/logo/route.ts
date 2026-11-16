import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { NextResponse } from 'next/server';

import { brandLogoUrl } from '../../../../../lib/brand';
import { scoped } from '../../../../../lib/scope';

// GET /api/brand/:id/logo: the logo captured from the website, for the brand bar; the acting workspace's captures
// only (S7-W5).

export function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return scoped(async (scope) => {
    const { id } = await context.params;
    const url = brandLogoUrl(id, scope.brand);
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
