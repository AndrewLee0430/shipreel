import { NextResponse } from 'next/server';

import { getJob } from '../../../../../lib/jobs';
import { servicesErrorResponse } from '../../../../../lib/service-errors';

// GET /api/local/kits/:id: the job snapshot the UX3 founder tool's thread polls. Unauthenticated and local (C3): it
// only ever reads the local dev workspace.

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await context.params;
  try {
    const job = await getJob(id);
    return job === undefined
      ? NextResponse.json({ error: 'No such kit.' }, { status: 404 })
      : NextResponse.json(job);
  } catch (error) {
    return servicesErrorResponse(error);
  }
}
