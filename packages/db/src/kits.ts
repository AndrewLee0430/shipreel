import type { BriefVersion } from '@shipreel/schema';
import { and, asc, eq } from 'drizzle-orm';

import type { Db } from './client.js';
import { briefs, kits, outputVersions } from './schema.js';
import type { Identity } from './seed.js';

// Kit rows for the web job (S7-W3 B): the kit itself (written through as it changes), its brief versions (mirrored
// from the kit folder's steps/brief.json) and its output versions (S7-W2 R2). Every read and write is scoped to the
// acting identity's workspace, so a kit of another workspace is never found (F-11 once Clerk exists).

export type KitRow = typeof kits.$inferSelect;
export type NewKitRow = Omit<typeof kits.$inferInsert, 'workspaceId' | 'createdBy' | 'updatedAt'>;
export type OutputVersionRow = typeof outputVersions.$inferSelect;
export type NewOutputVersionRow = Omit<
  typeof outputVersions.$inferInsert,
  'id' | 'workspaceId' | 'kitId'
>;

/** A kit id that already names a kit of another workspace (ids are global; S7-W5). */
export class KitIdTakenError extends Error {
  override readonly name = 'KitIdTakenError';

  constructor(id: string) {
    super(`The kit id ${id} is taken. Try again.`);
  }
}

/** Inserts the kit, or replaces its stored state. */
export async function saveKit(db: Db, identity: Identity, kit: NewKitRow): Promise<void> {
  const updatedAt = new Date();
  const changes: Partial<typeof kits.$inferInsert> = { ...kit, updatedAt };
  delete changes.id;
  delete changes.startedAt;
  const written = await db
    .insert(kits)
    .values({
      ...kit,
      workspaceId: identity.workspaceId,
      createdBy: identity.memberId,
      updatedAt,
    })
    // Never another workspace's kit of the same id.
    .onConflictDoUpdate({
      target: kits.id,
      set: changes,
      setWhere: eq(kits.workspaceId, identity.workspaceId),
    })
    .returning({ id: kits.id });
  if (written.length === 0) {
    // The id is another workspace's kit: nothing was written, and the caller must not go on as if it were.
    throw new KitIdTakenError(kit.id);
  }
}

export async function loadKit(db: Db, identity: Identity, id: string): Promise<KitRow | undefined> {
  const [row] = await db
    .select()
    .from(kits)
    .where(and(eq(kits.id, id), eq(kits.workspaceId, identity.workspaceId)));
  return row;
}

/** Adds the versions not stored yet (a version never changes once written, P1). */
export async function saveBriefVersions(
  db: Db,
  identity: Identity,
  kitId: string,
  versions: readonly BriefVersion[],
): Promise<void> {
  if (versions.length === 0) {
    return;
  }
  await db
    .insert(briefs)
    .values(
      versions.map((version) => ({
        workspaceId: identity.workspaceId,
        kitId,
        version: version.version,
        source: version.source,
        brief: version.brief,
        ...(version.sceneText === undefined ? {} : { sceneText: version.sceneText }),
        editDistance: version.editDistance,
        ...(version.angle === undefined ? {} : { angle: version.angle }),
        createdAt: new Date(version.createdAt),
      })),
    )
    .onConflictDoNothing({ target: [briefs.kitId, briefs.version] });
}

/** The kit's brief versions, oldest first. */
export async function loadBriefVersions(
  db: Db,
  identity: Identity,
  kitId: string,
): Promise<BriefVersion[]> {
  const rows = await db
    .select()
    .from(briefs)
    .where(and(eq(briefs.kitId, kitId), eq(briefs.workspaceId, identity.workspaceId)))
    .orderBy(asc(briefs.version));
  return rows.map((row) => ({
    version: row.version,
    source: row.source,
    createdAt: row.createdAt.toISOString(),
    brief: row.brief,
    ...(row.sceneText === null ? {} : { sceneText: row.sceneText }),
    editDistance: row.editDistance,
    ...(row.angle === null ? {} : { angle: row.angle }),
  }));
}

/** Inserts the output version, or replaces its state, files, scene times and error. */
export async function saveOutputVersion(
  db: Db,
  identity: Identity,
  kitId: string,
  version: NewOutputVersionRow,
): Promise<void> {
  const row = { ...version, workspaceId: identity.workspaceId, kitId };
  await db
    .insert(outputVersions)
    .values(row)
    .onConflictDoUpdate({
      target: [outputVersions.kitId, outputVersions.number],
      set: {
        label: row.label,
        state: row.state,
        files: row.files,
        sceneTimes: row.sceneTimes ?? null,
        editId: row.editId ?? null,
        error: row.error ?? null,
      },
    });
}

/** The kit's output versions, oldest first. */
export async function loadOutputVersions(
  db: Db,
  identity: Identity,
  kitId: string,
): Promise<OutputVersionRow[]> {
  return db
    .select()
    .from(outputVersions)
    .where(
      and(eq(outputVersions.kitId, kitId), eq(outputVersions.workspaceId, identity.workspaceId)),
    )
    .orderBy(asc(outputVersions.number));
}
