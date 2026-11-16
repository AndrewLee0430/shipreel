import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import type { KitOptions, ResearchOptions } from '@shipreel/cli';

import { FormError, kitIdFor, researchOptionsFromTurn } from './form';
import type { KitRequestSchema } from './home';
import { competitorUrls, formatArgs, normalizeUrl, SCREENSHOTS_MAX } from './home';
import { pipeline } from './pipeline';
import { appRepo } from './db';
import { uploadRecordOf } from './signed-uploads';
import type { UploadRecord } from './uploads';
import { uploadStore } from './uploads';
import type { z } from 'zod';

// The UX4 home → the CLI's argument parser (the one place that validates inputs), as `form.ts` does for the UX3
// thread. Differences: the chips are the 5 home formats; the `intent` router runs inside the kit's own run (a step,
// never inside the request, ARCHITECTURE §5 `draft → intent`) for the locale and the verbatim facts; the music is the
// default upbeat pool (PRD §6: not asked on home); "Use this angle" passes the angle as the brief's and copy's typed
// `angle` input (T30: its claim verbatim within F-4, its hook as option 1), while the user's text stays the only fact
// source (PRD §2.4).

export type ParsedKitRequest = z.output<typeof KitRequestSchema>;

interface HomeUploads {
  readonly media: readonly UploadRecord[];
  readonly logo?: UploadRecord;
}

/** Finds an upload by id: a ready signed upload (S7-W3), or a file of the UX3 multipart route. */
export type UploadLookup = (id: string) => Promise<UploadRecord | undefined>;

/**
 * The local dev workspace's uploads (the UX3 founder tool, tests): the UX3 route's (memory), then the signed ones in
 * the database. The UX4 routes pass the acting workspace's own lookup instead (`scope.uploads`, S7-W5).
 */
export const appUploads: UploadLookup = async (id) =>
  uploadStore().get(id) ?? (await uploadRecordOf(id, await appRepo()));

const lookupOf = (store: Map<string, UploadRecord> | UploadLookup): UploadLookup =>
  typeof store === 'function' ? store : (id) => Promise.resolve(store.get(id));

async function homeUploads(
  request: Pick<ParsedKitRequest, 'uploadIds' | 'logoId'>,
  store: Map<string, UploadRecord> | UploadLookup,
): Promise<HomeUploads> {
  const lookup = lookupOf(store);
  const media = await Promise.all(
    request.uploadIds.map(async (id) => {
      const record = await lookup(id);
      if (record === undefined || record.kind === 'logo') {
        throw new FormError('One of the attached files is gone. Attach it again.');
      }
      return record;
    }),
  );
  if (media.filter((record) => record.kind === 'screenshot').length > SCREENSHOTS_MAX) {
    throw new FormError(`Up to ${String(SCREENSHOTS_MAX)} screenshots.`);
  }
  const logo = request.logoId === undefined ? undefined : await lookup(request.logoId);
  if (request.logoId !== undefined && logo?.kind !== 'logo') {
    throw new FormError('The uploaded logo is gone. Upload it again.');
  }
  return { media, ...(logo === undefined ? {} : { logo }) };
}

/**
 * Writes the kit folder (the text and copies of the uploads) and builds the run options for a home "Create kit" or an
 * angle's "Use this angle". Throws `ArgsError` (from `parseKitArgs`) or `FormError` for anything that cannot run.
 */
export async function kitOptionsFromHome(
  request: ParsedKitRequest,
  outRoot: string,
  store: Map<string, UploadRecord> | UploadLookup = appUploads,
  now: Date = new Date(),
): Promise<KitOptions> {
  const { parseKitArgs } = await pipeline();
  const { media, logo } = await homeUploads(request, store);
  const text = request.text.replace(/\r\n?/g, '\n').trim();
  const kitId = await kitIdFor(text, now);
  const kitDir = join(outRoot, kitId);
  const inputDir = join(kitDir, 'input');
  await mkdir(inputDir, { recursive: true });
  await writeFile(join(inputDir, 'update.md'), `${text}\n`);
  const argv = [
    '--update',
    'input/update.md',
    '--kit-id',
    kitId,
    '--out',
    '.',
    '--autopilot',
    '--intent',
  ];
  for (const [index, upload] of media.entries()) {
    const name = `${String(index + 1)}-${basename(upload.path)}`;
    await copyFile(upload.path, join(inputDir, name));
    argv.push(upload.kind === 'recording' ? '--recording' : '--screenshot', `input/${name}`);
  }
  if (logo !== undefined) {
    const name = `logo-${basename(logo.path)}`;
    await copyFile(logo.path, join(inputDir, name));
    argv.push('--logo', `input/${name}`);
  }
  const website = normalizeUrl(request.website);
  if (website !== '') {
    argv.push('--url', website);
  }
  const reference = normalizeUrl(request.referenceUrl);
  if (reference !== '') {
    argv.push('--reference', reference);
  }
  for (const competitor of competitorUrls(request.competitorUrls)) {
    argv.push('--competitor', competitor);
  }
  for (const color of request.brandColors ?? []) {
    argv.push('--brand-color', color);
  }
  argv.push(...formatArgs(request.formats), '--music', 'upbeat');
  const options = parseKitArgs(argv, kitDir);
  return request.angle === undefined ? options : { ...options, angle: request.angle };
}

/**
 * "Find 3 angles first": the website (and its competitors) when there is one, else the notes and the attached
 * recordings only (PRD F-4, `basis: 'notes'`).
 */
export async function researchOptionsFromHome(
  request: ParsedKitRequest,
  outRoot: string,
  store: Map<string, UploadRecord> | UploadLookup = appUploads,
  now: Date = new Date(),
): Promise<ResearchOptions> {
  const { media } = await homeUploads(request, store);
  const website = normalizeUrl(request.website);
  const recordings = media
    .filter((upload) => upload.kind === 'recording')
    .map((upload) => upload.path);
  return researchOptionsFromTurn(
    {
      text: request.text.replace(/\r\n?/g, '\n').trim(),
      productUrl: website,
      referenceUrl: normalizeUrl(request.referenceUrl),
      language: 'auto',
    },
    website === '' ? [] : competitorUrls(request.competitorUrls),
    outRoot,
    now,
    website === '' && recordings.length > 0 ? { recordings } : {},
  );
}
