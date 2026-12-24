// The daily data job refreshes these through POST /api/revalidate.
export const CACHE_TAGS = ["scores", "standings", "leaders", "players", "teams", "news"] as const;

export type CacheTag = (typeof CACHE_TAGS)[number];

export function isCacheTag(value: unknown): value is CacheTag {
  return typeof value === "string" && (CACHE_TAGS as readonly string[]).includes(value);
}
