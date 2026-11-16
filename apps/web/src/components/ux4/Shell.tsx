'use client';

import type { ReactNode } from 'react';
import { useCallback } from 'react';
import { useRouter } from 'next/navigation';

import type { UiLanguage } from '../../strings/index';
import { useStrings } from '../ui';
import { BrandBar } from './BrandBar';
import { Ux4Provider } from './state';
import { TooltipProvider } from './ui/tooltip';

// The frame of every UX4 page (PRD §6: the same brand bar on top of each page): the header with the wordmark and the
// interface language, the brand bar, then the page. The layout passes the account controls (workspace switcher and
// user menu, S7-W5) as `account`; component tests render the frame without them.

export function Ux4Header({ account }: { account?: ReactNode }) {
  const { language, t, setLanguage } = useStrings();
  return (
    <header className="flex items-center justify-between gap-3 border-b border-line bg-white px-8 py-[14px]">
      <a href="/create" className="flex items-center gap-[10px] text-ink no-underline">
        <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true">
          <rect x="2" y="2" width="22" height="22" rx="6" fill="#3F3AD6" />
          <path
            d="M7 16.5 12 8l3.5 6 2.5-3 3 5.5"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <span className="text-[18px] font-extrabold tracking-[-0.2px]">{t.ux4.pageTitle}</span>
      </a>
      <div className="flex items-center gap-4">
        {account}
        <select
          aria-label={t.languageSelect}
          className="min-h-9 rounded-[8px] border border-field bg-white px-[10px] py-[6px] text-[14px] text-ink"
          value={language}
          onChange={(event) => {
            setLanguage(event.target.value as UiLanguage);
          }}
        >
          <option value="en">English</option>
          <option value="zh-TW">繁體中文</option>
        </select>
      </div>
    </header>
  );
}

export function Shell({ children, account }: { children: ReactNode; account?: ReactNode }) {
  const router = useRouter();
  const navigate = useCallback(
    (href: string) => {
      router.push(href);
    },
    [router],
  );
  return (
    <Ux4Provider navigate={navigate}>
      <TooltipProvider>
        <div className="flex min-h-screen flex-col">
          <Ux4Header account={account} />
          <BrandBar />
          {children}
        </div>
      </TooltipProvider>
    </Ux4Provider>
  );
}
