import type { ReactNode } from 'react';

import { AuthFrame } from '../../components/ux4/AuthFrame';

// Sign-in, sign-up and /welcome (S7-W5): Clerk's components, centered on the page.

export const metadata = { title: 'ShipReel' };

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <AuthFrame>
      <main className="flex min-h-screen items-center justify-center bg-white px-4 py-10">
        {children}
      </main>
    </AuthFrame>
  );
}
