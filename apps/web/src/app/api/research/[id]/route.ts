import { NextResponse } from 'next/server';

import { getResearch } from '../../../../lib/research';
import { scoped } from '../../../../lib/scope';

// GET /api/research/:id: the research snapshot the angles page polls; the acting workspace's runs only (S7-W5).

export function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return scoped(async (scope) => {
    const { id } = await context.params;
    const job = getResearch(id, scope.research);
    return job === undefined
      ? NextResponse.json({ error: 'No such research run.' }, { status: 404 })
      : NextResponse.json(job);
  });
}
