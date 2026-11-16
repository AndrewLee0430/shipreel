import { NextResponse } from 'next/server';

import { scoped } from '../../../../lib/scope';
import { servicesErrorResponse } from '../../../../lib/service-errors';
import { SignedUploadError, SignRequestSchema, signUpload } from '../../../../lib/signed-uploads';

// POST /api/uploads/signed {kind, name, contentType, bytes}: starts a resumable upload (S7-W3 W4, ARCH §10). The file's
// kind, extension, content type and size are checked before anything is signed (PRD F-2 limits); the answer (201)
// holds the asset id, the part size and a presigned URL per part (15 min). No file bytes pass through this route. The
// object key and the asset row carry the acting workspace (S7-W5).

export function POST(request: Request): Promise<Response> {
  return scoped(async (scope) => {
    const body = SignRequestSchema.safeParse(await request.json().catch(() => undefined));
    if (!body.success) {
      return NextResponse.json({ error: 'Say which file to upload.' }, { status: 400 });
    }
    try {
      return NextResponse.json(await signUpload(body.data, await scope.uploadDeps()), {
        status: 201,
      });
    } catch (error) {
      if (error instanceof SignedUploadError) {
        return NextResponse.json({ error: error.message }, { status: error.status });
      }
      return servicesErrorResponse(error);
    }
  });
}
