'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

import { LANGUAGE_KEY, useStrings } from '../ui';

// Mirrors the interface language (localStorage, `LanguageProvider`) into a cookie and re-renders the server parts
// when it differs, so Clerk's components follow the language switch (S7-W5).

const cookieLanguage = (): string | undefined =>
  document.cookie
    .split('; ')
    .find((entry) => entry.startsWith(`${LANGUAGE_KEY}=`))
    ?.slice(LANGUAGE_KEY.length + 1);

export function LanguageCookie() {
  const { language } = useStrings();
  const router = useRouter();
  useEffect(() => {
    // The saved choice is the truth: the provider starts in English and adopts it one effect later.
    const saved = window.localStorage.getItem(LANGUAGE_KEY) ?? 'en';
    if (saved !== language || cookieLanguage() === saved) {
      return;
    }
    document.cookie = `${LANGUAGE_KEY}=${saved}; path=/; max-age=31536000; samesite=lax`;
    router.refresh();
  }, [language, router]);
  return null;
}
