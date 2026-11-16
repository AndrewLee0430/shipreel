import { auth, clerkClient } from '@clerk/nextjs/server';
import { isClerkAPIResponseError } from '@clerk/nextjs/errors';
import type { Identity, MemberRole } from '@shipreel/db';
import { NextResponse } from 'next/server';

import type { BrandStore } from './brand';
import { defaultBrandStore, dropBrandStore } from './brand';
import type { UploadLookup } from './create';
import { appDb } from './db';
import { outRoot } from './deps';
import type { JobStore } from './jobs';
import { dropStore, storeFor } from './jobs';
import { workspaceRoot } from './local';
import type { ResearchStore } from './research';
import { defaultResearchStore, dropResearchStore } from './research';
import { servicesErrorResponse } from './service-errors';
import type { SignedUploadDeps } from './signed-uploads';
import { uploadRecordOf } from './signed-uploads';
import { appObjects, appUploadDeps } from './upload-deps';
import type { Acting, Directory, IdentityDeps, WelcomeDeps, WelcomeOutcome } from './workspace';
import { AuthError, resolveIdentity, welcome } from './workspace';
import type { DeletedWorkspace } from './workspace-delete';
import { deleteWorkspaceData } from './workspace-delete';

// The acting workspace of a request (S7-W5, C3): every UX4 API route runs inside `scoped`, which asks Clerk who is
// signed in and which workspace is active (401 / 403 otherwise) and hands the route everything already scoped to that
// workspace: its kits (database rows and live runs), uploads, website captures, research runs and local folder. A
// route has no other way to reach them, so another workspace's ids are simply not found (404). This file is the only
// one that talks to Clerk's server SDK; the logic lives in `workspace.ts` and is tested there without Clerk.

export interface Scope {
  readonly identity: Identity;
  readonly role: MemberRole;
  /** The workspace's kits. */
  readonly store: JobStore;
  /** The workspace's local folder (kit folders, validated uploads, captures). */
  readonly root: string;
  readonly brand: BrandStore;
  readonly research: ResearchStore;
  /** A ready upload of this workspace by id. */
  readonly uploads: UploadLookup;
  readonly uploadDeps: () => Promise<SignedUploadDeps>;
}

export function scopeOf(acting: Pick<Acting, 'identity' | 'role'>): Scope {
  const { identity, role } = acting;
  const store = storeFor(identity);
  return {
    identity,
    role,
    store,
    root: workspaceRoot(outRoot(), identity.workspaceId),
    brand: defaultBrandStore(identity.workspaceId),
    research: defaultResearchStore(identity.workspaceId),
    uploads: async (id) => uploadRecordOf(id, await store.repo()),
    uploadDeps: () => appUploadDeps(identity),
  };
}

/** Clerk's Backend API as `workspace.ts` uses it. */
export async function clerkDirectory(): Promise<Directory> {
  const client = await clerkClient();
  return {
    async organization(id) {
      try {
        const organization = await client.organizations.getOrganization({ organizationId: id });
        return { id: organization.id, name: organization.name };
      } catch (error) {
        if (isClerkAPIResponseError(error) && error.status === 404) {
          return undefined;
        }
        throw error;
      }
    },
    async user(id) {
      const user = await client.users.getUser(id);
      const email =
        user.primaryEmailAddress?.emailAddress ?? user.emailAddresses[0]?.emailAddress ?? '';
      return { ...(user.firstName === null ? {} : { firstName: user.firstName }), email };
    },
    async memberships(userId) {
      const list = await client.users.getOrganizationMembershipList({ userId, limit: 100 });
      return list.data.map((membership) => ({
        organizationId: membership.organization.id,
        role: membership.role,
      }));
    },
    async createOrganization(name, createdBy) {
      const organization = await client.organizations.createOrganization({ name, createdBy });
      return { id: organization.id, name: organization.name };
    },
  };
}

const KEY = '__shipreelAuth';
interface AuthMemory {
  readonly seen: IdentityDeps['seen'];
  readonly running: WelcomeDeps['running'];
}
const holder = globalThis as typeof globalThis & { [KEY]?: AuthMemory };

function memory(): AuthMemory {
  holder[KEY] ??= { seen: new Map(), running: new Map() };
  return holder[KEY];
}

/** Deletes everything the dev server holds of a workspace (C4): storage, local folder, memory, rows. */
export async function appDeleteWorkspace(workspaceId: string): Promise<DeletedWorkspace> {
  const [{ db, api }, objects] = await Promise.all([appDb(), appObjects()]);
  for (const key of [...memory().seen.keys()]) {
    if (key.startsWith(`${workspaceId}:`)) {
      memory().seen.delete(key);
    }
  }
  return deleteWorkspaceData(workspaceId, {
    db,
    deleteRows: api.deleteWorkspaceRows,
    objects,
    outRoot: outRoot(),
    forget: (id) => {
      dropStore(id);
      dropBrandStore(id);
      dropResearchStore(id);
    },
    log: (line) => {
      console.info(line);
    },
  });
}

/** What a page needs to know before it renders: is someone signed in, and is a workspace active. */
export async function requestSession(): Promise<{ signedIn: boolean; workspace: boolean }> {
  const session = await auth();
  return {
    signedIn: session.userId !== null,
    workspace: (session.orgId ?? '') !== '',
  };
}

/** Who is acting in this request; throws `AuthError` (401 signed out, 403 no active workspace). */
export async function requestScope(): Promise<Scope> {
  const session = await auth();
  if (session.userId === null) {
    throw new AuthError('signed_out');
  }
  // Clerk types an absent organization as undefined; a stubbed session may say null.
  if ((session.orgId ?? '') === '') {
    throw new AuthError('no_workspace');
  }
  const [{ db, api }, directory] = await Promise.all([appDb(), clerkDirectory()]);
  return scopeOf(
    await resolveIdentity(
      { userId: session.userId, orgId: session.orgId, orgRole: session.orgRole },
      {
        db,
        rows: api,
        directory,
        seen: memory().seen,
        deleteWorkspace: appDeleteWorkspace,
        log: (line) => {
          console.warn(line);
        },
      },
    ),
  );
}

/** Runs a route inside the acting workspace; 401 / 403 as JSON when there is none, 503 when the database is down. */
export async function scoped(
  run: (scope: Scope) => Promise<Response> | Response,
): Promise<Response> {
  let scope: Scope;
  try {
    scope = await requestScope();
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json(
        { error: error.message, problem: error.problem },
        { status: error.status },
      );
    }
    return servicesErrorResponse(error);
  }
  return run(scope);
}

/**
 * /welcome (C2, C4): the workspace this signed-in user should be in, created when they have none; undefined when no
 * one is signed in. A session still waiting for its workspace (Clerk's "pending") counts as signed in here.
 */
export async function requestWelcome(): Promise<
  (WelcomeOutcome & { readonly active: boolean }) | undefined
> {
  const session = await auth({ treatPendingAsSignedOut: false });
  if (session.userId === null) {
    return undefined;
  }
  const [{ db, api }, directory] = await Promise.all([appDb(), clerkDirectory()]);
  const outcome = await welcome(session.userId, session.orgId, {
    db,
    rows: api,
    directory,
    deleteWorkspace: appDeleteWorkspace,
    running: memory().running,
  });
  // Already active: nothing for the browser to switch. A pending session has no active workspace yet.
  return {
    ...outcome,
    active: session.sessionStatus !== 'pending' && session.orgId === outcome.organizationId,
  };
}
