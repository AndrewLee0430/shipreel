import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadConfig } from '@shipreel/config';

import { captureProductUrl } from '../capture.js';

// B7 live check, run by the founder (it reads CAPTURE_USER_AGENT from the root .env): captures each site's first page
// under the production rules (identifiable user agent, robots.txt, SSRF guard, blocked stays blocked) and prints
// whether the capture completed, in how many seconds, and where the logo came from and why. Tests never use live
// sites; this is the manual check for ragic.com and airtable.com, where the logo used to fail the whole capture.
// Run from the repo root:
//   pnpm --filter "@shipreel/capture..." build && pnpm --filter @shipreel/capture check:logo https://ragic.com https://airtable.com

async function main(urls: readonly string[]): Promise<number> {
  if (urls.length === 0) {
    console.error('Usage: pnpm --filter @shipreel/capture check:logo <url>...');
    return 2;
  }
  const { capture } = loadConfig(['capture']);
  const root = await mkdtemp(join(tmpdir(), 'shipreel-logo-check-'));
  let failed = 0;
  for (const url of urls) {
    const started = performance.now();
    const took = (): string => `${((performance.now() - started) / 1000).toFixed(1)} s`;
    try {
      const result = await captureProductUrl(url, {
        outDir: join(root, new URL(url).hostname),
        userAgent: capture.userAgent,
        maxPages: 1,
      });
      if (result.status !== 'ok') {
        console.log(
          `${url}: blocked (${result.reason}${result.title === undefined ? '' : `, "${result.title}"`}) in ${took()}`,
        );
        continue;
      }
      const { logo, brand } = result;
      console.log(`${url}: completed in ${took()}`);
      console.log(`  logo: ${logo.source}${logo.from === undefined ? '' : ` (${logo.from})`}`);
      if (logo.reason !== undefined) {
        console.log(`  why: ${logo.reason}`);
      }
      if (brand.logoUrl !== undefined) {
        console.log(`  file: ${fileURLToPath(brand.logoUrl)}`);
      }
      console.log(`  colours: ${brand.colors.join(', ')} (from ${brand.origin})`);
    } catch (error) {
      failed += 1;
      const message = (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? '';
      console.log(`${url}: capture FAILED after ${took()}: ${message}`);
    }
  }
  console.log(`Captures kept in ${root}`);
  return failed === 0 ? 0 : 1;
}

process.exitCode = await main(process.argv.slice(2));
