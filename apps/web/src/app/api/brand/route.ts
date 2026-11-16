import { NextResponse } from 'next/server';
import { z } from 'zod';

import { realBrandCapture, startBrandCapture } from '../../../lib/brand';
import { normalizeUrl } from '../../../lib/home';
import { pipeline } from '../../../lib/pipeline';
import { scoped } from '../../../lib/scope';

// POST /api/brand {url}: the UX4 brand bar captures the website on blur or Enter (PRD §6). The capture runs in the
// background; the bar polls GET /api/brand/:id. `https://` is added when missing. The capture belongs to the acting
// workspace (S7-W5).

const BodySchema = z.object({ url: z.string().trim().min(1).max(2000) });

export function POST(request: Request): Promise<Response> {
  return scoped(async (scope) => {
    const { EnvError } = await pipeline();
    const body = BodySchema.safeParse(await request.json().catch(() => undefined));
    if (!body.success) {
      return NextResponse.json({ error: 'Type your website first.' }, { status: 400 });
    }
    try {
      const capture = await realBrandCapture();
      return NextResponse.json(
        startBrandCapture(normalizeUrl(body.data.url), capture, scope.root, scope.brand),
        { status: 202 },
      );
    } catch (error) {
      if (error instanceof EnvError) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      throw error;
    }
  });
}
