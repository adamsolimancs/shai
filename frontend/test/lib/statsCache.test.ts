import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A small stand-in for Next's persistent cache with the behaviour we rely on: a value is
// stored only when the callback resolves, and a failed refresh keeps the old value.
const store = vi.hoisted(() => new Map<string, { value: string; stale: boolean }>());
const incoming = vi.hoisted(() => ({ ip: "192.0.2.1", insideCache: false }));
vi.mock("next/cache", () => ({
  unstable_cache: (callback: () => Promise<unknown>, key: string[]) => async () => {
    const id = key.join("|");
    const entry = store.get(id);
    if (entry && !entry.stale) return JSON.parse(entry.value);
    incoming.insideCache = true;
    try {
      const value = await callback();
      store.set(id, { value: JSON.stringify(value), stale: false });
      return entry ? JSON.parse(entry.value) : value;
    } catch (error) {
      if (entry) return JSON.parse(entry.value);
      throw error;
    } finally {
      incoming.insideCache = false;
    }
  },
}));
vi.mock("next/headers", () => ({
  headers: async () => {
    // Next forbids this too.
    if (incoming.insideCache) throw new Error("headers() used inside a cache scope");
    return new Headers({ "x-vercel-forwarded-for": incoming.ip });
  },
}));

const KEY = "test-key";
const visitorId = (ip: string) => createHmac("sha256", KEY).update(`visitor:v1:${ip}`).digest("hex");
const respond = (status: number, body: unknown, headers?: HeadersInit) => new Response(JSON.stringify(body), { status, headers });
const ok = (data: unknown, source = "db") => respond(200, { ok: true, data, meta: { source, as_of: null, stale: false } });
const asleep = () => Promise.reject(new TypeError("fetch failed"));
const limited = () => respond(429, { ok: false, error: { message: "slow down" } }, { "Retry-After": "30" });

type Answer = () => Response | Promise<Response>;
// Answers by path fragment, first match wins. Records what was asked and for whom.
function backend(answers: Record<string, Answer>) {
  const calls: { path: string; visitor: string | null; shared: string | null }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    calls.push({
      path: url.replace(/^https?:\/\/[^/]+/, ""),
      visitor: headers.get("x-shai-visitor-id"),
      shared: headers.get("x-shai-shared-read"),
    });
    const match = Object.keys(answers).find((fragment) => url.includes(fragment));
    return match ? answers[match]() : ok([]);
  }));
  return calls;
}

const career = [{ season_id: "2025-26", games_played: 10, minutes: 350, points: 250, rebounds: 80, assists: 70 }];

beforeEach(() => {
  vi.resetModules();
  store.clear();
  incoming.ip = "192.0.2.1";
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("VERCEL", "1");
  vi.stubEnv("BACKEND_API_KEY", KEY);
  vi.stubEnv("NBA_DEFAULT_SEASON", "2026-27");
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  delete (globalThis as { __shaiStats?: unknown }).__shaiStats;
  vi.restoreAllMocks();
});

const queries = () => import("@/lib/queries");

describe("what gets stored", () => {
  const load = async () => {
    const { loadStats } = await import("@/lib/statsCache");
    return loadStats<number[]>("/v1/games", { reader: { visitor: null }, tags: ["scores"] });
  };

  it.each<[string, Answer, object]>([
    ["a refused connection", asleep, { state: "down" }],
    ["a 503", () => respond(503, { ok: false, error: { message: "asleep" } }), { state: "down" }],
    ["a 429", limited, { state: "down", retryAfter: 30 }],
  ])("%s is down, is never stored, and recovers", async (_label, failure, expected) => {
    backend({ "/v1/games": failure });
    expect(await load()).toEqual(expected);
    expect(store.size).toBe(0);
    backend({ "/v1/games": () => ok([1]) });
    expect(await load()).toMatchObject({ state: "ok", data: [1] });
  });

  it.each([404, 422])("only calls something missing when the backend answered with a refusal (%s)", async (status) => {
    backend({ "/v1/games": () => respond(status, { ok: false, error: { message: "no" } }) });
    expect(await load()).toEqual({ state: "missing" });
    expect(store.size).toBe(0);
  });

  it("passes an empty answer through without storing it", async () => {
    const calls = backend({ "/v1/games": () => ok([]) });
    expect(await load()).toMatchObject({ state: "ok", data: [] });
    await load();
    expect(store.size).toBe(0);
    expect(calls).toHaveLength(2);
  });

  it("keeps serving the last good answer while the backend sleeps or comes back empty", async () => {
    backend({ "/v1/games": () => ok([1, 2]) });
    await load();
    for (const answer of [asleep, () => ok([])]) {
      for (const entry of store.values()) entry.stale = true;
      backend({ "/v1/games": answer });
      expect(await load()).toMatchObject({ state: "ok", data: [1, 2] });
    }
  });

  it("holds answers in memory for a minute in development, and survives a failure", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.useFakeTimers();
    const calls = backend({ "/v1/games": () => ok([1]) });
    await load();
    await load();
    expect(calls).toHaveLength(1);
    expect(store.size).toBe(0);
    vi.advanceTimersByTime(61_000);
    backend({ "/v1/games": limited });
    expect(await load()).toMatchObject({ state: "ok", data: [1] });
    backend({ "/v1/games": () => ok([2]) });
    expect(await load()).toMatchObject({ state: "ok", data: [2] });
  });

  it("can read straight through in development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("STATS_DEV_CACHE_SECONDS", "0");
    const calls = backend({ "/v1/games": () => ok([1]) });
    await load();
    await load();
    expect(calls).toHaveLength(2);
  });
});

describe("whose rate limit pays", () => {
  it("marks reads the app chose as shared, with no visitor attached", async () => {
    const calls = backend({ "/v1/": () => ok([{ id: 1 }]) });
    const q = await queries();
    await Promise.all([
      q.getRollingSlate(),
      q.getLatestGames(),
      q.getStandings("2026-27"),
      q.getTeamStats("2026-27"),
      q.getLeaders("PTS", "2026-27", "Regular Season", 10),
      q.getNews(),
      q.getTeamGames(1610612747, "2026-27"),
      q.getRoster(1610612747, "2026-27"),
      q.getTeamHistory(1610612747),
      q.getTeamDetails(1610612747),
    ]);
    expect(calls).toHaveLength(10);
    for (const call of calls) expect(call).toMatchObject({ shared: "1", visitor: null });
  });

  it("charges reads the visitor chose to that visitor", async () => {
    const calls = backend({ "/career": () => ok(career), "/v1/resolve": () => ok({ player: { id: 2544 } }), "/v1/": () => ok([{ id: 1 }]) });
    const q = await queries();
    await q.findPlayerId("lebron-james");
    await q.getPlayerCore(2544);
    await q.getGameLog(2544, "2026-27", "Regular Season");
    await q.getBoxScore("0022600422");
    await q.getWeekGames("2026-12-22");
    await q.getStandings("2015-16");
    await q.getTeamGames(1610612747, "2015-16");
    await q.getLeaders("PTS", "2026-27", "Playoffs", 10);
    expect(calls.length).toBeGreaterThanOrEqual(13);
    for (const call of calls) expect(call).toMatchObject({ visitor: visitorId("192.0.2.1"), shared: null });
  });

  it("shares one stored copy between visitors and keeps identity out of it", async () => {
    const calls = backend({ "/v1/boxscores": () => ok({ game_id: "0022600422" }) });
    const first = await (await queries()).getBoxScore("0022600422");
    incoming.ip = "192.0.2.2";
    vi.resetModules();
    const second = await (await queries()).getBoxScore("0022600422");
    expect(second).toEqual(first);
    expect(calls).toHaveLength(1);
    const stored = JSON.stringify([...store.entries()]);
    expect(stored).not.toContain(visitorId("192.0.2.1"));
    expect(stored).not.toContain("192.0.2");
  });

  it("asks at most once a minute for a shared read that is empty", async () => {
    vi.useFakeTimers();
    const calls = backend({ "/v1/games": () => ok([]) });
    const { loadStats } = await import("@/lib/statsCache");
    const load = () => loadStats("/v1/games", { reader: "shared", tags: ["scores"] });
    for (let index = 0; index < 5; index += 1) expect(await load()).toMatchObject({ state: "ok", data: [] });
    expect(calls).toHaveLength(1);
    vi.advanceTimersByTime(60_001);
    await load();
    expect(calls).toHaveLength(2);
  });
});

describe("input from the URL", () => {
  it("never reaches the backend when it cannot be real", async () => {
    const calls = backend({});
    const q = await queries();
    const { parsePlayerId } = await import("@/lib/validate");
    for (const id of ["0", "007", "-1", "1.5", "2500001", "999999999", "600100000", "99999999999", "abc", ""]) expect(parsePlayerId(id)).toBeNull();
    for (const id of ["2", "2544", "1643000", "600000015"]) expect(parsePlayerId(id)).toBe(Number(id));
    const attempts = [
      ...["0022600", "abc", "0072600422", "0022700001", "0029500001", "00226004221", "../meta"].map((id) => q.getBoxScore(id)),
      ...["2026-02-30", "1990-01-01", "2031-01-01", "today"].map((date) => q.getWeekGames(date)),
      ...["1995-96", "2027-28", "2024-26", "x"].flatMap((season) => [
        q.getStandings(season), q.getTeamStats(season), q.getTeamGames(1610612747, season), q.getRoster(1610612747, season),
        q.getGameLog(2544, season, "Regular Season"), q.getLeaders("PTS", season, "Regular Season", 10),
      ]),
      ...["", "a", "%%%", "x".repeat(61), "🏀"].map((slug) => q.findPlayerId(slug)),
    ];
    for (const result of await Promise.all(attempts)) expect(result).toEqual({ state: "missing" });
    expect(calls).toHaveLength(0);
  });

  it("accepts names with accents", async () => {
    const calls = backend({ "/v1/resolve": () => ok({ player: { id: 1629029 } }) });
    expect(await (await queries()).findPlayerId("Luka Dončić")).toMatchObject({ data: 1629029 });
    expect(calls[0].path).toBe("/v1/resolve?player=Luka+Doncic");
  });
});

describe("player lookups", () => {
  it("does not say a player is missing when a lookup failed, and does not remember it", async () => {
    for (const failure of [asleep, limited]) {
      backend({ "/v1/resolve": failure });
      expect(await (await queries()).findPlayerId("lebron-james")).toMatchObject({ state: "down" });
    }
    expect(store.size).toBe(0);
    backend({ "/v1/resolve": () => ok({ player: { id: 2544 } }) });
    expect(await (await queries()).findPlayerId("lebron-james")).toMatchObject({ state: "ok", data: 2544 });
  });

  it("double-checks an empty resolver before giving up", async () => {
    backend({
      "/v1/resolve": () => ok({ player: null }),
      "/v1/search/suggestions": () => ok([{ type: "player", id: 2544, name: "LeBron James" }]),
    });
    expect(await (await queries()).findPlayerId("lebron-james")).toMatchObject({ state: "ok", data: 2544 });
  });

  it("does not trust an empty search that never reached the database", async () => {
    backend({ "/v1/resolve": () => ok({ player: null }), "/v1/search/suggestions": () => ok([], "memory") });
    expect(await (await queries()).findPlayerId("nobody-atall")).toEqual({ state: "down" });
    expect(store.size).toBe(0);
  });

  it("remembers a confirmed miss for about ten minutes", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-24T12:00:00Z") });
    const calls = backend({ "/v1/resolve": () => ok({ player: null }), "/v1/search/suggestions": () => ok([]) });
    const find = async () => {
      vi.resetModules();
      return (await queries()).findPlayerId("nobody-atall");
    };
    expect(await find()).toEqual({ state: "missing" });
    expect(await find()).toEqual({ state: "missing" });
    expect(calls).toHaveLength(2);
    vi.advanceTimersByTime(10 * 60_000);
    await find();
    expect(calls).toHaveLength(4);
  });

  it("remembers a box score the backend answered 404 for, but not one that failed", async () => {
    const read = async () => {
      vi.resetModules();
      return (await queries()).getBoxScore("0022609999");
    };
    let calls = backend({ "/v1/boxscores": () => respond(503, { ok: false, error: { message: "asleep" } }) });
    await read();
    await read();
    expect(calls).toHaveLength(2);
    calls = backend({ "/v1/boxscores": () => respond(404, { ok: false, error: { message: "no" } }) });
    expect(await read()).toEqual({ state: "missing" });
    expect(await read()).toEqual({ state: "missing" });
    expect(calls).toHaveLength(1);
  });

  it("needs a live database before it calls a player id unknown", async () => {
    const nobody = { "/v1/resolve": () => ok({ player: null }), "/info": () => ok(null) };
    backend({ ...nobody, "/v1/search/suggestions": () => ok([], "memory") });
    expect(await (await queries()).getPlayerCore(1999999)).toEqual({ state: "down" });
    vi.resetModules();
    backend({ ...nobody, "/v1/search/suggestions": () => ok([{ type: "player", id: 2544, name: "LeBron James" }]) });
    expect(await (await queries()).getPlayerCore(1999999)).toEqual({ state: "missing" });
  });

  it("passes on the longest wait the backend asked for", async () => {
    backend({ "/v1/": limited });
    expect(await (await queries()).getPlayerCore(2544)).toEqual({ state: "down", retryAfter: 30 });
  });

  it("names the sections that failed and does not store the partial page", async () => {
    backend({
      "/info": () => ok({ player_id: 2544, display_name: "LeBron James" }),
      "season_type=Playoffs": asleep,
      "/career": () => ok(career),
    });
    const result = await (await queries()).getPlayerCore(2544);
    expect(result).toMatchObject({ state: "ok", data: { name: "LeBron James", unavailable: ["playoffs"] } });
    expect(store.size).toBe(0);
  });
});
