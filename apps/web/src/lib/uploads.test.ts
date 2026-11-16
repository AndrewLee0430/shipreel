import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { UploadRecord } from './uploads';
import { chipOf, saveUpload, uploadPath } from './uploads';

// Composer uploads (UX3 Step 2) against the real ffprobe: a recording becomes a chip with its duration, a
// screenshot with its size, a logo by extension; the wrong kind of file is refused in plain words.

const ROOT = resolve(import.meta.dirname, '../../../..');
const WEBM = join(ROOT, 'fixtures', 'media', 'acme-export-demo.webm');
const PNG = join(ROOT, 'fixtures', 'media', 'acme-dark-mode-1.png');

async function fileOf(path: string, name: string, type: string): Promise<File> {
  return new File([new Uint8Array(await readFile(path))], name, { type });
}

describe('saveUpload', () => {
  it('validates a recording with ffprobe and returns a chip with its duration', async () => {
    const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-web-'));
    const store = new Map<string, UploadRecord>();
    const chip = await saveUpload(
      await fileOf(WEBM, 'acme-export-demo.webm', 'video/webm'),
      'recording',
      outRoot,
      store,
    );
    expect(chip.kind).toBe('recording');
    expect(chip.name).toBe('acme-export-demo.webm');
    expect(chip.durationMs).toBeGreaterThan(1000);
    expect(chip.bytes).toBe((await stat(WEBM)).size);
    expect('path' in chip).toBe(false);
    const record = uploadPath(chip.id, store);
    if (record === undefined) {
      throw new Error('upload not stored');
    }
    expect(record.path).toBe(join(outRoot, 'uploads', chip.id, 'acme-export-demo.webm'));
    expect((await stat(record.path)).size).toBe(chip.bytes);
    expect(chipOf(record)).toEqual(chip);
    expect(uploadPath('nope', store)).toBeUndefined();
  });

  it('accepts screenshots and logos, and refuses the wrong file for a button', async () => {
    const outRoot = await mkdtemp(join(tmpdir(), 'shipreel-web-'));
    const store = new Map<string, UploadRecord>();
    const shot = await saveUpload(
      await fileOf(PNG, 'dark mode (1).png', 'image/png'),
      'screenshot',
      outRoot,
      store,
    );
    expect(shot.kind).toBe('screenshot');
    expect(shot.durationMs).toBeUndefined();
    // The file name on disk is made safe; the chip keeps the original.
    expect(uploadPath(shot.id, store)?.path).toMatch(/dark-mode-1-\.png$/);
    const logo = await saveUpload(
      await fileOf(PNG, 'logo.png', 'image/png'),
      'logo',
      outRoot,
      store,
    );
    expect(logo.kind).toBe('logo');
    await expect(
      saveUpload(await fileOf(PNG, 'logo.gif', 'image/gif'), 'logo', outRoot, store),
    ).rejects.toThrow(/png or svg/);
    await expect(
      saveUpload(await fileOf(PNG, 'clip.avi', 'video/avi'), 'recording', outRoot, store),
    ).rejects.toThrow(/mp4, mov or webm/);
    // A PNG offered as a recording passes the extension check but not ffprobe.
    await expect(
      saveUpload(await fileOf(PNG, 'clip.mp4', 'video/mp4'), 'recording', outRoot, store),
    ).rejects.toThrow();
  });
});
