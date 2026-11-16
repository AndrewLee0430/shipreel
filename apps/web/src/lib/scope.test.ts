import { beforeEach, describe, expect, it, vi } from 'vitest';

// The routes' own sign-in check (S7-W5, C3), with Clerk's server SDK stubbed: whatever the proxy did, a UX4 API route
// answers 401 without a signed-in user and 403 without an active workspace, before it touches the database, storage
// or the kit. The UX3 founder tool's local routes ask for no session.

const clerk = vi.hoisted(() => ({
  session: { userId: null as string | null, orgId: null as string | null },
}));
vi.mock('@clerk/nextjs/server', () => ({
  auth: () => Promise.resolve(clerk.session),
  clerkClient: () => Promise.reject(new Error('Clerk must not be asked.')),
}));
const db = vi.hoisted(() => ({ opened: 0 }));
vi.mock('./db', () => ({
  appDb: () => {
    db.opened += 1;
    return Promise.reject(new Error('The database must not be opened.'));
  },
  appRepo: () => {
    db.opened += 1;
    return Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:5433'));
  },
}));

const kit = await import('../app/api/kits/[id]/route');
const kits = await import('../app/api/kits/route');
const edits = await import('../app/api/kits/[id]/edits/route');
const frames = await import('../app/api/kits/[id]/frames/route');
const frame = await import('../app/api/kits/[id]/frames/[index]/route');
const zip = await import('../app/api/kits/[id]/zip/route');
const files = await import('../app/api/kits/[id]/files/[...path]/route');
const logo = await import('../app/api/kits/[id]/logo/route');
const preview = await import('../app/api/kits/[id]/preview/route');
const render = await import('../app/api/kits/[id]/render/route');
const sign = await import('../app/api/uploads/signed/route');
const resume = await import('../app/api/uploads/signed/[id]/route');
const complete = await import('../app/api/uploads/signed/[id]/complete/route');
const brand = await import('../app/api/brand/route');
const brandOne = await import('../app/api/brand/[id]/route');
const brandLogo = await import('../app/api/brand/[id]/logo/route');
const research = await import('../app/api/research/route');
const researchOne = await import('../app/api/research/[id]/route');
const localKit = await import('../app/api/local/kits/[id]/route');
const localResearch = await import('../app/api/local/research/[id]/route');

const get = () => new Request('http://localhost/x');
const post = () =>
  new Request('http://localhost/x', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ music: 'calmer' }),
  });
const id = { params: Promise.resolve({ id: 'kit-1' }) };

/** Every UX4 API route, called as the page calls it. */
const ROUTES: Record<string, () => Promise<Response>> = {
  'GET /api/kits/:id': () => kit.GET(get(), id),
  'POST /api/kits': () => kits.POST(post()),
  'POST /api/kits/:id/edits': () => edits.POST(post(), id),
  'GET /api/kits/:id/frames': () => frames.GET(get(), id),
  'GET /api/kits/:id/frames/:index': () =>
    frame.GET(get(), { params: Promise.resolve({ id: 'kit-1', index: '0' }) }),
  'GET /api/kits/:id/zip': () => zip.GET(get(), id),
  'GET /api/kits/:id/files/…': () =>
    files.GET(get(), { params: Promise.resolve({ id: 'kit-1', path: ['video.mp4'] }) }),
  'GET /api/kits/:id/logo': () => logo.GET(get(), id),
  'POST /api/kits/:id/preview': () => preview.POST(post(), id),
  'POST /api/kits/:id/render': () => render.POST(post(), id),
  'POST /api/uploads/signed': () => sign.POST(post()),
  'GET /api/uploads/signed/:id': () => resume.GET(get(), id),
  'POST /api/uploads/signed/:id/complete': () => complete.POST(post(), id),
  'POST /api/brand': () => brand.POST(post()),
  'GET /api/brand/:id': () => brandOne.GET(get(), id),
  'GET /api/brand/:id/logo': () => brandLogo.GET(get(), id),
  'POST /api/research': () => research.POST(post()),
  'GET /api/research/:id': () => researchOne.GET(get(), id),
};

beforeEach(() => {
  clerk.session = { userId: null, orgId: null };
  db.opened = 0;
});

describe('UX4 API routes without a session', () => {
  it('answer 401 when nobody is signed in', async () => {
    for (const [name, call] of Object.entries(ROUTES)) {
      const response = await call();
      expect(response.status, name).toBe(401);
      expect(await response.json(), name).toEqual({
        error: 'Sign in first.',
        problem: 'signed_out',
      });
    }
    expect(db.opened).toBe(0);
  });

  it('answer 403 when the signed-in user has no active workspace', async () => {
    clerk.session = { userId: 'user_1', orgId: null };
    for (const [name, call] of Object.entries(ROUTES)) {
      const response = await call();
      expect(response.status, name).toBe(403);
      expect(await response.json(), name).toEqual({
        error: 'Pick a workspace first.',
        problem: 'no_workspace',
      });
    }
    expect(db.opened).toBe(0);
  });
});

describe('the UX3 founder tool', () => {
  it('reads its local routes with no session (they reach the local dev workspace only)', async () => {
    // No research run of that id in the local workspace: found out without any session.
    expect((await localResearch.GET(get(), id)).status).toBe(404);
    // The kit route goes to the database as the local dev workspace (down here, hence 503, not 401).
    const response = await localKit.GET(get(), id);
    expect(response.status).toBe(503);
    expect(db.opened).toBe(1);
  });

  it('answers /api/local/env with no session', async () => {
    const { GET } = await import('../app/api/local/env/route');
    expect((await GET()).status).toBe(200);
  });
});
