import { describe, expect, it, vi } from 'vitest';

import { decide, gateOf } from '../lib/auth-gate';

// D44: `/` is no longer the UX3 thread. Signed out, the proxy sends it to sign-in; signed in, the page redirects to
// /create. The UX3 founder thread is served on /local with no session.

const navigation = vi.hoisted(() => ({ redirects: [] as string[] }));
vi.mock('next/navigation', () => ({
  redirect: (path: string): never => {
    navigation.redirects.push(path);
    throw new Error(`NEXT_REDIRECT ${path}`);
  },
}));
vi.mock('../components/Thread', () => ({ Thread: () => null }));

describe('the root page', () => {
  it('redirects GET / to /create', async () => {
    const { default: Page } = await import('./page');
    expect(() => Page()).toThrow('NEXT_REDIRECT /create');
    expect(navigation.redirects).toEqual(['/create']);
  });

  it('asks a signed-out visitor of / to sign in first', () => {
    expect(gateOf('/')).toBe('page');
    expect(decide('/', false)).toBe('sign-in');
    expect(decide('/', true)).toBe('pass');
  });
});

describe('/local', () => {
  it('serves the UX3 thread without a session', async () => {
    const { default: LocalPage } = await import('./local/page');
    const { Thread } = await import('../components/Thread');
    expect(LocalPage().type).toBe(Thread);
    expect(decide('/local', false)).toBe('pass');
  });
});
