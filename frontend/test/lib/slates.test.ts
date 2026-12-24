import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => ({ getRollingSlate: vi.fn(), getLatestGames: vi.fn() }));
vi.mock("@/lib/queries", () => queries);

import { getCurrentSlates } from "@/lib/slates";

const ok = (data: unknown) => ({ state: "ok", data, meta: {} });
const game = (id: string, date: string, status: string, scores: [number, number] | null = null) => ({
  game_id: id, date, status, away_team_id: 1610612738, home_team_id: 1610612747, away_team_score: scores?.[0] ?? null, home_team_score: scores?.[1] ?? null,
});

describe("getCurrentSlates", () => {
  beforeEach(() => {
    queries.getRollingSlate.mockReset();
    queries.getLatestGames.mockReset();
    // 9 in the evening in New York, already the next day in UTC.
    vi.setSystemTime(new Date("2026-12-25T02:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("goes by the date in New York and asks once when the last two weeks have results", async () => {
    queries.getRollingSlate.mockResolvedValue(ok([game("1", "2026-12-23", "Final", [102, 110]), game("2", "2026-12-25", "Scheduled")]));
    expect(await getCurrentSlates()).toMatchObject({ state: "ok", today: "2026-12-24", latest: { date: "2026-12-23" }, scheduleLoaded: true });
    expect(queries.getLatestGames).not.toHaveBeenCalled();
  });

  it("looks further back when nothing finished in two weeks, and keeps the schedule it had", async () => {
    queries.getRollingSlate.mockResolvedValue(ok([game("2", "2026-12-25", "Scheduled")]));
    queries.getLatestGames.mockResolvedValue(ok([game("1", "2026-12-01", "Final", [99, 98])]));
    const current = await getCurrentSlates();
    expect(current).toMatchObject({ latest: { date: "2026-12-01" }, scheduleLoaded: true });
    expect(current.state === "ok" && current.slates.map((slate) => slate.date)).toEqual(["2026-12-01", "2026-12-25"]);
  });

  it("knows an empty league from one it could not ask about", async () => {
    queries.getRollingSlate.mockResolvedValue(ok([]));
    queries.getLatestGames.mockResolvedValue(ok([]));
    expect(await getCurrentSlates()).toMatchObject({ state: "ok", latest: null, scheduleLoaded: false, freshness: { text: "" } });

    queries.getLatestGames.mockResolvedValue({ state: "down", retryAfter: 30 });
    expect(await getCurrentSlates()).toEqual({ state: "down", retryAfter: 30 });
  });

  it.each([[{ state: "down", retryAfter: 30 }, { state: "down", retryAfter: 30 }], [{ state: "missing" }, { state: "down" }]])(
    "passes on %j as %j", async (answer, expected) => {
      queries.getRollingSlate.mockResolvedValue(answer);
      expect(await getCurrentSlates()).toEqual(expected);
      expect(queries.getLatestGames).not.toHaveBeenCalled();
    });
});
