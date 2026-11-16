import { basename } from 'node:path';

import { NextResponse } from 'next/server';

import { fileResponse } from '../../../../../../lib/files';
import { kitFramePath } from '../../../../../../lib/jobs';
import { scoped } from '../../../../../../lib/scope';

// GET /api/kits/:id/frames/:index: one ingest frame image for the mask review (S7-W2 R1). Only the kit's own frames,
// by position; nothing else from the folder, and nothing of another workspace's kit (S7-W5).

export function GET(
  request: Request,
  context: { params: Promise<{ id: string; index: string }> },
): Promise<Response> {
  return scoped(async (scope) => {
    const { id, index } = await context.params;
    const path = /^\d+$/.test(index)
      ? await kitFramePath(id, Number(index), scope.store)
      : undefined;
    if (path === undefined) {
      return NextResponse.json({ error: 'No such frame.' }, { status: 404 });
    }
    return fileResponse(path, basename(path), request.headers.get('range'));
  });
}
