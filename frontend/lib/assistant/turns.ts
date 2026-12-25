import "server-only";

import { readerHeaders, visitorReader } from "@/lib/backendHeaders";
import { problem, waitSeconds } from "@/lib/assistant/errors";
import type { AssistantError } from "@/lib/assistant/protocol";

const TIMEOUT_MS = 10_000;

// Counts this question against the visitor's and the whole site's daily limits. Null means go
// ahead. Anything else, an unreachable backend included, means the model is not called: the
// limits are what keeps the bill bounded.
export async function takeTurn(signal: AbortSignal): Promise<AssistantError | null> {
  let response: Response;
  try {
    // nbaFetch drops the error code, and the code is what tells the two limits apart.
    response = await fetch(`${process.env.BACKEND_API_BASE_URL || "http://localhost:8080"}/v1/assistant/turns`, {
      method: "POST",
      headers: readerHeaders(await visitorReader()),
      cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    });
  } catch (error) {
    if (!signal.aborted) console.warn(`[assistant] could not take a turn: ${error instanceof Error ? error.name : "unknown error"}`);
    return problem("unavailable");
  }
  const body = (await response.json().catch(() => null)) as { ok?: boolean; error?: { code?: string; message?: string } } | null;
  if (response.ok && body?.ok === true) return null;
  const wait = waitSeconds(response.headers.get("retry-after"));
  // The backend's message says which limit it was: this minute's or today's.
  if (body?.error?.code === "ASSISTANT_VISITOR_LIMIT") return problem("visitor_limit", body.error.message, wait);
  if (body?.error?.code === "ASSISTANT_DAILY_LIMIT") return problem("daily_limit", body.error.message, wait);
  if (response.status === 429) return problem("busy", undefined, wait);
  console.warn(`[assistant] could not take a turn: the backend answered ${response.status}`);
  return problem("unavailable");
}
