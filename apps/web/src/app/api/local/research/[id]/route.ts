import { NextResponse } from 'next/server';

import { getResearch } from '../../../../../lib/research';

// GET /api/local/research/:id: the research snapshot the UX3 founder tool polls (local dev workspace only).

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await context.params;
  const job = getResearch(id);
  return job === undefined
    ? NextResponse.json({ error: 'No such research run.' }, { status: 404 })
    : NextResponse.json(job);
}
