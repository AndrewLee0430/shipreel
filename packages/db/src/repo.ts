import type { BriefVersion } from '@shipreel/schema';

import type { AssetChanges, NewAssetRow } from './assets.js';
import { createAsset, loadAsset, updateAsset } from './assets.js';
import type { Db } from './client.js';
import type { NewKitRow, NewOutputVersionRow } from './kits.js';
import {
  loadBriefVersions,
  loadKit,
  loadOutputVersions,
  saveBriefVersions,
  saveKit,
  saveOutputVersion,
} from './kits.js';
import type { Identity } from './seed.js';

// The repository functions bound to one database and one acting identity (W1: the dev workspace until Clerk), the
// shape the web job store holds. The Clerk task builds one per request from the signed-in organization.

export function repoFor(db: Db, identity: Identity) {
  return {
    identity,
    saveKit: (kit: NewKitRow) => saveKit(db, identity, kit),
    loadKit: (id: string) => loadKit(db, identity, id),
    saveBriefVersions: (kitId: string, versions: readonly BriefVersion[]) =>
      saveBriefVersions(db, identity, kitId, versions),
    loadBriefVersions: (kitId: string) => loadBriefVersions(db, identity, kitId),
    saveOutputVersion: (kitId: string, version: NewOutputVersionRow) =>
      saveOutputVersion(db, identity, kitId, version),
    loadOutputVersions: (kitId: string) => loadOutputVersions(db, identity, kitId),
    createAsset: (asset: NewAssetRow) => createAsset(db, identity, asset),
    loadAsset: (id: string) => loadAsset(db, identity, id),
    updateAsset: (id: string, changes: AssetChanges) => updateAsset(db, identity, id, changes),
  };
}

export type Repo = ReturnType<typeof repoFor>;
