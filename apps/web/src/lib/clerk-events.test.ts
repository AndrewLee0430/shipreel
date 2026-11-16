import { createHmac } from 'node:crypto';

import { verifyWebhook } from '@clerk/nextjs/webhooks';
import * as rows from '@shipreel/db';
import type { DbHandle } from '@shipreel/db';
import { loadMember, openPglite, workspaces } from '@shipreel/db';
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it } from 'vitest';

import type { WebhookDeps } from './clerk-events';
import { handleClerkWebhook } from './clerk-events';

// POST /api/webhooks/clerk (S7-W5, ARCH §10) with Clerk's own `verifyWebhook` and PGlite: an event is applied only
// when its signature is good (signed here as Clerk signs: HMAC-SHA256 over "id.timestamp.body" with the endpoint's
// secret); organization and membership events keep the rows in step, a deleted organization deletes the workspace.

const SECRET = `whsec_${Buffer.from('shipreel-test-webhook-secret-0001').toString('base64')}`;

const open: DbHandle[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((handle) => handle.close()));
});

function signed(event: unknown, secret = SECRET, tamper = false): NextRequest {
  const body = JSON.stringify(event);
  const id = 'msg_1';
  const timestamp = String(Math.floor(Date.now() / 1000));
  const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
  const signature = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
  return new NextRequest('http://localhost/api/webhooks/clerk', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'svix-id': id,
      'svix-timestamp': timestamp,
      'svix-signature': `v1,${signature}`,
    },
    body: tamper ? body.replace('org_a', 'org_b') : body,
  });
}

async function setup(signingSecret: string | undefined = SECRET) {
  const handle = openPglite();
  open.push(handle);
  await handle.migrate();
  const deleted: string[] = [];
  const deps: WebhookDeps<NextRequest> = {
    db: handle.db,
    rows,
    deleteWorkspace: (id) => {
      deleted.push(id);
      return rows.deleteWorkspaceRows(handle.db, id);
    },
    signingSecret,
    verify: (request, secret) => verifyWebhook(request, { signingSecret: secret }),
  };
  return { handle, deps, deleted };
}

const membership = (type: string, role: string) => ({
  type,
  object: 'event',
  data: {
    id: 'orgmem_1',
    object: 'organization_membership',
    role,
    organization: { id: 'org_a', name: 'Analytical Engines' },
    public_user_data: { user_id: 'user_bo', identifier: 'bo@example.com' },
  },
});

describe('Clerk webhook', () => {
  it('answers 503 until a signing secret is set, and reads nothing', async () => {
    const { handle, deps } = await setup(undefined);
    const response = await handleClerkWebhook(
      signed(membership('organizationMembership.created', 'org:member')),
      { ...deps, signingSecret: undefined },
    );
    expect(response.status).toBe(503);
    expect(await handle.db.select().from(workspaces)).toEqual([]);
  });

  it('refuses an unsigned, a wrongly signed and a tampered request with 400, and changes nothing', async () => {
    const { handle, deps, deleted } = await setup();
    const event = {
      type: 'organization.deleted',
      object: 'event',
      data: { id: 'org_a', deleted: true },
    };
    const unsigned = new NextRequest('http://localhost/api/webhooks/clerk', {
      method: 'POST',
      body: JSON.stringify(event),
    });
    const other = `whsec_${Buffer.from('another-endpoint-secret-00000002').toString('base64')}`;
    for (const request of [unsigned, signed(event, other), signed(event, SECRET, true)]) {
      const response = await handleClerkWebhook(request, deps);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'The webhook signature is not valid.' });
    }
    expect(deleted).toEqual([]);
    expect(await handle.db.select().from(workspaces)).toEqual([]);
  });

  it('keeps workspaces and members in step with signed events', async () => {
    const { handle, deps } = await setup();
    const send = async (event: unknown) => {
      const response = await handleClerkWebhook(signed(event), deps);
      expect(response.status).toBe(200);
      return ((await response.json()) as { result: string }).result;
    };
    // A membership may arrive before its organization: the workspace row is written with it.
    expect(await send(membership('organizationMembership.created', 'org:member'))).toBe('applied');
    expect(await loadMember(handle.db, 'org_a', 'user_bo')).toMatchObject({
      email: 'bo@example.com',
      role: 'member',
    });
    expect(await send(membership('organizationMembership.updated', 'org:admin'))).toBe('applied');
    expect(await loadMember(handle.db, 'org_a', 'user_bo')).toMatchObject({ role: 'owner' });
    expect(
      await send({
        type: 'organization.updated',
        object: 'event',
        data: { id: 'org_a', object: 'organization', name: 'Engines Ltd' },
      }),
    ).toBe('applied');
    expect(await handle.db.select().from(workspaces)).toMatchObject([
      { id: 'org_a', name: 'Engines Ltd' },
    ]);
    expect(await send(membership('organizationMembership.deleted', 'org:admin'))).toBe('applied');
    expect(await loadMember(handle.db, 'org_a', 'user_bo')).toBeUndefined();
    // Events this app has no use for are acknowledged and ignored.
    expect(await send({ type: 'user.created', object: 'event', data: { id: 'user_x' } })).toBe(
      'ignored',
    );
  });

  it('deletes the workspace when Clerk says the organization was deleted', async () => {
    const { handle, deps, deleted } = await setup();
    await rows.syncWorkspace(handle.db, { id: 'org_a', name: 'Analytical Engines' });
    const response = await handleClerkWebhook(
      signed({
        type: 'organization.deleted',
        object: 'event',
        data: { id: 'org_a', deleted: true },
      }),
      deps,
    );
    expect(response.status).toBe(200);
    expect(deleted).toEqual(['org_a']);
    expect(await handle.db.select().from(workspaces)).toEqual([]);
  });
});
