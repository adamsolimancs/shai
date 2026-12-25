"use client";

import { useEffect, useRef, useState } from "react";

import type { Matches } from "@/lib/searchIntent";
import type { NameMatch } from "@/lib/types";

const DEBOUNCE_MS = 175;
export const MIN_NAME_LENGTH = 2;
const LIMIT = 6;

async function fetchMatches(name: string, signal: AbortSignal): Promise<Matches> {
  try {
    const params = new URLSearchParams({ q: name, limit: String(LIMIT) });
    const response = await fetch(`/api/search/suggestions?${params}`, { cache: "no-store", signal });
    const found: unknown = response.ok ? await response.json() : null;
    return Array.isArray(found) ? (found as NameMatch[]) : "failed";
  } catch {
    return "failed";
  }
}

// Looks a name up as it is typed. `settle` hurries the lookup along and gives its answer, or
// "failed" when that takes longer than anyone would wait.
export function useNameMatches(name: string) {
  const [answer, setAnswer] = useState<{ name: string; matches: Matches }>({ name: "", matches: [] });
  const known = useRef(new Map<string, NameMatch[]>());
  const lookUp = useRef<() => Promise<Matches>>(async () => []);
  const isLookedUp = name.length >= MIN_NAME_LENGTH;

  useEffect(() => {
    if (!isLookedUp) {
      lookUp.current = async () => [];
      return;
    }
    const controller = new AbortController();
    let started: Promise<Matches> | null = null;
    const start = () => (started ??= (async () => {
      const matches = known.current.get(name) ?? (await fetchMatches(name, controller.signal));
      if (!controller.signal.aborted) {
        if (Array.isArray(matches)) known.current.set(name, matches);
        setAnswer({ name, matches });
      }
      return matches;
    })());
    lookUp.current = start;
    const timer = window.setTimeout(start, known.current.has(name) ? 0 : DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [isLookedUp, name]);

  const settle = (limitMs: number) =>
    Promise.race([lookUp.current(), new Promise<Matches>((resolve) => window.setTimeout(resolve, limitMs, "failed"))]);
  const isCurrent = !isLookedUp || answer.name === name;
  const matches: Matches = !isLookedUp ? [] : isCurrent ? answer.matches : "loading";
  // While the next answer is on its way: the names from the last one.
  const earlier = !isCurrent && name.startsWith(answer.name) && Array.isArray(answer.matches) ? answer.matches : [];
  return { matches, earlier, settle };
}
