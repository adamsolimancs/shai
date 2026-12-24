import "server-only";

import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { headers } from "next/headers";

// Who a backend request is made for, which decides whose rate limit it uses.
//
//  "shared"     The app chose what to read (today's scores, standings, the 30 teams), so
//               there are few possible requests and they use the app's own budget.
//  { visitor }  The visitor chose it (a name, an id, a date), so there is no end of
//               possible requests and they use that visitor's budget. `visitor` is null
//               when no trusted address is available, and the backend then uses its peer limit.
export type Reader = "shared" | { visitor: string | null };

const VISITOR_HEADER = "x-shai-visitor-id";
const SHARED_HEADER = "x-shai-shared-read";

// Reads no request data, so it is safe inside a cache scope.
export function readerHeaders(reader: Reader, extra?: HeadersInit): Headers {
  const result = new Headers(extra);
  const key = process.env.BACKEND_API_KEY;
  if (!key) throw new Error("BACKEND_API_KEY must be set to call the backend.");
  result.set("x-api-key", key);
  // Never pass on a caller's own values, and never send both.
  result.delete(VISITOR_HEADER);
  result.delete(SHARED_HEADER);
  if (reader === "shared") result.set(SHARED_HEADER, "1");
  else if (reader.visitor) result.set(VISITOR_HEADER, reader.visitor);
  return result;
}

// Trust only a header overwritten by the configured ingress, never an ordinary
// browser's x-forwarded-for or x-shai-visitor-id. Reads the request, so call it before
// entering a cache scope.
export async function visitorReader(): Promise<{ visitor: string | null }> {
  const key = process.env.BACKEND_API_KEY;
  if (!key) throw new Error("BACKEND_API_KEY must be set to call the backend.");
  const trustedHeader = process.env.VERCEL === "1"
    ? "x-vercel-forwarded-for"
    : process.env.TRUSTED_CLIENT_IP_HEADER;
  if (!trustedHeader) return { visitor: null };

  // No request context during build/background calls: use backend peer budgets.
  let incoming;
  try {
    incoming = await headers();
  } catch {
    return { visitor: null };
  }
  const ip = incoming.get(trustedHeader)?.trim();
  if (!ip || ip.includes("%") || !isIP(ip)) return { visitor: null };
  const normalized = isIP(ip) === 6 ? new URL(`http://[${ip}]`).hostname : ip;
  return { visitor: createHmac("sha256", key).update(`visitor:v1:${normalized}`).digest("hex") };
}

export async function backendHeaders(extra?: HeadersInit): Promise<Headers> {
  return readerHeaders(await visitorReader(), extra);
}
