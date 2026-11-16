import { ClerkProvider } from '@clerk/nextjs';
import { zhTW } from '@clerk/localizations/zh-TW';
import { cookies } from 'next/headers';
import type { ReactNode } from 'react';

import { SIGN_IN_PATH, SIGN_UP_PATH, WELCOME_PATH } from '../../lib/auth-gate';
import { LANGUAGE_KEY } from '../ui';
import { LanguageCookie } from './LanguageCookie';

// Clerk around the pages that need it (S7-W5): the UX4 pages, sign-in, sign-up and /welcome. The UX3 founder tool at
// `/local` stays outside it (C3, D44). Clerk's own components (sign-in, the workspace switcher, the user menu, invitations)
// speak English or Traditional Chinese after the interface language, which the browser mirrors into a cookie
// (`LanguageCookie`) so the server knows it. After signing in or up a user passes /welcome, which gives them an
// active workspace (C2) and sends them on to the home page.

export async function AuthFrame({ children }: { children: ReactNode }) {
  const language = (await cookies()).get(LANGUAGE_KEY)?.value;
  return (
    <ClerkProvider
      signInUrl={SIGN_IN_PATH}
      signUpUrl={SIGN_UP_PATH}
      signInFallbackRedirectUrl={WELCOME_PATH}
      signUpFallbackRedirectUrl={WELCOME_PATH}
      afterSignOutUrl={SIGN_IN_PATH}
      taskUrls={{ 'choose-organization': WELCOME_PATH }}
      {...(language === 'zh-TW' ? { localization: zhTW } : {})}
    >
      <LanguageCookie />
      {children}
    </ClerkProvider>
  );
}
