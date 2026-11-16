'use client';

import { useClerk } from '@clerk/nextjs';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

import { useStrings } from '../ui';

// /welcome in the browser (S7-W5, C2): makes the workspace the server chose (or just created) the active one of this
// session, then opens the home page.

export function Activate({ organizationId, home }: { organizationId: string; home: string }) {
  const { t } = useStrings();
  const clerk = useClerk();
  const router = useRouter();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!clerk.loaded) {
      return;
    }
    clerk
      .setActive({ organization: organizationId })
      .then(() => {
        router.replace(home);
      })
      .catch(() => {
        setFailed(true);
      });
  }, [clerk, clerk.loaded, organizationId, home, router]);
  return (
    <p role="status" className="text-[15px] text-muted">
      {failed ? t.ux4.account.failed : t.ux4.account.settingUp}
    </p>
  );
}
