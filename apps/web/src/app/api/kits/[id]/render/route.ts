import { NextResponse } from 'next/server';

import { renderNow } from '../../../../../lib/jobs';
import { scoped } from '../../../../../lib/scope';

// POST /api/kits/:id/render: "Render now" (T16, PRD principle 3). Refused (409) while a red flag in the preview is
// still open, or when the kit has no open preview (closed already, or a kit of another workspace, S7-W5).

export function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return scoped(async (scope) => {
    const { id } = await context.params;
    const outcome = await renderNow(id, scope.store);
    return outcome.ok
      ? NextResponse.json({ ok: true })
      : NextResponse.json({ error: outcome.error }, { status: 409 });
  });
}
