import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import {
  audioDurationMs,
  decodeMono,
  energyEnvelope,
  estimateBpm,
  findDrops,
  measureLoudness,
} from '../analysis.js';
import { libraryPath, LibrarySchema } from '../library.js';

// `pnpm --filter @shipreel/audio analyze-library`: checks every library file against its recorded SHA-256 and size,
// then writes duration, loudness, tempo and energy drops into library.json. Provenance fields are never touched; a
// file whose hash differs from the recorded one stops the script (it is not the file whose license was checked).

const path = fileURLToPath(new URL('../../library.json', import.meta.url));
const library = LibrarySchema.parse(JSON.parse(await readFile(path, 'utf8')));

for (const entry of [...library.tracks, ...library.sfx]) {
  const bytes = await readFile(libraryPath(entry.file));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== entry.sha256 || bytes.length !== entry.bytes) {
    throw new Error(`${entry.file}: hash or size differs from library.json; re-check its license`);
  }
}
for (const track of library.tracks) {
  const file = libraryPath(track.file);
  const samples = await decodeMono(file);
  track.durationMs = await audioDurationMs(file);
  track.loudnessLufs = Math.round((await measureLoudness(file)).integratedLufs * 10) / 10;
  track.bpm = estimateBpm(samples);
  track.drops = findDrops(energyEnvelope(samples));
  process.stdout.write(
    `${track.id}: ${String(track.durationMs)} ms, ${String(track.loudnessLufs)} LUFS, ${String(track.bpm)} BPM, drops ${track.drops.map((d) => `${(d.atMs / 1000).toFixed(1)}s(+${String(d.strengthDb)})`).join(' ')}\n`,
  );
}
for (const sfx of library.sfx) {
  sfx.durationMs = Math.max(1, await audioDurationMs(libraryPath(sfx.file)));
}
await writeFile(path, `${JSON.stringify(LibrarySchema.parse(library), null, 2)}\n`);
