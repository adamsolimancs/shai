import "server-only";

import { unstable_cache } from "next/cache";

import type { Reader } from "@/lib/backendHeaders";
import type { CacheTag } from "@/lib/cacheTags";
import { isNotFoundError, NbaApiError, nbaFetchEnvelope, type Envelope } from "@/lib/nbaApi";

// Stats change once a day and the backend sleeps when idle, so every shared read goes
// through a cache that outlives the request. Four rules keep it honest:
//
//  1. An expired entry is served straight away while Next refreshes it in the
//     background. If that refresh fails, the old entry stays.
//  2. A failure is thrown, never returned, so it can never be stored.
//  3. An empty answer is passed on but not stored. It is a real "no data yet", and that
//     changes as soon as a season is loaded.
//  4. Who asked is never part of the key or the value. It only decides whose rate
//     limit pays for a miss (see Reader).
//
// unstable_cache is used instead of "use cache" because its entries persist across
// server instances and deployments. "use cache" keeps them in one instance's memory.

const HOUR = 3600;
const MISS_MINUTES = 10;

// Next's cache is for production only, so newly loaded data shows up quickly in development.
const enabled = () => process.env.NODE_ENV === "production";

// Development keeps answers in memory for a minute instead. Without that, clicking through
// a few pages uses up the backend's 60 requests a minute. It hangs off globalThis because
// editing a file reloads this module.
const devSeconds = () => (process.env.NODE_ENV === "development" ? Number(process.env.STATS_DEV_CACHE_SECONDS ?? 60) : 0);
type DevEntry = { at: number; value: unknown };
const devStore = () => ((globalThis as { __shaiStats?: Map<string, DevEntry> }).__shaiStats ??= new Map());

async function rememberInDevelopment<T>(key: string, load: () => Promise<T>, keep: (value: T) => boolean): Promise<T> {
  const held = devStore().get(key);
  if (held && Date.now() - held.at < devSeconds() * 1000) return held.value as T;
  try {
    const value = await load();
    if (keep(value)) devStore().set(key, { at: Date.now(), value });
    return value;
  } catch (error) {
    // Same promise as production: a failure never replaces the last good copy.
    if (held && !isRefusal(error)) return held.value as T;
    throw error;
  }
}

export type Meta = Envelope<unknown>["meta"];

// "missing" means the backend looked and said no: 404, or 422 for a request it will never
// accept. "down" is everything that says nothing about whether the data exists: timeouts,
// refused connections, 5xx, 429.
export type Down = { state: "down"; retryAfter?: number };
export type Missing = { state: "missing" };
export type Loaded<T> = { state: "ok"; data: T; meta: Meta } | Missing | Down;

const isRefusal = (error: unknown) => isNotFoundError(error) || (error instanceof NbaApiError && error.status === 422);

export const MISSING_RESULT: Missing = { state: "missing" };

// A composed read that could not be completed, carrying the longest wait it was asked for.
export class StatsUnavailable extends Error {
  constructor(message: string, readonly retryAfter?: number) {
    super(message);
    this.name = "StatsUnavailable";
  }
}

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
  if (!enabled()) return devSeconds() > 0 ? rememberInDevelopment(key, load, keep) : load();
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

// Confirmed "no such thing" answers, kept for ten minutes at most so a repeated bad link
// does not keep reaching the backend. The time slot is in the key because an expired
// entry would otherwise be served once more, and a name can start existing.
async function missSlot(key: string, write: boolean): Promise<boolean> {
  const slot = Math.floor(Date.now() / (MISS_MINUTES * 60_000));
  try {
    return await unstable_cache(
      async () => {
        if (!write) throw new NotStored(false);
        return true;
      },
      ["stats-miss-v1", key, String(slot)],
      { revalidate: MISS_MINUTES * 60 },
    )();
  } catch (error) {
    if (error instanceof NotStored) return false;
    throw error;
  }
}

// Wraps a read whose key came from a visitor. `load` must return "missing" only when the
// backend confirmed it; failures come back as "down" and are never remembered.
export async function rememberMissing<T>(key: string, load: () => Promise<Loaded<T>>): Promise<Loaded<T>> {
  if (!enabled()) return load();
  if (await missSlot(key, false)) return MISSING_RESULT;
  const result = await load();
  if (result.state === "missing") await missSlot(key, true);
  return result;
}

export function hasContent(data: unknown): boolean {
  if (data == null) return false;
  return Array.isArray(data) ? data.length > 0 : true;
}

export function toFailure(error: unknown, label: string): Missing | Down {
  if (isRefusal(error)) {
    // Our own checks should have caught this one, so leave a trace.
    if (!isNotFoundError(error)) console.warn(`[stats] ${label}: the backend rejected this request as invalid`);
    return MISSING_RESULT;
  }
  // One line per failure: a sleeping backend is routine, a stack trace per section is noise.
  console.warn(`[stats] ${label}: ${error instanceof Error ? error.message : String(error)}`);
  const wait = error instanceof NbaApiError ? Number(error.retryAfter) : error instanceof StatsUnavailable ? error.retryAfter : undefined;
  return wait && Number.isFinite(wait) ? { state: "down", retryAfter: wait } : { state: "down" };
}

// One backend request, not cached here.
export async function readStats<T>(path: string, reader: Reader): Promise<Loaded<T>> {
  try {
    const { data, meta } = await nbaFetchEnvelope<T>(path, { reader, cache: "no-store" });
    return { state: "ok", data, meta };
  } catch (error) {
    return toFailure(error, path);
  }
}

// Empty answers to shared reads, held in memory for a minute. They are not worth storing,
// but reloading one page in a loop must not use up the budget everyone shares. Shared keys
// are a short fixed list, so this map stays small.
const EMPTY_HOLD_MS = 60_000;
const recentlyEmpty = new Map<string, { at: number; envelope: Envelope<unknown> }>();

async function readShared<T>(key: string, load: () => Promise<Envelope<T>>): Promise<Envelope<T>> {
  const held = recentlyEmpty.get(key);
  if (held && Date.now() - held.at < EMPTY_HOLD_MS) return held.envelope as Envelope<T>;
  const envelope = await load();
  if (hasContent(envelope.data)) recentlyEmpty.delete(key);
  else recentlyEmpty.set(key, { at: Date.now(), envelope });
  return envelope;
}

// One backend request, remembered. `key` defaults to the path; pass one when the path
// holds today's date, so yesterday's copy can still answer while the backend wakes.
export async function loadStats<T>(
  path: string | (() => string),
  { reader, tags, revalidate, key }: { reader: Reader; tags: CacheTag[]; revalidate?: number; key?: string },
): Promise<Loaded<T>> {
  const resolvePath = typeof path === "function" ? path : () => path;
  const cacheKey = key ?? resolvePath();
  const load = () => nbaFetchEnvelope<T>(resolvePath(), { reader, cache: "no-store" });
  try {
    const { data, meta } = await remember(
      cacheKey,
      () => (reader === "shared" && enabled() ? readShared(cacheKey, load) : load()),
      { tags, revalidate, keep: (envelope) => hasContent(envelope.data) },
    );
    return { state: "ok", data, meta };
  } catch (error) {
    return toFailure(error, cacheKey);
  }
}

export function dataOr<T>(result: Loaded<T>, fallback: T): T {
  return result.state === "ok" ? result.data ?? fallback : fallback;
}

// The longest wait any failed part asked for, for the page's retry timer.
export function longestWait(results: Loaded<unknown>[]): number | undefined {
  const waits = results.flatMap((result) => (result.state === "down" && result.retryAfter ? [result.retryAfter] : []));
  return waits.length ? Math.max(...waits) : undefined;
}
