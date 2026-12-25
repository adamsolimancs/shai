"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";

// Waits between tries, in seconds. A sleeping backend takes up to a minute to start, and
// each try also waits for the request itself.
const WAITS = [2, 4, 6, 8, 10, 10, 15, 15, 20, 20];

// Several sections of one page can be retrying at once. One refresh covers them all.
let lastRefresh = 0;
const SAME_ROUND_MS = 1000;

type RetryOptions = { retryAfter?: number };

function useRetry({ retryAfter }: RetryOptions) {
  const router = useRouter();
  const [tries, setTries] = useState(0);
  const [isPending, startTransition] = useTransition();
  const gaveUp = tries >= WAITS.length;

  useEffect(() => {
    if (gaveUp || isPending) return;
    // The backend can ask for a longer wait, for example after too many requests.
    const seconds = Math.max(WAITS[tries], Math.min(retryAfter ?? 0, 120));
    const timer = window.setTimeout(() => {
      setTries((count) => count + 1);
      // The absolute value keeps retries going if the computer's clock is set back.
      if (Math.abs(Date.now() - lastRefresh) < SAME_ROUND_MS) return;
      lastRefresh = Date.now();
      startTransition(() => router.refresh());
    }, seconds * 1000);
    return () => window.clearTimeout(timer);
  }, [gaveUp, isPending, retryAfter, router, tries]);

  const restart = () => {
    setTries(0);
    startTransition(() => router.refresh());
  };
  return { gaveUp, isPending, restart };
}

type WakingUpProps = RetryOptions & {
  // What is missing, in plain words: "scores", "this player's stats".
  what: string;
};

// Shown when a page has nothing yet. When a try succeeds, the server renders the real
// content in its place, so nobody has to reload.
export default function WakingUp({ what, retryAfter }: WakingUpProps) {
  const { gaveUp, isPending, restart } = useRetry({ retryAfter });
  return (
    <div className="panel flex flex-col items-start gap-3 px-5 py-8 sm:px-8" role="status">
      <p className="text-lg font-semibold">{gaveUp ? `We still can’t load ${what}` : `Loading ${what}`}</p>
      <p className="max-w-prose text-muted">
        {gaveUp
          ? "The stats service isn’t answering. Try again in a few minutes."
          : retryAfter
            ? "There have been a lot of requests in the last minute. This page will try again on its own shortly."
            : "The stats service sleeps when nobody is using it and takes up to a minute to start. This page will fill in on its own."}
      </p>
      {gaveUp ? (
        <button type="button" className="button button-primary" onClick={restart} disabled={isPending}>
          Try again
        </button>
      ) : (
        <span className="mt-1 block h-1 w-40 overflow-hidden rounded-full bg-sunken" aria-hidden="true">
          <span className="block h-full w-1/3 animate-[progress-slide_1.4s_ease-in-out_infinite] rounded-full bg-primary" />
        </span>
      )}
    </div>
  );
}

// The same retry without a message, for a page where only some sections are missing.
export function RetryQuietly({ retryAfter }: RetryOptions) {
  useRetry({ retryAfter });
  return null;
}
