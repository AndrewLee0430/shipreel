import { join } from 'node:path';

import type { Identity } from '@shipreel/db';

// The local dev workspace (S7-W3 seed, `packages/db/src/seed.ts`): what the UX3 founder tool and the tests act as
// (S7-W5, C3: the tool stays local and unauthenticated; its kits are not migrated into Clerk workspaces). The ids are
// repeated here because the app loads @shipreel/db only at runtime; `workspace.test.ts` checks they match the seed.

export const LOCAL_IDENTITY: Identity = { workspaceId: 'ws_dev', memberId: 'mem_dev' };

/**
 * Where a workspace's local files live (kit folders, validated uploads, website captures): the flat kits folder for
 * the local dev workspace, as before; `<kits folder>/workspaces/<id>` for a Clerk workspace, so deleting the
 * workspace deletes one folder (C4).
 */
export function workspaceRoot(outRoot: string, workspaceId: string): string {
  if (workspaceId === LOCAL_IDENTITY.workspaceId) {
    return outRoot;
  }
  if (!/^[\w-]+$/.test(workspaceId)) {
    throw new Error(`Not a workspace id: ${workspaceId}`);
  }
  return join(outRoot, 'workspaces', workspaceId);
}
