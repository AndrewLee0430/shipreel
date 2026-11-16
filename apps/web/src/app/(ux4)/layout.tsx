import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';

import { AccountMenu } from '../../components/ux4/AccountMenu';
import { AuthFrame } from '../../components/ux4/AuthFrame';
import { Shell } from '../../components/ux4/Shell';
import { SIGN_IN_PATH, WELCOME_PATH } from '../../lib/auth-gate';
import { requestSession } from '../../lib/scope';

// UX4 (S7, PRD §6): home → angles → working → results under one brand bar. The UX3 founder tool lives outside the route
// group, on `/local` (D44); this layout stays mounted across the group's pages, so the brand bar and the home draft carry over.
// S7-W5 (C3): every page here needs a signed-in user (the proxy sends others to /sign-in) with an active workspace
// (/welcome gives them one); the header carries the workspace switcher and the user menu.

export const metadata = { title: 'ShipReel' };

export default async function Ux4Layout({ children }: { children: ReactNode }) {
  const session = await requestSession();
  if (!session.signedIn) {
    redirect(SIGN_IN_PATH);
  }
  if (!session.workspace) {
    redirect(WELCOME_PATH);
  }
  return (
    <AuthFrame>
      <Shell account={<AccountMenu />}>{children}</Shell>
    </AuthFrame>
  );
}
