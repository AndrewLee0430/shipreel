import type { Db } from './client.js';
import { members, workspaces } from './schema.js';

// The W1 seed: until Clerk (BACKLOG H9) one fixed dev workspace with one owner owns every row. Idempotent: running
// it again changes nothing. The Clerk task replaces `DEV_IDENTITY` with the signed-in user's organization and member.

/** Who is acting: the workspace every row is scoped to and the member who made it. */
export interface Identity {
  readonly workspaceId: string;
  readonly memberId: string;
}

export const DEV_WORKSPACE_ID = 'ws_dev';
export const DEV_MEMBER_ID = 'mem_dev';
export const DEV_USER_ID = 'user_dev';

export const DEV_IDENTITY: Identity = { workspaceId: DEV_WORKSPACE_ID, memberId: DEV_MEMBER_ID };

export async function seedDev(db: Db): Promise<void> {
  await db
    .insert(workspaces)
    .values({ id: DEV_WORKSPACE_ID, name: 'Dev workspace' })
    .onConflictDoNothing();
  await db
    .insert(members)
    .values({
      id: DEV_MEMBER_ID,
      workspaceId: DEV_WORKSPACE_ID,
      userId: DEV_USER_ID,
      email: 'dev@shipreel.local',
      role: 'owner',
    })
    .onConflictDoNothing();
}
