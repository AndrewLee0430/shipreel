import { describe, expect, it } from 'vitest';

import { checkRobots } from './robots.js';
import { createUrlGuard } from './ssrf.js';

const UA = 'ShipReelBot/0.1 (+https://shipreel.example/bot)';
const guard = createUrlGuard(undefined, (host) =>
  Promise.resolve(host === 'internal.example' ? ['10.0.0.1'] : ['93.184.216.34']),
);

function fakeFetch(handler: (url: string) => Response | Error): typeof fetch {
  return (input) => {
    const url = input instanceof Request ? input.url : String(input);
    const result = handler(url);
    return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
  };
}

describe('checkRobots', () => {
  it('applies the rules for our user agent', async () => {
    const fetchImpl = fakeFetch(
      () =>
        new Response(
          'User-agent: ShipReelBot\nDisallow: /private/\n\nUser-agent: *\nDisallow: /\n',
        ),
    );
    expect(await checkRobots('https://acme.example/', { userAgent: UA, guard, fetchImpl })).toEqual(
      {
        allowed: true,
      },
    );
    expect(
      (await checkRobots('https://acme.example/private/x', { userAgent: UA, guard, fetchImpl }))
        .allowed,
    ).toBe(false);
  });

  it('allows everything when robots.txt is missing (4xx)', async () => {
    const fetchImpl = fakeFetch(() => new Response('nope', { status: 404 }));
    expect(
      (await checkRobots('https://acme.example/', { userAgent: UA, guard, fetchImpl })).allowed,
    ).toBe(true);
  });

  it('disallows everything on 5xx or a network error', async () => {
    const down = fakeFetch(() => new Response('', { status: 503 }));
    expect(
      (await checkRobots('https://acme.example/', { userAgent: UA, guard, fetchImpl: down }))
        .allowed,
    ).toBe(false);
    const broken = fakeFetch(() => new Error('ECONNRESET'));
    expect(
      (await checkRobots('https://acme.example/', { userAgent: UA, guard, fetchImpl: broken }))
        .allowed,
    ).toBe(false);
  });

  it('checks every redirect hop with the SSRF guard', async () => {
    const fetchImpl = fakeFetch(
      () =>
        new Response(null, {
          status: 302,
          headers: { location: 'http://internal.example/robots.txt' },
        }),
    );
    const verdict = await checkRobots('https://acme.example/', { userAgent: UA, guard, fetchImpl });
    expect(verdict.allowed).toBe(false);
    if (!verdict.allowed) {
      expect(verdict.detail).toMatch(/private or reserved/);
    }
  });

  it('sends our user agent', async () => {
    let seen = '';
    const fetchImpl: typeof fetch = (_input, init) => {
      seen = new Headers(init?.headers).get('user-agent') ?? '';
      return Promise.resolve(new Response('User-agent: *\nAllow: /\n'));
    };
    await checkRobots('https://acme.example/', { userAgent: UA, guard, fetchImpl });
    expect(seen).toBe(UA);
  });
});
