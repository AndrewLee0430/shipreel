import { NextResponse } from 'next/server';

import { scoped } from '../../../../../../lib/scope';
import { servicesErrorResponse } from '../../../../../../lib/service-errors';
import { completeUpload, SignedUploadError } from '../../../../../../lib/signed-uploads';

// POST /api/uploads/signed/:id/complete: once every part is stored, joins them, copies the file into the workspace's
// folder and validates it again with ffprobe (PRD F-2); the answer is the file's chip, ready for a kit. 404 for an
// unknown upload (another workspace's included, S7-W5), 409 while a part is missing (resume first), 422 for a file
// that fails validation (it is deleted).

export function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return scoped(async (scope) => {
    const { id } = await context.params;
    try {
      return NextResponse.json({ chip: await completeUpload(id, await scope.uploadDeps()) });
    } catch (error) {
      if (error instanceof SignedUploadError) {
        return NextResponse.json({ error: error.message }, { status: error.status });
      }
      return servicesErrorResponse(error);
    }
  });
}
