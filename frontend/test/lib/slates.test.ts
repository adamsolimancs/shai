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
    expect(await getCurrentSlates()).toMatchObject({ state: "ok", today: "2026-12-24", now: "2026-12-25T02:00:00.000Z", current: { date: "2026-12-23" }, next: { date: "2026-12-25" }, previous: null, scheduleLoaded: true });
    expect(queries.getLatestGames).not.toHaveBeenCalled();
  });

  it("keeps Christmas up after midnight with only some of its scores in, then moves on to the next games", async () => {
    const at = (id: string, date: string, start_time: string, status = "Scheduled", scores: [number, number] | null = null) => ({ ...game(id, date, status, scores), start_time });
    queries.getRollingSlate.mockResolvedValue(ok([
      game("0", "2026-12-23", "Final", [99, 98]),
      at("1", "2026-12-25", "2026-12-25T17:00:00Z", "Final", [93, 91]), at("2", "2026-12-25", "2026-12-26T03:30:00Z"),
      at("3", "2026-12-26", "2026-12-26T18:00:00Z"), at("4", "2026-12-27", "2026-12-27T23:00:00Z"),
    ]));
    vi.setSystemTime(new Date("2026-12-26T05:10:00Z"));
    expect(await getCurrentSlates()).toMatchObject({ current: { date: "2026-12-25" }, next: { date: "2026-12-26" }, previous: { date: "2026-12-23" } });
    vi.setSystemTime(new Date("2026-12-26T12:00:00Z"));
    expect(await getCurrentSlates()).toMatchObject({ current: { date: "2026-12-26" }, next: { date: "2026-12-27" }, previous: { date: "2026-12-25" } });
  });

  it("keeps last night's games on the page when today's take over before their scores are in", async () => {
    queries.getRollingSlate.mockResolvedValue(ok([
      game("0", "2026-12-23", "Final", [99, 98]),
      { ...game("1", "2026-12-25", "Scheduled"), start_time: "2026-12-26T01:00:00Z" },
      { ...game("2", "2026-12-26", "Scheduled"), start_time: "2026-12-26T17:00:00Z" },
    ]));
    // Five past six, with a game at noon. The first import of the day is at 6:17.
    vi.setSystemTime(new Date("2026-12-26T11:05:00Z"));
    expect(await getCurrentSlates()).toMatchObject({ current: { date: "2026-12-26" }, next: null, previous: { date: "2026-12-25" } });
  });

  it("has today's games as the next ones before the first day of a season takes over", async () => {
    queries.getRollingSlate.mockResolvedValue(ok([{ ...game("1", "2026-12-24", "Scheduled"), start_time: "2026-12-25T03:00:00Z" }]));
    queries.getLatestGames.mockResolvedValue(ok([]));
    vi.setSystemTime(new Date("2026-12-24T15:00:00Z"));
    expect(await getCurrentSlates()).toMatchObject({ current: null, next: { date: "2026-12-24" } });
  });

  it("looks further back when nothing finished in two weeks, and keeps the schedule it had", async () => {
    queries.getRollingSlate.mockResolvedValue(ok([game("2", "2026-12-25", "Scheduled")]));
    queries.getLatestGames.mockResolvedValue(ok([game("1", "2026-12-01", "Final", [99, 98])]));
    const current = await getCurrentSlates();
    expect(current).toMatchObject({ current: { date: "2026-12-01" }, next: { date: "2026-12-25" }, scheduleLoaded: true });
    expect(current.state === "ok" && current.slates.map((slate) => slate.date)).toEqual(["2026-12-01", "2026-12-25"]);
  });

  it("knows an empty league from one it could not ask about", async () => {
    queries.getRollingSlate.mockResolvedValue(ok([]));
    queries.getLatestGames.mockResolvedValue(ok([]));
    expect(await getCurrentSlates()).toMatchObject({ state: "ok", current: null, next: null, previous: null, scheduleLoaded: false, freshness: { text: "" } });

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
