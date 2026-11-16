import { createReadStream } from 'node:fs';

import { Zip, ZipPassThrough } from 'fflate';

// "Download all (.zip)" (PRD F-7, S7-W2 R2): the files of one version, streamed into a zip as the response is read,
// stored without compression (videos, PNGs and PDFs are compressed already). fflate builds the archive chunk by chunk;
// each file is read with a stream, and reading waits while the response's buffer is full, so a version of several
// videos never sits in memory whole.

export interface ZipEntry {
  /** The name inside the zip. */
  readonly name: string;
  /** Absolute path on disk. */
  readonly path: string;
}

export function zipStream(entries: readonly ZipEntry[]): ReadableStream<Uint8Array> {
  let resume: (() => void) | undefined;
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const room = async (): Promise<void> => {
    while (controller !== undefined && (controller.desiredSize ?? 1) <= 0) {
      await new Promise<void>((done) => {
        resume = done;
      });
    }
  };
  const write = async (): Promise<void> => {
    const zip = new Zip((error, chunk, final) => {
      if (error !== null) {
        controller?.error(error);
        return;
      }
      controller?.enqueue(chunk);
      if (final) {
        controller?.close();
      }
    });
    for (const entry of entries) {
      const file = new ZipPassThrough(entry.name);
      zip.add(file);
      for await (const chunk of createReadStream(entry.path)) {
        file.push(chunk as Uint8Array, false);
        await room();
      }
      file.push(new Uint8Array(0), true);
    }
    zip.end();
  };
  return new ReadableStream<Uint8Array>(
    {
      start(started) {
        controller = started;
        write().catch((error: unknown) => {
          started.error(error);
        });
      },
      pull() {
        resume?.();
        resume = undefined;
      },
      cancel() {
        controller = undefined;
        resume?.();
      },
    },
    { highWaterMark: 8 },
  );
}
