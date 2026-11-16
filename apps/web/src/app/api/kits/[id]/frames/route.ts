import { NextResponse } from 'next/server';

import { kitFrames } from '../../../../../lib/jobs';
import { scoped } from '../../../../../lib/scope';

// GET /api/kits/:id/frames: what the Review masks dialog edits (S7-W2 R1, PRD F-5): per asset of the kit, its ingest
// frames (a screenshot is its own frame) and the boxes it has now. 404 for an unknown or unfinished kit, and for a kit
// of another workspace (S7-W5).

export function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return scoped(async (scope) => {
    const { id } = await context.params;
    const frames = await kitFrames(id, scope.store);
    return frames === undefined
      ? NextResponse.json({ error: 'No such kit.' }, { status: 404 })
      : NextResponse.json(frames);
  });
}
