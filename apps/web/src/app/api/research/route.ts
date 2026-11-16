import { NextResponse } from 'next/server';

import { researchOptionsFromHome } from '../../../lib/create';
import { realResearchDeps } from '../../../lib/deps';
import { FormError } from '../../../lib/form';
import { KitRequestSchema } from '../../../lib/home';
import { pipeline } from '../../../lib/pipeline';
import { startResearch } from '../../../lib/research';
import { scoped } from '../../../lib/scope';

// POST /api/research (JSON, UX4): "Find 3 angles first" on home (PRD §6, F-4). Starts the angles research in the
// background; the page opens /angles/:id and polls GET /api/research/:id. The run, its folder and the uploads it reads
// belong to the acting workspace (S7-W5).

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
      const options = await researchOptionsFromHome(body.data, scope.root, scope.uploads);
      const research = startResearch(options, await realResearchDeps(options), scope.research);
      return NextResponse.json({ id: research.id }, { status: 202 });
    } catch (error) {
      if (error instanceof ArgsError || error instanceof EnvError || error instanceof FormError) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      throw error;
    }
  });
}
