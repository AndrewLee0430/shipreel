import { verifyWebhook } from '@clerk/nextjs/webhooks';
import type { NextRequest } from 'next/server';

import { handleClerkWebhook } from '../../../../lib/clerk-events';
import { appDb } from '../../../../lib/db';
import { appDeleteWorkspace } from '../../../../lib/scope';
import { servicesErrorResponse } from '../../../../lib/service-errors';

// POST /api/webhooks/clerk: Clerk's organization and membership events keep the workspace and member rows in step,
// and a deleted organization deletes the workspace's data (S7-W5 C4, ARCH §7, §10). The signature is verified before
// anything is read from the body. Needs CLERK_WEBHOOK_SIGNING_SECRET and an endpoint Clerk can reach (BACKLOG H19);
// answers 503 until then.

export async function POST(request: NextRequest): Promise<Response> {
  try {
    const [{ db, api }, { loadConfig }] = await Promise.all([
      appDb(),
      import(/* turbopackIgnore: true */ /* webpackIgnore: true */ '@shipreel/config'),
    ]);
    return await handleClerkWebhook(request, {
      db,
      rows: api,
      deleteWorkspace: appDeleteWorkspace,
      signingSecret: loadConfig(['auth']).auth.clerkWebhookSigningSecret,
      verify: (incoming, signingSecret) => verifyWebhook(incoming, { signingSecret }),
    });
  } catch (error) {
    return servicesErrorResponse(error);
  }
}
