import { NextResponse } from 'next/server';

import { fileResponse } from '../../../../../../lib/files';
import { jobFilePath } from '../../../../../../lib/jobs';
import { scoped } from '../../../../../../lib/scope';

// GET /api/kits/:id/files/<name>: one deliverable or preview still of the job. Only files the job reported are
// served (no traversal, nothing else from the folder), and only of a kit of the acting workspace (S7-W5). Byte ranges
// are answered with 206, so videos can seek.

export function GET(
  request: Request,
  context: { params: Promise<{ id: string; path: string[] }> },
): Promise<Response> {
  return scoped(async (scope) => {
    const { id, path } = await context.params;
    const name = path.join('/');
    const file = await jobFilePath(id, name, scope.store);
    if (file === undefined) {
      return NextResponse.json({ error: 'No such file.' }, { status: 404 });
    }
    return fileResponse(file, name, request.headers.get('range'));
  });
}
