import "server-only";

import { unstable_cache } from "next/cache";

import type { CacheTag } from "@/lib/cacheTags";
import { isNotFoundError, nbaFetchEnvelope, type Envelope } from "@/lib/nbaApi";

// Stats change once a day and the backend sleeps when idle, so every shared read goes
// through a cache that outlives the request. Three rules keep it honest:
//
//  1. An expired entry is served straight away while Next refreshes it in the
//     background. If that refresh fails, the old entry stays.
//  2. A failure is thrown, never returned, so it can never be stored.
//  3. An empty answer is passed on but not stored: the backend answers 200 with an
//     empty list when its database is still waking up.
//
// unstable_cache is used instead of "use cache" because its entries persist across
// server instances and deployments. "use cache" keeps them in one instance's memory.

const HOUR = 3600;

// Development always reads through, so newly loaded data shows on the next refresh.
const enabled = () => process.env.NODE_ENV === "production";

export type Meta = Envelope<unknown>["meta"];

// "missing" is a 404 from the backend. "down" is everything that says nothing about
// whether the data exists: timeouts, refused connections, 5xx, 429.
export type Loaded<T> =
  | { state: "ok"; data: T; meta: Meta }
  | { state: "missing" }
  | { state: "down" };

class NotStored<T> extends Error {
  constructor(readonly value: T) {
    super("Empty result, not stored");
    this.name = "NotStored";
  }
}

export type RememberOptions<T> = {
  tags: CacheTag[];
  keep: (value: T) => boolean;
  revalidate?: number;
};

export async function remember<T>(
  key: string,
  load: () => Promise<T>,
  { tags, keep, revalidate = HOUR }: RememberOptions<T>,
): Promise<T> {
  if (!enabled()) return load();
  const read = unstable_cache(
    async () => {
      const value = await load();
      if (!keep(value)) throw new NotStored(value);
      return value;
    },
    ["stats-v1", key],
    { tags, revalidate },
  );
  try {
    return await read();
  } catch (error) {
    if (error instanceof NotStored) return error.value as T;
    throw error;
  }
}

export function hasContent(data: unknown): boolean {
  if (data == null) return false;
  return Array.isArray(data) ? data.length > 0 : true;
}

export function toDown(error: unknown, path: string): { state: "missing" } | { state: "down" } {
  if (isNotFoundError(error)) return { state: "missing" };
  // One line per failure: a sleeping backend is routine, a stack trace per section is noise.
  console.warn(`[stats] ${path}: ${error instanceof Error ? error.message : String(error)}`);
  return { state: "down" };
}

// One backend request, uncached and without a visitor identity.
export async function readStats<T>(path: string): Promise<Loaded<T>> {
  try {
    const { data, meta } = await nbaFetchEnvelope<T>(path, { anonymous: true, cache: "no-store" });
    return { state: "ok", data, meta };
  } catch (error) {
    return toDown(error, path);
  }
}

// One backend request, remembered. `key` defaults to the path; pass one when the path
// holds today's date, so yesterday's copy can still answer while the backend wakes.
export async function loadStats<T>(
  path: string | (() => string),
  { tags, revalidate, key }: { tags: CacheTag[]; revalidate?: number; key?: string },
): Promise<Loaded<T>> {
  const resolvePath = typeof path === "function" ? path : () => path;
  const cacheKey = key ?? resolvePath();
  try {
    const { data, meta } = await remember(
      cacheKey,
      () => nbaFetchEnvelope<T>(resolvePath(), { anonymous: true, cache: "no-store" }),
      { tags, revalidate, keep: (envelope) => hasContent(envelope.data) },
    );
    return { state: "ok", data, meta };
  } catch (error) {
    return toDown(error, cacheKey);
  }
}

export function dataOr<T>(result: Loaded<T>, fallback: T): T {
  return result.state === "ok" ? result.data ?? fallback : fallback;
}
