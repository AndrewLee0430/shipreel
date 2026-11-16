import { NextResponse } from 'next/server';

import { kitOptionsFromHome } from '../../../lib/create';
import { realDeps } from '../../../lib/deps';
import { FormError } from '../../../lib/form';
import { KitRequestSchema } from '../../../lib/home';
import { startJob } from '../../../lib/jobs';
import { pipeline } from '../../../lib/pipeline';
import { scoped } from '../../../lib/scope';
import { servicesErrorResponse } from '../../../lib/service-errors';

// POST /api/kits (JSON, UX4): "Create kit" on home or "Use this angle" on the angles page. Writes the kit folder in
// the acting workspace's folder and starts the kit in the background with the 20 s preview (T16: it stops after the
// brief on the countdown); the page opens /kits/:id and polls GET /api/kits/:id. Nothing long runs inside the request.
// Only this workspace's uploads can be attached (S7-W5).

export function POST(request: Request): Promise<Response> {
  return scoped(async (scope) => {
    const { ArgsError, EnvError } = await pipeline();
    const body = KitRequestSchema.safeParse(await request.json().catch(() => undefined));
    if (!body.success) {
      return NextResponse.json(
        { error: body.error.issues.map((issue) => issue.message).join('; ') },
        { status: 400 },
      );
    }
    try {
      const options = await kitOptionsFromHome(body.data, scope.root, scope.uploads);
      const logoName =
        body.data.logoId === undefined ? undefined : (await scope.uploads(body.data.logoId))?.name;
      const job = await startJob(options, await realDeps(options), scope.store, logoName, {});
      return NextResponse.json({ id: job.id }, { status: 202 });
    } catch (error) {
      if (error instanceof ArgsError || error instanceof EnvError || error instanceof FormError) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      if (error instanceof Error && error.name === 'KitIdTakenError') {
        return NextResponse.json({ error: error.message }, { status: 409 });
      }
      return servicesErrorResponse(error);
    }
  });
}
