import { NextResponse } from 'next/server';

import { scoped } from '../../../../../lib/scope';
import { servicesErrorResponse } from '../../../../../lib/service-errors';
import { resumeUpload, SignedUploadError } from '../../../../../lib/signed-uploads';

// GET /api/uploads/signed/:id: resumes an interrupted upload (W4): the parts storage already holds, and a fresh
// presigned URL for each part still missing. 404 for an unknown upload (another workspace's included, S7-W5), 409 for
// one already finished.

export function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return scoped(async (scope) => {
    const { id } = await context.params;
    try {
      return NextResponse.json(await resumeUpload(id, await scope.uploadDeps()));
    } catch (error) {
      if (error instanceof SignedUploadError) {
        return NextResponse.json({ error: error.message }, { status: error.status });
      }
      return servicesErrorResponse(error);
    }
  });
}
