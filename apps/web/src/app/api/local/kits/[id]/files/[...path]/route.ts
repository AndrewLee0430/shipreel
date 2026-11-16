import { NextResponse } from 'next/server';

import { fileResponse } from '../../../../../../../lib/files';
import { jobFilePath } from '../../../../../../../lib/jobs';

// GET /api/local/kits/:id/files/<name>: one deliverable of a kit of the UX3 founder tool (local dev workspace only).

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string; path: string[] }> },
): Promise<Response> {
  const { id, path } = await context.params;
  const name = path.join('/');
  const file = await jobFilePath(id, name);
  if (file === undefined) {
    return NextResponse.json({ error: 'No such file.' }, { status: 404 });
  }
  return fileResponse(file, name, request.headers.get('range'));
}
