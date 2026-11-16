import { clerkMiddleware } from '@clerk/nextjs/server';
import { NextResponse } from 'next/server';

import { acceptsPending, decide, SIGN_IN_PATH, SIGN_UP_PATH } from './lib/auth-gate';

// Next 16 proxy (the former middleware): Clerk reads the session of every request, and `auth-gate.ts` decides what a
// signed-out one gets: a page goes to /sign-in (and back afterwards), an API route answers 401, the public paths pass
// (S7-W5, C3). The keys come from the environment `pnpm dev` checked at startup (`scripts/dev.mjs`).

export const proxy = clerkMiddleware(
  async (auth, request) => {
    const { pathname } = request.nextUrl;
    const session = await auth({ treatPendingAsSignedOut: !acceptsPending(pathname) });
    const decision = decide(pathname, session.userId !== null);
    if (decision === 'unauthorized') {
      return NextResponse.json({ error: 'Sign in first.' }, { status: 401 });
    }
    if (decision === 'sign-in') {
      return session.redirectToSignIn({ returnBackUrl: request.url });
    }
    return undefined;
  },
  { signInUrl: SIGN_IN_PATH, signUpUrl: SIGN_UP_PATH },
);

export const config = {
  // Everything but Next's own files and static assets; API routes always.
  matcher: [
    '/((?!_next|.*\\.(?:css|js|map|png|jpg|jpeg|gif|svg|ico|webp|woff2?|ttf)$).*)',
    '/api/(.*)',
  ],
};
