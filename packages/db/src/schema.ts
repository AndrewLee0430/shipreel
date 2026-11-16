import type {
  AngleUse,
  AssetMasks,
  Brief,
  BriefVersionSource,
  OutputSelection,
  SceneText,
} from '@shipreel/schema';
import {
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// ARCHITECTURE §7 tables for S7 (H18, task S7-W3): workspaces and their members, kits, assets (uploads), brief
// versions and output versions. Credits are S9, eval tables S11, jobs S8. Every row carries `workspace_id` (W1): until
// Clerk (H9) one seeded dev workspace and member own everything, so the Clerk task only swaps where the ids come from.
// JSON columns hold the shapes of `packages/schema` (never redefined here); kit run state the web job keeps (its
// options, latest report, edit records) is opaque JSON to this package.

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

/** A workspace = a Clerk Organization (ARCH §3); it remembers the last format choice (PRD F-7). */
export const workspaces = pgTable('workspaces', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  defaultSelection: jsonb('default_selection').$type<OutputSelection>(),
  createdAt: createdAt(),
});

/** A user's membership of a workspace (ARCH §7 `members`; Clerk users, owner or member, F-11). */
export const members = pgTable(
  'members',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /** The Clerk user id once H9 exists; the seed's dev user until then. */
    userId: text('user_id').notNull(),
    email: text('email').notNull(),
    role: text('role', { enum: ['owner', 'member'] }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [uniqueIndex('members_workspace_user').on(table.workspaceId, table.userId)],
);

export const KIT_STATES = ['running', 'done', 'failed'] as const;
export type KitState = (typeof KIT_STATES)[number];

/** A kit (ARCH §7): its state, its input (the run options), this run's OutputSelection, and its latest result. */
export const kits = pgTable(
  'kits',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /** The member who made it; kept as null once that member leaves the workspace (S7-W5). */
    createdBy: text('created_by').references(() => members.id, { onDelete: 'set null' }),
    state: text('state', { enum: KIT_STATES }).notNull(),
    /** The kit folder on local disk (outputs stay on disk until S8, W2). */
    outDir: text('out_dir').notNull(),
    /** The run options the kit was created with (KitInput as the CLI parses it). */
    input: jsonb('input').$type<Record<string, unknown>>().notNull(),
    selection: jsonb('selection').$type<OutputSelection>(),
    /** The latest run's report, for the results page after a restart. */
    report: jsonb('report').$type<Record<string, unknown>>(),
    /** The latest file of each output, and every file any run produced (downloadable). */
    files: jsonb('files').$type<string[]>().notNull().default([]),
    produced: jsonb('produced').$type<string[]>().notNull().default([]),
    masks: jsonb('masks').$type<AssetMasks>().notNull().default({}),
    /** What the create run made (files, music, transitions, time). */
    created: jsonb('created').$type<Record<string, unknown>>(),
    /** Every edit record, oldest first (the UX3 thread shows them per turn). */
    edits: jsonb('edits').$type<Record<string, unknown>[]>().notNull().default([]),
    spentUsd: doublePrecision('spent_usd').notNull().default(0),
    error: text('error'),
    logoName: text('logo_name'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('kits_workspace').on(table.workspaceId, table.startedAt)],
);

export const ASSET_KINDS = ['recording', 'screenshot', 'logo'] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];
export const ASSET_STATES = ['uploading', 'ready', 'rejected'] as const;
export type AssetState = (typeof ASSET_STATES)[number];

/**
 * An upload (ARCH §7 `assets`): its object key in storage, the multipart upload while it is open, the probe once the
 * server validated it, and the local copy runKit reads (W2). Uploads expire after 30 days (ARCH §10; the purge is S11).
 */
export const assets = pgTable(
  'assets',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /** The latest kit made from it; uploads exist before their kit. */
    kitId: text('kit_id').references(() => kits.id, { onDelete: 'set null' }),
    kind: text('kind', { enum: ASSET_KINDS }).notNull(),
    name: text('name').notNull(),
    contentType: text('content_type').notNull(),
    bytes: integer('bytes').notNull(),
    /** The object key (`uploads/<workspace>/<asset>/<name>`); absent for a file that never went to storage. */
    objectKey: text('object_key'),
    /** The open S3 multipart upload (W4), cleared once completed. */
    uploadId: text('upload_id'),
    partSize: integer('part_size'),
    state: text('state', { enum: ASSET_STATES }).notNull(),
    /** The validated local copy (W2). */
    localPath: text('local_path'),
    durationMs: integer('duration_ms'),
    width: integer('width'),
    height: integer('height'),
    error: text('error'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [index('assets_workspace').on(table.workspaceId, table.createdAt)],
);

/** One brief version per row (ARCH §7 `briefs`, `BriefVersion`: brief, scene text, edit distance, source, angle). */
export const briefs = pgTable(
  'briefs',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    kitId: text('kit_id')
      .notNull()
      .references(() => kits.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    source: text('source').$type<BriefVersionSource>().notNull(),
    brief: jsonb('brief').$type<Brief>().notNull(),
    sceneText: jsonb('scene_text').$type<SceneText>(),
    editDistance: doublePrecision('edit_distance').notNull(),
    angle: jsonb('angle').$type<AngleUse>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (table) => [uniqueIndex('briefs_kit_version').on(table.kitId, table.version)],
);

/**
 * One version of a kit's outputs per row (S7-W2 R2): the label (what made it), its state and its complete file set.
 * Not in ARCH §7 yet (BACKLOG D42); `renders` / `copies` per output arrive with the S8 worker.
 */
export const outputVersions = pgTable(
  'output_versions',
  {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    kitId: text('kit_id')
      .notNull()
      .references(() => kits.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    /** What made the version (the web's `VersionChange`), shown as its label. */
    label: jsonb('label').$type<Record<string, unknown>>().notNull(),
    state: text('state', { enum: KIT_STATES }).notNull(),
    files: jsonb('files').$type<string[]>().notNull(),
    /**
     * Where each scene sits in this version's videos, per ratio (S7-W5 C5; the web's scene times, opaque here); null
     * for a version without videos or made before the column existed.
     */
    sceneTimes: jsonb('scene_times').$type<Record<string, unknown>>(),
    editId: text('edit_id'),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (table) => [uniqueIndex('output_versions_kit_number').on(table.kitId, table.number)],
);
