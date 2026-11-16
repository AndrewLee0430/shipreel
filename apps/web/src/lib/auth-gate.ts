// Which requests need a signed-in user (S7-W5, founder decision C3): every UX4 page and API route does; the sign-in
// and sign-up pages, the Clerk webhook (it carries its own signature) and the UX3 founder tool (`/local` and its routes
// `/api/local/*`, which only ever reach the local dev workspace) do not. `/` itself is gated: it redirects to the UX4
// home, after sign-in (D44). `src/proxy.ts` applies this to each request;
// the API routes check again themselves (`scope.ts`), so a route never depends on the proxy alone.

export const SIGN_IN_PATH = '/sign-in';
export const SIGN_UP_PATH = '/sign-up';
/** Where a signed-in user without an active workspace gets one (C2). */
export const WELCOME_PATH = '/welcome';
/** The UX4 home. */
export const HOME_PATH = '/create';

const PUBLIC: readonly RegExp[] = [
  /^\/sign-in(?:\/.*)?$/,
  /^\/sign-up(?:\/.*)?$/,
  // The UX3 founder tool (local, unauthenticated, the dev workspace only).
  /^\/local$/,
  /^\/api\/local\/.*$/,
  // Verified by signature, not by session (ARCH §10).
  /^\/api\/webhooks\/.*$/,
];

export type Gate = 'public' | 'page' | 'api';

export function gateOf(pathname: string): Gate {
  if (PUBLIC.some((pattern) => pattern.test(pathname))) {
    return 'public';
  }
  return pathname.startsWith('/api/') ? 'api' : 'page';
}

/** What the proxy does with a request: let it through, answer 401 (API), or send the browser to sign in (page). */
export type GateDecision = 'pass' | 'unauthorized' | 'sign-in';

export function decide(pathname: string, signedIn: boolean): GateDecision {
  const gate = gateOf(pathname);
  if (gate === 'public' || signedIn) {
    return 'pass';
  }
  return gate === 'api' ? 'unauthorized' : 'sign-in';
}

/** The page that takes a session still waiting for a workspace (Clerk's "pending" session, C2). */
export const acceptsPending = (pathname: string): boolean => pathname === WELCOME_PATH;
