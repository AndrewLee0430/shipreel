import type { WebhookEvent } from '@clerk/nextjs/webhooks';
import type { Db } from '@shipreel/db';

import type { WorkspaceRows } from './workspace';
import { roleOf } from './workspace';

// Clerk webhook events → the workspace and member rows (S7-W5, ARCH §7: synced with Clerk Organizations). The route
// verifies the signature first (ARCH §10); this applies an event that passed. Local dev gets no events without a
// tunnel (BACKLOG H19): there the rows follow Clerk on each user's requests and through /welcome instead.

export interface ClerkEventDeps {
  readonly db: Db;
  readonly rows: WorkspaceRows;
  readonly deleteWorkspace: (workspaceId: string) => Promise<unknown>;
}

export type Applied = 'applied' | 'ignored';

export async function applyClerkEvent(event: WebhookEvent, deps: ClerkEventDeps): Promise<Applied> {
  switch (event.type) {
    case 'organization.created':
    case 'organization.updated':
      await deps.rows.syncWorkspace(deps.db, { id: event.data.id, name: event.data.name });
      return 'applied';
    case 'organization.deleted':
      if (event.data.id === undefined) {
        return 'ignored';
      }
      await deps.deleteWorkspace(event.data.id);
      return 'applied';
    case 'organizationMembership.created':
    case 'organizationMembership.updated': {
      const { organization, public_user_data: user, role } = event.data;
      // The workspace first: a membership event may arrive before its organization's.
      await deps.rows.syncWorkspace(deps.db, { id: organization.id, name: organization.name });
      await deps.rows.syncMember(deps.db, {
        workspaceId: organization.id,
        userId: user.user_id,
        email: user.identifier,
        role: roleOf(role),
      });
      return 'applied';
    }
    case 'organizationMembership.deleted':
      await deps.rows.removeMember(
        deps.db,
        event.data.organization.id,
        event.data.public_user_data.user_id,
      );
      return 'applied';
    default:
      return 'ignored';
  }
}

export interface WebhookDeps<R extends Request> extends ClerkEventDeps {
  /** CLERK_WEBHOOK_SIGNING_SECRET; unset until an endpoint exists. */
  readonly signingSecret: string | undefined;
  /** Clerk's `verifyWebhook`: resolves with the event only when the signature is good. */
  readonly verify: (request: R, signingSecret: string) => Promise<WebhookEvent>;
}

/** POST /api/webhooks/clerk: 503 without a signing secret, 400 for a bad signature, else the event is applied. */
export async function handleClerkWebhook<R extends Request>(
  request: R,
  deps: WebhookDeps<R>,
): Promise<Response> {
  if (deps.signingSecret === undefined) {
    return Response.json(
      { error: 'No webhook signing secret is set (CLERK_WEBHOOK_SIGNING_SECRET).' },
      { status: 503 },
    );
  }
  let event: WebhookEvent;
  try {
    event = await deps.verify(request, deps.signingSecret);
  } catch {
    return Response.json({ error: 'The webhook signature is not valid.' }, { status: 400 });
  }
  return Response.json({ result: await applyClerkEvent(event, deps) });
}
