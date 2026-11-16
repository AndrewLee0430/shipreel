import type { Identity } from '@shipreel/db';

import { appRepo } from './db';
import { outRoot } from './deps';
import { LOCAL_IDENTITY, workspaceRoot } from './local';
import { pipeline } from './pipeline';
import type { SignedUploadDeps } from './signed-uploads';
import type { ObjectStore } from './storage';
import { s3ObjectStore } from './storage';

// The dev server's signed-upload deps (S7-W3): the docker compose MinIO (R2_* in .env, local-only defaults in
// .env.example), the kit tables, the workspace's local folder, and packages/media's validation (ffprobe). Scoped to
// the acting identity (S7-W5): object keys and rows carry its workspace.

const KEY = '__shipreelObjects';
const holder = globalThis as typeof globalThis & { [KEY]?: ObjectStore };

export async function appObjects(): Promise<ObjectStore> {
  if (holder[KEY] === undefined) {
    const { loadConfig } = await import(
      /* turbopackIgnore: true */ /* webpackIgnore: true */ '@shipreel/config'
    );
    holder[KEY] = s3ObjectStore(loadConfig(['storage']).storage);
  }
  return holder[KEY];
}

export async function appUploadDeps(
  identity: Identity = LOCAL_IDENTITY,
): Promise<SignedUploadDeps> {
  const [repo, objects, { validateUploads }] = await Promise.all([
    appRepo(identity),
    appObjects(),
    pipeline(),
  ]);
  return {
    repo,
    objects,
    outRoot: workspaceRoot(outRoot(), identity.workspaceId),
    validate: validateUploads,
  };
}
