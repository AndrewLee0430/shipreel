import type { Db, Identity, MemberRole } from '@shipreel/db';

// Who is acting (S7-W5, PRD F-11, ARCH §3: a workspace is a Clerk Organization). Clerk verifies the session and says
// which user, which active organization and which role; this module turns that into the `Identity` every row is scoped
// to, keeps the `workspaces` and `members` rows in step with Clerk, gives a new user their first workspace (C2), and
// notices workspaces Clerk no longer has (C4). Clerk is reached through `Directory`, so tests need no Clerk instance.

export type AuthProblem = 'signed_out' | 'no_workspace';

export class AuthError extends Error {
  override readonly name = 'AuthError';
  readonly status: 401 | 403;
  readonly problem: AuthProblem;

  constructor(problem: AuthProblem) {
    super(problem === 'signed_out' ? 'Sign in first.' : 'Pick a workspace first.');
    this.problem = problem;
    this.status = problem === 'signed_out' ? 401 : 403;
  }
}

/** What Clerk's verified session says. */
export interface Session {
  readonly userId: string | null;
  readonly orgId?: string | null | undefined;
  /** `org:admin` or `org:member` (Clerk's default roles). */
  readonly orgRole?: string | null | undefined;
}

export interface DirectoryUser {
  readonly firstName?: string;
  readonly email: string;
}

export interface DirectoryMembership {
  readonly organizationId: string;
  readonly role: string;
}

/** The part of Clerk's Backend API this app uses. */
export interface Directory {
  /** Undefined when Clerk has no such organization (it was deleted). */
  organization(id: string): Promise<{ id: string; name: string } | undefined>;
  user(id: string): Promise<DirectoryUser>;
  memberships(userId: string): Promise<DirectoryMembership[]>;
  /** Creates an organization whose first member and admin is `createdBy`. */
  createOrganization(name: string, createdBy: string): Promise<{ id: string; name: string }>;
}

/** The functions of `@shipreel/db` this module calls (the app loads that package at runtime). */
export interface WorkspaceRows {
  syncWorkspace(db: Db, workspace: { id: string; name: string }): Promise<void>;
  syncMember(
    db: Db,
    member: { workspaceId: string; userId: string; email: string; role: MemberRole },
  ): Promise<Identity>;
  removeMember(db: Db, workspaceId: string, userId: string): Promise<void>;
  workspaceIdsOfUser(db: Db, userId: string): Promise<string[]>;
}

/** Clerk's admin is the workspace owner (PRD F-11: owner, member); every other role is a member. */
export const roleOf = (orgRole: string | null | undefined): MemberRole =>
  orgRole === 'org:admin' ? 'owner' : 'member';

export interface Acting {
  readonly identity: Identity;
  readonly role: MemberRole;
  readonly userId: string;
}

interface Seen {
  readonly acting: Acting;
  readonly at: number;
}

/** Rows are written again after this long, so a renamed workspace or a changed email arrives without a webhook. */
export const SYNC_TTL_MS = 5 * 60 * 1000;

export interface IdentityDeps {
  readonly db: Db;
  readonly rows: WorkspaceRows;
  readonly directory: Directory;
  /** Who was resolved recently, per process. */
  readonly seen: Map<string, Seen>;
  /** Removes everything a workspace holds (C4); given, each row sync also looks for workspaces Clerk deleted. */
  readonly deleteWorkspace?: (workspaceId: string) => Promise<unknown>;
  readonly log?: (line: string) => void;
  readonly now?: () => number;
}

/**
 * Brings this user's rows in line with Clerk: a workspace they have a member row in but no membership of is either
 * gone from Clerk (its data is deleted now: C4, the path that needs no webhook) or was only left (the member row
 * goes). Answers the workspaces deleted.
 */
export async function reconcile(
  userId: string,
  memberships: readonly DirectoryMembership[],
  deps: Pick<WelcomeDeps, 'db' | 'rows' | 'directory' | 'deleteWorkspace'>,
): Promise<string[]> {
  const current = new Set(memberships.map((membership) => membership.organizationId));
  const deleted: string[] = [];
  for (const workspaceId of await deps.rows.workspaceIdsOfUser(deps.db, userId)) {
    if (current.has(workspaceId)) {
      continue;
    }
    if ((await deps.directory.organization(workspaceId)) === undefined) {
      await deps.deleteWorkspace(workspaceId);
      deleted.push(workspaceId);
    } else {
      await deps.rows.removeMember(deps.db, workspaceId, userId);
    }
  }
  return deleted;
}

/**
 * The acting identity of a request: 401 without a user, 403 without an active workspace. The first request of a user
 * in a workspace (and one every few minutes after) writes the workspace and member rows from Clerk; a changed role is
 * written at once, since the role is part of what Clerk verified.
 */
export async function resolveIdentity(session: Session, deps: IdentityDeps): Promise<Acting> {
  if (session.userId === null) {
    throw new AuthError('signed_out');
  }
  if (session.orgId === undefined || session.orgId === null) {
    throw new AuthError('no_workspace');
  }
  const { userId, orgId } = session;
  const role = roleOf(session.orgRole);
  const now = (deps.now ?? Date.now)();
  const key = `${orgId}:${userId}:${role}`;
  const known = deps.seen.get(key);
  if (known !== undefined && now - known.at < SYNC_TTL_MS) {
    return known.acting;
  }
  const [organization, user] = await Promise.all([
    deps.directory.organization(orgId),
    deps.directory.user(userId),
  ]);
  if (organization === undefined) {
    throw new AuthError('no_workspace');
  }
  await deps.rows.syncWorkspace(deps.db, organization);
  const identity = await deps.rows.syncMember(deps.db, {
    workspaceId: orgId,
    userId,
    email: user.email,
    role,
  });
  const acting: Acting = { identity, role, userId };
  deps.seen.set(key, { acting, at: now });
  const { deleteWorkspace } = deps;
  if (deleteWorkspace !== undefined) {
    // Also for a user who deleted a workspace and was switched straight to another one, never passing /welcome. The
    // request does not wait for it and never fails on it.
    void deps.directory
      .memberships(userId)
      .then((memberships) => reconcile(userId, memberships, { ...deps, deleteWorkspace }))
      .catch((error: unknown) => {
        deps.log?.(
          `Could not reconcile workspaces of ${userId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
  }
  return acting;
}

/** "<first name>'s workspace" (C2); a user without a first name gets the part of their email before the @. */
export function firstWorkspaceName(user: DirectoryUser): string {
  const name = user.firstName?.trim() ?? '';
  const fallback = user.email.split('@')[0]?.trim() ?? '';
  const who = name !== '' ? name : fallback;
  return who === '' ? 'My workspace' : `${who}'s workspace`;
}

export interface WelcomeDeps {
  readonly db: Db;
  readonly rows: WorkspaceRows;
  readonly directory: Directory;
  /** Removes everything a workspace holds: rows, objects, local folders (C4). */
  readonly deleteWorkspace: (workspaceId: string) => Promise<unknown>;
  /** One welcome per user at a time, so two tabs never create two workspaces. */
  readonly running: Map<string, Promise<WelcomeOutcome>>;
}

export interface WelcomeOutcome {
  /** The workspace to make active. */
  readonly organizationId: string;
  /** True when it was just created for a user who had none. */
  readonly created: boolean;
  /** Workspaces Clerk no longer has, whose data was deleted now. */
  readonly deleted: readonly string[];
}

async function welcomeOnce(
  userId: string,
  preferred: string | null | undefined,
  deps: WelcomeDeps,
): Promise<WelcomeOutcome> {
  const memberships = await deps.directory.memberships(userId);
  const current = new Set(memberships.map((membership) => membership.organizationId));
  const deleted = await reconcile(userId, memberships, deps);
  const kept =
    preferred !== undefined && preferred !== null && current.has(preferred)
      ? preferred
      : memberships[0]?.organizationId;
  if (kept !== undefined) {
    return { organizationId: kept, created: false, deleted };
  }
  const user = await deps.directory.user(userId);
  const organization = await deps.directory.createOrganization(firstWorkspaceName(user), userId);
  await deps.rows.syncWorkspace(deps.db, organization);
  await deps.rows.syncMember(deps.db, {
    workspaceId: organization.id,
    userId,
    email: user.email,
    role: 'owner',
  });
  return { organizationId: organization.id, created: true, deleted };
}

/**
 * The workspace a signed-in user should be in (C2): the active one when it still exists, else one they belong to, else
 * a new "<first name>'s workspace" they own. Along the way, the data of workspaces deleted in Clerk is deleted (C4).
 */
export function welcome(
  userId: string,
  preferred: string | null | undefined,
  deps: WelcomeDeps,
): Promise<WelcomeOutcome> {
  const running = deps.running.get(userId);
  if (running !== undefined) {
    return running;
  }
  const run = welcomeOnce(userId, preferred, deps).finally(() => {
    deps.running.delete(userId);
  });
  deps.running.set(userId, run);
  return run;
}
