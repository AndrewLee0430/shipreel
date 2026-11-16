import { NextResponse } from 'next/server';

import { outRoot, realDeps, realResearchDeps } from '../../../../lib/deps';
import {
  FormError,
  kitOptionsFromTurn,
  researchOptionsFromTurn,
  turnInputs,
} from '../../../../lib/form';
import { pipeline } from '../../../../lib/pipeline';
import { startResearch } from '../../../../lib/research';
import { routeTurn } from '../../../../lib/turns';

// POST /api/local/turns (multipart): one thread turn. `action` = create | angles | edit. "create" runs the intent router
// on the text (one cheap call, logged with its latency) and then starts a kit, applies an edit to the last kit,
// starts the angles research, or answers with a question; "angles" starts the research directly; "edit" applies
// a follow-up chip. Nothing long runs inside the request.

export async function POST(request: Request): Promise<NextResponse> {
  const { ArgsError, EnvError } = await pipeline();
  const form = await request.formData();
  try {
    const result = await routeTurn(form, {
      outRoot: outRoot(),
      kitDeps: realDeps,
      researchDeps: realResearchDeps,
      turnInputs,
      kitOptionsFromTurn,
      researchOptionsFromTurn,
      startResearch,
    });
    return NextResponse.json(result, { status: 202 });
  } catch (error) {
    if (error instanceof ArgsError || error instanceof EnvError || error instanceof FormError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }
}
