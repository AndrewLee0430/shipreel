import { rm } from 'node:fs/promises';

import type { Db } from '@shipreel/db';

import { LOCAL_IDENTITY, workspaceRoot } from './local';
import type { ObjectStore } from './storage';

// Deleting a workspace (S7-W5 C4, PRD F-11, F-13, ARCH §10): its objects in storage (`uploads/<workspace>/…`, open
// multipart uploads included), its local folder (kit folders, validated uploads, website captures), what the server
// holds of it in memory, and last its database rows, so a deletion that fails half way is found and finished by the
// next try. It runs when Clerk says the organization is gone: by webhook (`clerk-events.ts`) or, with no webhook
// reaching the server, when one of its former members next comes through /welcome (`workspace.ts`).

export interface DeleteWorkspaceDeps {
  readonly db: Db;
  /** `deleteWorkspaceRows` of @shipreel/db. */
  readonly deleteRows: (db: Db, workspaceId: string) => Promise<boolean>;
  readonly objects: ObjectStore;
  /** The kits folder (`outRoot()`); the workspace's own folder is inside it. */
  readonly outRoot: string;
  /** Drops the workspace's live runs, captures and research runs from memory. */
  readonly forget: (workspaceId: string) => void;
  readonly log?: (line: string) => void;
}

export interface DeletedWorkspace {
  readonly workspaceId: string;
  /** Objects removed from storage. */
  readonly objects: number;
  /** False when the database had no such workspace (already deleted). */
  readonly rows: boolean;
}

export async function deleteWorkspaceData(
  workspaceId: string,
  deps: DeleteWorkspaceDeps,
): Promise<DeletedWorkspace> {
  if (workspaceId === LOCAL_IDENTITY.workspaceId) {
    throw new Error('The local dev workspace is not a Clerk workspace and is never deleted.');
  }
  const objects = await deps.objects.removePrefix(`uploads/${workspaceId}/`);
  await rm(workspaceRoot(deps.outRoot, workspaceId), { recursive: true, force: true });
  deps.forget(workspaceId);
  const rows = await deps.deleteRows(deps.db, workspaceId);
  deps.log?.(
    `Deleted workspace ${workspaceId}: ${String(objects)} objects, its local folder${rows ? ' and its rows' : ''}.`,
  );
  return { workspaceId, objects, rows };
}
