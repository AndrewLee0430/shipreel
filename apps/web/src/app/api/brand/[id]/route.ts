import { NextResponse } from 'next/server';

import { getBrand } from '../../../../lib/brand';
import { scoped } from '../../../../lib/scope';

// GET /api/brand/:id: the website capture the brand bar polls; the acting workspace's captures only (S7-W5).

export function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return scoped(async (scope) => {
    const { id } = await context.params;
    const brand = getBrand(id, scope.brand);
    return brand === undefined
      ? NextResponse.json({ error: 'No such capture.' }, { status: 404 })
      : NextResponse.json(brand);
  });
}
