import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import tailwind from '@tailwindcss/postcss';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

// The page is styled only if (1) the root layout imports globals.css and (2) Tailwind finds the class names the
// components use. Both broke silently before UX2 (an unstyled page, no error): this compiles the stylesheet the way
// `next dev` does, with the scan base pinned in postcss.config.mjs, and checks that the utilities are there.

const APP = resolve(import.meta.dirname, '..', '..');
const CLASS_ATTR = /className=(?:"([^"]+)"|\{`([^`]+)`\})/g;

async function classTokens(dir: string): Promise<Set<string>> {
  const tokens = new Set<string>();
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !/\.tsx?$/.test(entry.name)) {
      continue;
    }
    const source = await readFile(join(entry.parentPath, entry.name), 'utf8');
    for (const match of source.matchAll(CLASS_ATTR)) {
      const literal = (match[1] ?? match[2] ?? '').replace(/\$\{[^}]*\}/g, ' ');
      for (const token of literal.split(/\s+/)) {
        // Plain utilities only: no template expressions, no variants with arbitrary values.
        // `group` and `peer` are markers for variants and emit no rule of their own.
        if (/^[a-z][a-z0-9-]*$/.test(token) && token !== 'group' && token !== 'peer') {
          tokens.add(token);
        }
      }
    }
  }
  return tokens;
}

describe('stylesheet', () => {
  it('is imported by the root layout', async () => {
    const layout = await readFile(join(APP, 'src', 'app', 'layout.tsx'), 'utf8');
    expect(layout).toMatch(/import '\.\/globals\.css'/);
  });

  it('compiles with the utilities every component uses', async () => {
    const file = join(APP, 'src', 'app', 'globals.css');
    const result = await postcss([tailwind({ base: APP })]).process(await readFile(file, 'utf8'), {
      from: file,
    });
    const css = result.css;
    expect(css).toContain('--tw-');
    expect(css).toMatch(/\.sr-only\s*\{/);
    const used = await classTokens(join(APP, 'src', 'components'));
    expect(used.size).toBeGreaterThan(20);
    const missing = [...used].filter(
      // A utility's selector ends at `{` or `,`, or goes on (`.space-y-2 > :not(:last-child)`).
      (token) =>
        !new RegExp(`\\.${token.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\s*[{,>:]`).test(css),
    );
    expect(missing).toEqual([]);
  }, 60_000);
});
