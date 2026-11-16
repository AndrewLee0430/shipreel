import { NextResponse } from 'next/server';

import { versionDownloads } from '../../../../../lib/jobs';
import { scoped } from '../../../../../lib/scope';
import { zipStream } from '../../../../../lib/zip';

// GET /api/kits/:id/zip?version=v2: "Download all (.zip)" of one version (S7-W2 R2, PRD F-7): every file of that
// version, streamed into the zip while the response is read. 404 for an unknown kit or version, and for a kit of
// another workspace (S7-W5).

export function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return scoped(async (scope) => {
    const { id } = await context.params;
    const versionId = new URL(request.url).searchParams.get('version') ?? '';
    const entries = await versionDownloads(id, versionId, scope.store);
    if (entries === undefined) {
      return NextResponse.json({ error: 'No such version.' }, { status: 404 });
    }
    return new Response(zipStream(entries), {
      headers: {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename="${id}-${versionId}.zip"`,
        'cache-control': 'no-store',
      },
    });
  });
}
