import { createHash, timingSafeEqual } from "node:crypto";
import { revalidateTag } from "next/cache";
import { NextResponse } from "next/server";

import { CACHE_TAGS, isCacheTag } from "@/lib/cacheTags";

// Called by the daily data job once new results are in the database. See README.
export const dynamic = "force-dynamic";

const reply = (status: number, body: Record<string, unknown>) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

const digest = (value: string) => createHash("sha256").update(value).digest();

// Hashing first gives both sides the same length, so the comparison leaks nothing.
function isAuthorized(header: string | null, secret: string): boolean {
  const token = header?.match(/^Bearer (.+)$/)?.[1] ?? "";
  return timingSafeEqual(digest(token), digest(secret));
}

async function readTags(request: Request): Promise<unknown> {
  const text = await request.text();
  if (!text.trim()) return undefined;
  const body: unknown = JSON.parse(text);
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw new Error("not an object");
  return (body as { tags?: unknown }).tags;
}

export async function POST(request: Request) {
  const secret = process.env.REVALIDATE_SECRET?.trim();
  if (!secret) return reply(503, { ok: false, error: "REVALIDATE_SECRET is not configured." });
  if (!isAuthorized(request.headers.get("authorization"), secret)) {
    return reply(401, { ok: false, error: "Unauthorized." });
  }

  let requested: unknown;
  try {
    requested = await readTags(request);
  } catch {
    return reply(400, { ok: false, error: "The body must be a JSON object." });
  }
  const tags = requested === undefined ? [...CACHE_TAGS] : requested;
  if (!Array.isArray(tags) || !tags.length || !tags.every(isCacheTag)) {
    return reply(400, { ok: false, error: `tags must be a list of: ${CACHE_TAGS.join(", ")}.` });
  }

  const unique = [...new Set(tags)];
  // "max" marks entries stale but keeps serving them until a refresh succeeds, so a
  // backend that is still asleep can never leave a page empty.
  for (const tag of unique) revalidateTag(tag, "max");
  return reply(200, { ok: true, revalidated: unique });
}
