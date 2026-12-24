"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";

type QuerySelectProps = {
  label: string;
  name: string;
  value: string;
  // The value that needs no query string, so the plain URL stays canonical.
  fallback: string;
  options: { value: string; label: string }[];
  // For a menu beside a heading that already says what it is.
  hideLabel?: boolean;
};

// A menu that lives in the URL, so every view can be linked to and the back button works.
export default function QuerySelect({ label, name, value, fallback, options, hideLabel = false }: QuerySelectProps) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [isPending, startTransition] = useTransition();

  const change = (next: string) => {
    const search = new URLSearchParams(params);
    if (next === fallback) search.delete(name);
    else search.set(name, next);
    const text = search.toString();
    startTransition(() => router.push(text ? `${pathname}?${text}` : pathname, { scroll: false }));
  };

  return (
    <label className="inline-flex items-center gap-2 text-sm font-semibold" aria-busy={isPending}>
      <span className={hideLabel ? "sr-only" : "text-muted"}>{label}</span>
      <span className="relative">
        <select
          value={value}
          onChange={(event) => change(event.target.value)}
          className="button appearance-none pr-9 font-semibold"
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <svg viewBox="0 0 12 12" className="pointer-events-none absolute right-3 top-1/2 size-3 -translate-y-1/2" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
          <path d="m2 4 4 4 4-4" />
        </svg>
      </span>
    </label>
  );
}
