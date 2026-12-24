import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A small stand-in for Next's persistent cache with the behaviour we rely on: a value is
// stored only when the callback resolves, and a failed refresh keeps the old value.
const store = vi.hoisted(() => new Map<string, { value: string; stale: boolean }>());
vi.mock("next/cache", () => ({
  unstable_cache: (callback: () => Promise<unknown>, key: string[]) => async () => {
    const id = key.join("|");
    const entry = store.get(id);
    if (entry && !entry.stale) return JSON.parse(entry.value);
    try {
      const value = await callback();
      store.set(id, { value: JSON.stringify(value), stale: false });
      return entry ? JSON.parse(entry.value) : value;
    } catch (error) {
      if (entry) return JSON.parse(entry.value);
      throw error;
    }
  },
}));

const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const ok = (data: unknown) => respond(200, { ok: true, data, meta: { source: "db", as_of: null, stale: false } });

describe("loadStats", () => {
  beforeEach(() => {
    vi.resetModules();
    store.clear();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("BACKEND_API_KEY", "test-key");
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const load = async () => {
    const { loadStats } = await import("@/lib/statsCache");
    return loadStats<number[]>("/v1/games", { tags: ["scores"] });
  };

  it.each([
    ["a refused connection", () => Promise.reject(new TypeError("fetch failed"))],
    ["a 503", () => Promise.resolve(respond(503, { ok: false, error: { message: "asleep" } }))],
    ["a 429", () => Promise.resolve(respond(429, { ok: false, error: { message: "slow down" } }))],
  ])("reports %s as down and never stores it", async (_label, failure) => {
    const fetchSpy = vi.fn(failure);
    vi.stubGlobal("fetch", fetchSpy);
    expect(await load()).toEqual({ state: "down" });
    expect(store.size).toBe(0);

    fetchSpy.mockImplementation(async () => ok([1]));
    expect(await load()).toMatchObject({ state: "ok", data: [1] });
  });

  it("only calls something missing when the backend answered 404", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => respond(404, { ok: false, error: { message: "no" } })));
    expect(await load()).toEqual({ state: "missing" });
    expect(store.size).toBe(0);
  });

  it("passes an empty answer through without storing it", async () => {
    const fetchSpy = vi.fn(async () => ok([]));
    vi.stubGlobal("fetch", fetchSpy);
    expect(await load()).toMatchObject({ state: "ok", data: [] });
    expect(store.size).toBe(0);
    await load();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("keeps serving the last good answer while the backend sleeps or comes back empty", async () => {
    const fetchSpy = vi.fn(async () => ok([1, 2]));
    vi.stubGlobal("fetch", fetchSpy);
    await load();
    for (const entry of store.values()) entry.stale = true;

    fetchSpy.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect(await load()).toMatchObject({ state: "ok", data: [1, 2] });
    fetchSpy.mockResolvedValueOnce(ok([]));
    expect(await load()).toMatchObject({ state: "ok", data: [1, 2] });
  });

  it("sends no visitor identity on shared reads", async () => {
    vi.stubEnv("VERCEL", "1");
    const fetchSpy = vi.fn(async (_url: string, _init: RequestInit) => ok([1]));
    vi.stubGlobal("fetch", fetchSpy);
    await load();
    const sent = new Headers(fetchSpy.mock.calls[0][1].headers);
    expect(sent.get("x-api-key")).toBe("test-key");
    expect(sent.has("x-shai-visitor-id")).toBe(false);
  });

  it("reads straight through in development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const fetchSpy = vi.fn(async () => ok([1]));
    vi.stubGlobal("fetch", fetchSpy);
    await load();
    await load();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(store.size).toBe(0);
  });
});

describe("player lookups", () => {
  beforeEach(() => {
    vi.resetModules();
    store.clear();
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("BACKEND_API_KEY", "test-key");
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const route = (answers: Record<string, () => Response | Promise<Response>>) =>
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const match = Object.keys(answers).find((path) => url.includes(path));
      return match ? answers[match]() : ok([]);
    }));
  const down = () => Promise.reject(new TypeError("fetch failed"));

  it("does not say a player is missing when the lookup timed out", async () => {
    route({ "/v1/resolve": down });
    const { findPlayerId } = await import("@/lib/queries");
    expect(await findPlayerId("lebron-james")).toEqual({ state: "down" });
  });

  it("double-checks an empty resolver before giving up", async () => {
    route({
      "/v1/resolve": () => ok({ player: null }),
      "/v1/search/suggestions": () => ok([{ type: "player", id: 2544, name: "LeBron James" }]),
    });
    const { findPlayerId } = await import("@/lib/queries");
    expect(await findPlayerId("lebron-james")).toMatchObject({ state: "ok", data: { id: 2544 } });
  });

  it("reports a miss only when both lookups answered, and does not store it", async () => {
    route({ "/v1/resolve": () => ok({ player: null }), "/v1/search/suggestions": () => ok([]) });
    const { findPlayerId } = await import("@/lib/queries");
    expect(await findPlayerId("nobody-atall")).toEqual({ state: "missing" });
    expect(store.size).toBe(0);
  });

  it("treats a player with every section down as unavailable, not unknown", async () => {
    route({ "/v1/": down });
    const { getPlayerCore } = await import("@/lib/queries");
    expect(await getPlayerCore(2544)).toEqual({ state: "down" });
  });

  it("names the sections that failed and does not store the partial page", async () => {
    route({
      "/info": () => ok({ player_id: 2544, display_name: "LeBron James" }),
      "season_type=Playoffs": down,
      "/career": () => ok([{ season_id: "2025-26", games_played: 10, minutes: 350, points: 250, rebounds: 80, assists: 70 }]),
    });
    const { getPlayerCore } = await import("@/lib/queries");
    const result = await getPlayerCore(2544);
    expect(result).toMatchObject({ state: "ok", data: { name: "LeBron James", unavailable: ["playoffs"] } });
    expect(store.size).toBe(0);
  });
});
