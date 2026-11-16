import { redirect } from 'next/navigation';

import { HOME_PATH } from '../lib/auth-gate';

// `/` is the UX4 home (D44): the proxy sends a signed-out visitor to sign-in first (`/` is not public), a signed-in
// one lands on /create. The UX3 founder thread lives on /local.
export default function Page(): never {
  redirect(HOME_PATH);
}
