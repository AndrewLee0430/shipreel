import { redirect } from 'next/navigation';

import { Activate } from '../../../components/ux4/Activate';
import { HOME_PATH, SIGN_IN_PATH } from '../../../lib/auth-gate';
import { requestWelcome } from '../../../lib/scope';

// /welcome (S7-W5, C2): where a signed-in user gets an active workspace. A new user gets "<first name>'s workspace";
// an invited user, or one whose active workspace is gone, gets one they belong to. The data of a workspace deleted in
// Clerk is deleted on the way (C4). Then the home page opens.

export const dynamic = 'force-dynamic';

export default async function WelcomePage() {
  const outcome = await requestWelcome();
  if (outcome === undefined) {
    redirect(SIGN_IN_PATH);
  }
  if (outcome.active) {
    redirect(HOME_PATH);
  }
  return <Activate organizationId={outcome.organizationId} home={HOME_PATH} />;
}
