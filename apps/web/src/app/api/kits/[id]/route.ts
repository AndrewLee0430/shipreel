import { NextResponse } from 'next/server';

import { getJob } from '../../../../lib/jobs';
import { scoped } from '../../../../lib/scope';
import { servicesErrorResponse } from '../../../../lib/service-errors';

// GET /api/kits/:id: the job snapshot the UX4 pages poll; a kit of another workspace is not found (S7-W5).

export function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return scoped(async (scope) => {
    const { id } = await context.params;
    try {
      const job = await getJob(id, scope.store);
      return job === undefined
        ? NextResponse.json({ error: 'No such kit.' }, { status: 404 })
        : NextResponse.json(job);
    } catch (error) {
      return servicesErrorResponse(error);
    }
  });
}
