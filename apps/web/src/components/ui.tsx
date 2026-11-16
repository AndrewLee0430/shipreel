'use client';

import type { ReactNode } from 'react';
import { createContext, useContext, useEffect, useState } from 'react';

import type { Strings, UiLanguage } from '../strings/index';
import { STRINGS } from '../strings/index';

// Shared pieces of the one-page app: the interface language (kept in localStorage), the header, fetch helpers and
// the class names every control shares. Sizes, colors and spacing follow design/ux2-main.html and ux2-result.html.
// Every target is at least 44 px high (40 px for the small pills the design draws smaller) and shows a focus ring.

/** The interface language in localStorage; the UX4 pages mirror it into a cookie of the same name (S7-W5). */
export const LANGUAGE_KEY = 'shipreel.ui.language';

interface LanguageContextValue {
  readonly language: UiLanguage;
  readonly t: Strings;
  readonly setLanguage: (language: UiLanguage) => void;
}

const LanguageContext = createContext<LanguageContextValue>({
  language: 'en',
  t: STRINGS.en,
  setLanguage: () => undefined,
});

export function useStrings(): LanguageContextValue {
  return useContext(LanguageContext);
}

/** Wraps the page in the language context (also used by component tests). */
export function LanguageProvider({
  children,
  initial = 'en',
}: {
  children: ReactNode;
  initial?: UiLanguage;
}) {
  const [language, setLanguageState] = useState<UiLanguage>(initial);
  useEffect(() => {
    const saved = window.localStorage.getItem(LANGUAGE_KEY);
    if (saved === 'en' || saved === 'zh-TW') {
      setLanguageState(saved);
    }
  }, []);
  const setLanguage = (next: UiLanguage): void => {
    setLanguageState(next);
    window.localStorage.setItem(LANGUAGE_KEY, next);
  };
  return (
    <LanguageContext.Provider value={{ language, t: STRINGS[language], setLanguage }}>
      {children}
    </LanguageContext.Provider>
  );
}

export const focusRing =
  'focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:outline-none';

/** The top bar (design/ux3-chat.html): wordmark; "+ New thread" and the interface language. */
export function Header({ onNewThread }: { onNewThread: () => void }) {
  const { language, t, setLanguage } = useStrings();
  return (
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-white px-8 py-[14px]">
      <a href="/local" className="flex items-center gap-[10px] text-ink no-underline">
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
        <span className="text-[18px] font-extrabold tracking-[-0.2px]">{t.title}</span>
      </a>
      <div className="flex items-center gap-4 text-[14px] text-muted">
        <label className="flex items-center gap-2">
          <span>{t.language}</span>
          <select
            aria-label={t.languageSelect}
            className={`min-h-10 rounded-[8px] border border-field bg-white px-[10px] py-[6px] text-[14px] text-ink ${focusRing}`}
            value={language}
            onChange={(event) => {
              setLanguage(event.target.value as UiLanguage);
            }}
          >
            <option value="en">English</option>
            <option value="zh-TW">繁體中文</option>
          </select>
        </label>
        <button
          type="button"
          className={`inline-flex min-h-10 items-center rounded-md font-bold text-accent hover:text-accent-strong ${focusRing}`}
          onClick={onNewThread}
        >
          {t.newThread}
        </button>
      </div>
    </header>
  );
}

/** Replaces {name} placeholders in a string. */
export function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = values[name];
    return value === undefined ? match : String(value);
  });
}

export async function postJson(url: string, body: unknown): Promise<string | undefined> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (response.ok) {
    return undefined;
  }
  const data = (await response.json()) as { error?: string };
  return data.error ?? response.statusText;
}

/* Field pieces (design: labels 14 px 700; inputs 15 px, 11 px 14 px padding, 1.5 px #D5D9E0 border, 10 px radius;
   hints 13 px muted). */
export const label = 'text-[14px] font-bold text-ink';
export const optionalNote = 'font-medium text-muted';
export const hint = 'text-[13px] text-muted';
export const input = `min-h-11 w-full min-w-0 rounded-[10px] border-[1.5px] border-field bg-white px-[14px] py-[11px] text-[15px] text-ink focus:border-accent ${focusRing}`;
export const select = `min-h-11 rounded-[8px] border-[1.5px] border-field bg-white px-[10px] py-2 text-[14px] text-ink ${focusRing}`;
export const card =
  'flex flex-col rounded-[16px] border border-line bg-white p-6 shadow-[0_1px_2px_rgba(21,24,30,0.04)]';
export const linkButton = `inline-flex min-h-11 items-center gap-[6px] rounded-md text-[14px] font-semibold text-accent no-underline hover:text-accent-strong ${focusRing}`;

/* Buttons (design: primary 16 px 700, 14 px 24 px, 12 px radius; secondary 14 px 600, 10 px 16 px, 1.5 px border). */
export const primary = `inline-flex min-h-12 cursor-pointer items-center justify-center gap-[10px] rounded-[12px] bg-accent px-6 py-[14px] text-[16px] font-bold text-white hover:bg-accent-strong disabled:opacity-60 ${focusRing}`;
export const secondary = `inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-[10px] border-[1.5px] border-field bg-white px-4 py-[10px] text-[14px] font-semibold text-ink hover:bg-ground disabled:opacity-60 ${focusRing}`;
export const outlineAccent = `inline-flex min-h-[46px] cursor-pointer items-center justify-center rounded-[10px] border-[1.5px] border-accent bg-white px-[18px] py-3 text-[15px] font-bold text-accent hover:bg-accent-faint disabled:opacity-60 ${focusRing}`;

export function Spinner({ className = '' }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent ${className}`}
    />
  );
}

/** A button with a loading state: the label switches and a spinner shows while `busy`. */
export function Button({
  kind = 'primary',
  busy = false,
  busyLabel,
  className = '',
  children,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  kind?: 'primary' | 'secondary' | 'outline';
  busy?: boolean;
  busyLabel?: string;
}) {
  const base = kind === 'primary' ? primary : kind === 'outline' ? outlineAccent : secondary;
  return (
    <button
      type="button"
      {...rest}
      aria-busy={busy || undefined}
      disabled={busy || rest.disabled}
      className={`${base} ${className}`}
    >
      {busy ? <Spinner /> : null}
      {busy && busyLabel !== undefined ? busyLabel : children}
    </button>
  );
}

/** A pressable pill (design: 999 px radius, 1.5 px border; pressed = accent border, #EEF0FF, #2C28A6 text). */
export const pill = (pressed: boolean, size: 'chip' | 'tab' | 'small' = 'chip'): string =>
  `inline-flex cursor-pointer items-center rounded-full border-[1.5px] font-bold ${focusRing} ${
    size === 'chip'
      ? 'min-h-11 gap-2 px-[14px] py-[10px]'
      : size === 'tab'
        ? 'min-h-10 px-[14px] py-2 text-[14px]'
        : 'min-h-9 px-3 py-[6px] text-[13px]'
  } ${pressed ? 'border-accent bg-accent-soft text-accent-strong' : 'border-field bg-white text-ink'}`;

export function Alert({ children }: { children: ReactNode }) {
  return (
    <p
      role="alert"
      className="rounded-[10px] border border-warn/30 bg-red-50 px-3 py-2 text-[14px] text-warn"
    >
      {children}
    </p>
  );
}

export function Notice({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-[10px] border border-amber-200 bg-amber-50 px-3 py-2 text-[14px] text-amber-900">
      {children}
    </p>
  );
}

export function Log({ title, lines }: { title: string; lines: readonly string[] }) {
  return (
    <details className="text-[12px] text-muted">
      <summary className="cursor-pointer">{title}</summary>
      <pre className="mt-2 max-h-72 overflow-auto rounded-[10px] bg-ground p-3 whitespace-pre-wrap">
        {lines.join('\n')}
      </pre>
    </details>
  );
}
