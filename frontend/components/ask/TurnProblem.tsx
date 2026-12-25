"use client";

import { useEffect, useState } from "react";

import type { Problem } from "@/components/ask/conversation";
import Link from "@/components/ui/Link";
import { PLACES } from "@/lib/searchIntent";

const COUNTDOWN_MS = 90_000;
const timeOfDay = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

// How long is left before asking again makes sense, checked every second while that is short.
function useWait(retryAt: number | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  const wait = Math.max(0, (retryAt ?? 0) - now);
  const isOver = wait === 0;
  useEffect(() => {
    if (isOver) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [isOver]);
  return wait;
}

export function waitText(wait: number, retryAt: number): string {
  if (wait <= COUNTDOWN_MS) {
    const seconds = Math.ceil(wait / 1_000);
    return `You can ask again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`;
  }
  const at = new Date(retryAt);
  const isToday = at.toDateString() === new Date(retryAt - wait).toDateString();
  return `You can ask again ${isToday ? "" : "tomorrow "}at ${timeOfDay.format(at)}.`;
}

// What went wrong with an answer, and the one or two things to do about it.
export default function TurnProblem({ problem, onRetry }: { problem: Problem; onRetry?: () => void }) {
  const { code, message, retryAt } = problem;
  const wait = useWait(retryAt);
  // Asking the same again cannot help with these.
  const canRetry = onRetry && code !== "refused" && code !== "invalid" && code !== "disabled";
  const isLong = wait > COUNTDOWN_MS;
  return (
    <div className="panel mt-4 max-w-prose px-5 py-4 first:mt-0">
      <p className="font-medium">{message}</p>
      {wait && retryAt ? <p className="num mt-1 text-sm text-muted">{waitText(wait, retryAt)}</p> : null}
      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 empty:hidden">
        {canRetry && !isLong ? (
          <button type="button" className="button" disabled={wait > 0} onClick={onRetry}>
            Try again
          </button>
        ) : null}
        {code === "invalid" ? <Link href="/ask" className="button">New chat</Link> : null}
        {code === "disabled" || code === "daily_limit" || isLong
          ? Object.values(PLACES).map(({ href, label }) => <Link key={href} href={href} className="link tap text-sm">{label}</Link>)
          : null}
      </div>
    </div>
  );
}
