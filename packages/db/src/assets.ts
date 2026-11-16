import { and, eq } from 'drizzle-orm';

import type { Db } from './client.js';
import { assets } from './schema.js';
import type { Identity } from './seed.js';

// Upload rows (S7-W3 C, ARCH §7 `assets`): created when the browser asks to upload, updated as the multipart upload
// completes and the server validates the file, read when a kit is made from it. Scoped to the acting workspace.

export type AssetRow = typeof assets.$inferSelect;
export type NewAssetRow = Omit<typeof assets.$inferInsert, 'workspaceId' | 'createdAt'>;
export type AssetChanges = Partial<Omit<NewAssetRow, 'id'>>;

export async function createAsset(db: Db, identity: Identity, asset: NewAssetRow): Promise<void> {
  await db.insert(assets).values({ ...asset, workspaceId: identity.workspaceId });
}

export async function loadAsset(
  db: Db,
  identity: Identity,
  id: string,
): Promise<AssetRow | undefined> {
  const [row] = await db
    .select()
    .from(assets)
    .where(and(eq(assets.id, id), eq(assets.workspaceId, identity.workspaceId)));
  return row;
}

export async function updateAsset(
  db: Db,
  identity: Identity,
  id: string,
  changes: AssetChanges,
): Promise<void> {
  await db
    .update(assets)
    .set(changes)
    .where(and(eq(assets.id, id), eq(assets.workspaceId, identity.workspaceId)));
}
