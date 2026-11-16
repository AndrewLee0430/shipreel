import { NextResponse } from 'next/server';
import { TextEditsSchema } from '@shipreel/schema';
import { z } from 'zod';

import { editPreview } from '../../../../../lib/jobs';
import { scoped } from '../../../../../lib/scope';

// POST /api/kits/:id/preview {edits}: an edit in the 20 s preview (T16, PRD F-5). It pauses the countdown at once and
// saves the edit as a new brief version (limits, guardrails, typed numbers as facts); an empty edit only pauses.
// Answers with the preview as it now stands, or 409 when the kit has no open preview (a kit of another workspace has
// none here, S7-W5).

const BodySchema = z.object({ edits: TextEditsSchema.default({}) });

export function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  return scoped(async (scope) => {
    const { id } = await context.params;
    const body = BodySchema.safeParse(await request.json().catch(() => ({})));
    if (!body.success) {
      return NextResponse.json(
        { error: 'That edit is not one the preview takes.' },
        { status: 400 },
      );
    }
    const outcome = await editPreview(id, body.data.edits, scope.store);
    return outcome.ok
      ? NextResponse.json(outcome.preview)
      : NextResponse.json({ error: outcome.error }, { status: 409 });
  });
}
