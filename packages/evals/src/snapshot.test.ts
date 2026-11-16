import { access, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

import { loadCase } from './case.js';
import { fromPortable, SnapshotMissing, snapshotCapture, toPortable } from './snapshot.js';

describe('portable snapshot paths', () => {
  it('round-trips paths and file URLs under the root and leaves others alone', () => {
    const root = join(tmpdir(), 'snap-root');
    const value = {
      shot: join(root, 'page-1', 'desktop.png'),
      logo: pathToFileURL(join(root, 'logo.png')).toString(),
      other: join(tmpdir(), 'elsewhere.png'),
      text: 'Vela',
    };
    const portable = toPortable(value, root) as Record<string, string>;
    expect(portable.shot).toBe('snapshot:page-1/desktop.png');
    expect(portable.logo).toBe('snapshot:url:logo.png');
    expect(portable.other).toBe(value.other);
    const back = fromPortable(portable, root) as Record<string, string>;
    expect(back.shot).toBe(value.shot);
    expect(fileURLToPath(back.logo ?? '')).toBe(join(root, 'logo.png'));
  });
});

describe('snapshotCapture', () => {
  it('replays the committed Vela snapshot into the run folder', async () => {
    const loaded = await loadCase('c006-vela-bold-site');
    const out = await mkdtemp(join(tmpdir(), 'snap-replay-'));
    const capture = await snapshotCapture(loaded).capture('https://vela.an-tho.com', out);
    expect(capture.status).toBe('ok');
    if (capture.status !== 'ok') {
      return;
    }
    expect(capture.pages[0]?.text).toContain('Vela');
    await access(capture.pages[0]?.screenshots.desktop ?? '');
    expect(capture.pages[0]?.screenshots.desktop.startsWith(out)).toBe(true);
    const logo = capture.brand.logoUrl;
    expect(logo?.startsWith('file:')).toBe(true);
    expect((await readFile(fileURLToPath(logo ?? ''))).length).toBeGreaterThan(0);
  });

  it('refuses a URL the case has no snapshot for (never captures live)', async () => {
    const loaded = await loadCase('c004-vela-search-zh-tw');
    await expect(
      snapshotCapture(loaded).capture('https://vela.an-tho.com', tmpdir()),
    ).rejects.toBeInstanceOf(SnapshotMissing);
  });
});
