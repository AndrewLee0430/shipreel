import { and, eq } from 'drizzle-orm';

import type { Db } from './client.js';
import { members, workspaces } from './schema.js';
import type { Identity } from './seed.js';

// Workspaces and members kept in step with Clerk Organizations (S7-W5, ARCH §3, §7, PRD F-11): a workspace row is a
// Clerk Organization (same id), a member row a user's membership of it. The web app writes them when a signed-in user
// first acts in a workspace and when a Clerk webhook says something changed. Deleting a workspace deletes every row of
// it (the tables cascade); the caller removes what lives outside the database (objects, local folders) first.

export type MemberRole = 'owner' | 'member';

export interface WorkspaceInfo {
  readonly id: string;
  readonly name: string;
}

export interface MemberInfo {
  readonly workspaceId: string;
  /** The Clerk user id. */
  readonly userId: string;
  readonly email: string;
  readonly role: MemberRole;
}

/** A member's id: one per user and workspace. */
export const memberIdOf = (workspaceId: string, userId: string): string =>
  `${workspaceId}:${userId}`;

/** Inserts the workspace, or takes its new name. */
export async function syncWorkspace(db: Db, workspace: WorkspaceInfo): Promise<void> {
  await db
    .insert(workspaces)
    .values({ id: workspace.id, name: workspace.name })
    .onConflictDoUpdate({ target: workspaces.id, set: { name: workspace.name } });
}

/** Inserts the membership, or takes its new role and email; answers who acts (the identity every row is scoped to). */
export async function syncMember(db: Db, member: MemberInfo): Promise<Identity> {
  const [row] = await db
    .insert(members)
    .values({
      id: memberIdOf(member.workspaceId, member.userId),
      workspaceId: member.workspaceId,
      userId: member.userId,
      email: member.email,
      role: member.role,
    })
    .onConflictDoUpdate({
      target: [members.workspaceId, members.userId],
      set: { email: member.email, role: member.role },
    })
    .returning({ id: members.id });
  if (row === undefined) {
    throw new Error(`Could not save the member ${member.userId} of ${member.workspaceId}.`);
  }
  return { workspaceId: member.workspaceId, memberId: row.id };
}

/** Removes a membership; the kits that member made stay in the workspace. */
export async function removeMember(db: Db, workspaceId: string, userId: string): Promise<void> {
  await db
    .delete(members)
    .where(and(eq(members.workspaceId, workspaceId), eq(members.userId, userId)));
}

export async function loadMember(
  db: Db,
  workspaceId: string,
  userId: string,
): Promise<typeof members.$inferSelect | undefined> {
  const [row] = await db
    .select()
    .from(members)
    .where(and(eq(members.workspaceId, workspaceId), eq(members.userId, userId)));
  return row;
}

/** The workspaces a user has a member row in. */
export async function workspaceIdsOfUser(db: Db, userId: string): Promise<string[]> {
  const rows = await db
    .select({ workspaceId: members.workspaceId })
    .from(members)
    .where(eq(members.userId, userId));
  return rows.map((row) => row.workspaceId);
}

/** Deletes the workspace and every row of it (members, kits, assets, brief and output versions); true when it existed. */
export async function deleteWorkspaceRows(db: Db, workspaceId: string): Promise<boolean> {
  const deleted = await db
    .delete(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .returning({ id: workspaces.id });
  return deleted.length > 0;
}
