"use client";

import { useEffect, useState } from "react";

type ThemeMode = "light" | "dark";
type ConsentState = "granted" | "denied";

const THEME_COOKIE = "shai-color-mode";
const CONSENT_KEY = "shai-theme-consent";

function applyTheme(mode: ThemeMode) {
  const root = document.documentElement;
  root.classList.toggle("dark", mode === "dark");
  root.dataset.theme = mode;
}

function readConsent(): ConsentState | null {
  try {
    const value = window.localStorage.getItem(CONSENT_KEY);
    return value === "granted" || value === "denied" ? value : null;
  } catch {
    return null;
  }
}

function readSavedTheme(): ThemeMode | null {
  const value = document.cookie.match(/(?:^|; )shai-color-mode=(light|dark)/)?.[1];
  return (value as ThemeMode | undefined) ?? null;
}

function saveTheme(mode: ThemeMode) {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${THEME_COOKIE}=${mode}; Max-Age=${365 * 86_400}; Path=/; SameSite=Lax${secure}`;
}

function forgetTheme() {
  document.cookie = `${THEME_COOKIE}=; Max-Age=0; Path=/; SameSite=Lax`;
}

export default function ThemeToggle({ className = "" }: { className?: string }) {
  const [mode, setMode] = useState<ThemeMode>("light");
  const [consent, setConsent] = useState<ConsentState | null>(null);
  const [asking, setAsking] = useState(false);

  // ThemeScript has already set the page. This only brings the button in line with it.
  useEffect(() => {
    const id = window.setTimeout(() => {
      const stored = readConsent();
      const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
      const initial = (stored === "granted" ? readSavedTheme() : null) ?? (prefersDark ? "dark" : "light");
      setConsent(stored);
      setMode(initial);
      applyTheme(initial);
    }, 0);
    return () => window.clearTimeout(id);
  }, []);

  const toggle = () => {
    const next = mode === "dark" ? "light" : "dark";
    setMode(next);
    applyTheme(next);
    if (consent === "granted") saveTheme(next);
    else if (consent === null) setAsking(true);
  };

  const answer = (next: ConsentState) => {
    try {
      window.localStorage.setItem(CONSENT_KEY, next);
    } catch {
      // Storage is blocked: the choice still holds until the page is closed.
    }
    setConsent(next);
    setAsking(false);
    if (next === "granted") saveTheme(mode);
    else forgetTheme();
  };

  return (
    <>
      <button
        type="button"
        onClick={toggle}
        aria-label={mode === "dark" ? "Switch to light mode" : "Switch to dark mode"}
        className={`inline-flex size-10 shrink-0 items-center justify-center rounded-md text-muted hover:bg-sunken hover:text-ink ${className}`}
      >
        {/* Which icon shows follows the page's own class, so it is right before hydration too. */}
        <svg viewBox="0 0 24 24" className="size-5 dark:hidden" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinejoin="round" aria-hidden="true">
          <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" />
        </svg>
        <svg viewBox="0 0 24 24" className="hidden size-5 dark:block" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden="true">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4" />
        </svg>
      </button>
      {asking ? (
        <div className="fixed inset-x-0 bottom-4 z-50 flex justify-center px-4" role="dialog" aria-label="Remember theme">
          <div className="panel flex w-full max-w-md flex-wrap items-center justify-between gap-3 p-3 pl-4 text-sm shadow-popover">
            <p>Remember this theme? It saves one cookie.</p>
            <div className="flex gap-2">
              <button type="button" className="button" onClick={() => answer("denied")}>No thanks</button>
              <button type="button" className="button button-primary" onClick={() => answer("granted")}>Remember</button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
