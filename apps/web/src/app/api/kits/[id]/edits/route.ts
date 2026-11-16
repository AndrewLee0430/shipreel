import { NextResponse } from 'next/server';

import { kitEditsOf, ResultsEditSchema } from '../../../../../lib/edits';
import { applyEdits, getJob } from '../../../../../lib/jobs';
import { scoped } from '../../../../../lib/scope';

// POST /api/kits/:id/edits {change}: one change from the results page (S7-W2, PRD §6 結果頁): music, transitions, an
// added format, masks, text Apply or a hook switch. The body is checked, the change starts in the background as a new
// version (R2) and the answer is 202 with its edit and version ids; a text edit's refused fields come back with it.
// 400 for a body the page never sends, 404 for an unknown kit (another workspace's included, S7-W5), 409 while the kit
// (or a previous change) is not done, or when the change changes nothing.

export function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return scoped(async (scope) => {
    const { id } = await context.params;
    const body = ResultsEditSchema.safeParse(await request.json().catch(() => undefined));
    if (!body.success) {
      return NextResponse.json(
        { error: 'That change is not one the results page makes.' },
        { status: 400 },
      );
    }
    if ((await getJob(id, scope.store)) === undefined) {
      return NextResponse.json({ error: 'No such kit.' }, { status: 404 });
    }
    const outcome = await applyEdits(id, kitEditsOf(body.data), scope.store);
    return outcome.ok
      ? NextResponse.json(outcome, { status: 202 })
      : NextResponse.json(outcome, { status: 409 });
  });
}
