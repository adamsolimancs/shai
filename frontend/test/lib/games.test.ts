import { describe, expect, it } from "vitest";

import { describeFreshness } from "@/lib/freshness";
import { currentSlate, gameNote, gamePhase, groupByDate, latestResults, nextSlate, overdueGames, previousSlate, toGameView } from "@/lib/games";
import type { Game } from "@/lib/types";

const game = (id: string, date: string, overrides: Partial<Game> = {}): Game => ({
  game_id: id,
  date,
  status: "Final",
  home_team_id: 1610612747,
  home_team_name: "Lakers",
  home_team_score: 110,
  away_team_id: 1610612738,
  away_team_name: "Celtics",
  away_team_score: 102,
  ...overrides,
});
const scheduled = (id: string, date: string, overrides: Partial<Game> = {}) =>
  game(id, date, { status: "Scheduled", home_team_score: null, away_team_score: null, ...overrides });

// Noon in New York, before anything on that day has started.
const noonOn = (date: string) => new Date(`${date}T17:00:00Z`);

describe("toGameView", () => {
  it.each([
    ["Final", "final", "Final"],
    ["Final/OT", "final", "Final/OT"],
    ["Final/OT2", "final", "Final/2OT"],
    ["Final/3OT", "final", "Final/3OT"],
    ["Q3 04:12", "live", "Q3 04:12"],
    ["7:30 pm ET", "scheduled", ""],
    ["Postponed", "off", "Postponed"],
  ])("reads the status %s", (status, phase, text) => {
    expect(toGameView(game("0022600001", "2026-12-20", { status }), noonOn("2026-12-19"))).toMatchObject({ phase, statusText: text });
  });

  it("falls back to the date when there is no status", () => {
    expect(gamePhase(game("1", "2026-12-20", { status: null }), noonOn("2026-12-24"))).toBe("final");
    expect(gamePhase(scheduled("1", "2026-12-25", { status: null }), noonOn("2026-12-24"))).toBe("scheduled");
  });

  it("does not call a game upcoming once it has started", () => {
    const christmas = scheduled("1", "2026-12-25", { start_time: "2026-12-25T17:00:00Z" });
    expect(toGameView(christmas, new Date("2026-12-25T16:59:00Z"))).toMatchObject({ phase: "scheduled", statusText: "" });
    expect(toGameView(christmas, new Date("2026-12-25T17:00:00Z"))).toMatchObject({ phase: "awaiting", statusText: "Awaiting score", hasScore: false });
  });

  it("without a real tip-off time, waits for the day to be over", () => {
    // Midnight UTC is how some sources say that they do not know.
    for (const start_time of [null, "2026-12-25T00:00:00Z"]) {
      const game = scheduled("1", "2026-12-25", { start_time });
      expect(gamePhase(game, new Date("2026-12-26T04:59:00Z"))).toBe("scheduled");
      expect(gamePhase(game, new Date("2026-12-26T05:00:00Z"))).toBe("awaiting");
    }
  });

  it("marks the winner and keeps placeholder scores off unplayed games", () => {
    expect(toGameView(game("1", "2026-12-20"))).toMatchObject({ home: { won: true }, away: { won: false }, hasScore: true });
    const unplayed = toGameView(scheduled("2", "2026-12-25", { home_team_score: 0, away_team_score: 0 }));
    expect(unplayed.hasScore).toBe(false);
    expect(unplayed.home.won || unplayed.away.won).toBe(false);
  });

  it("does not put today's identity on a relocated team", () => {
    const view = toGameView(game("1", "2006-01-10", { home_team_id: 1610612760, home_team_name: "SuperSonics" }));
    expect(view.home).toMatchObject({ name: "SuperSonics", franchise: undefined });
  });
});

describe("gameNote", () => {
  it.each([
    ["0012600004", "Preseason"],
    ["0022600004", ""],
    ["0052500101", "Play-in"],
    ["0062600001", "NBA Cup final"],
    ["0042500103", "First round, game 3"],
    ["0042500407", "NBA Finals, game 7"],
  ])("%s is %s", (id, note) => expect(gameNote(id)).toBe(note));
});

describe("slates", () => {
  const slates = groupByDate([
    scheduled("5", "2026-12-25"),
    game("1", "2026-12-22"),
    game("2", "2026-12-23"),
    scheduled("3", "2026-12-23"),
    game("1", "2026-12-22"),
  ], noonOn("2026-12-24"));

  it("groups by day in order and drops duplicates", () => {
    expect(slates.map((slate) => [slate.date, slate.games.length])).toEqual([["2026-12-22", 1], ["2026-12-23", 2], ["2026-12-25", 1]]);
  });

  it("has the newest results, also when that day still misses some", () => {
    expect(latestResults(slates)?.date).toBe("2026-12-23");
    expect(latestResults(groupByDate([scheduled("3", "2026-12-23")], noonOn("2026-12-24")))).toBeNull();
  });

  it("has the games before a day, whether or not their scores are in", () => {
    expect(previousSlate(slates, "2026-12-25")?.date).toBe("2026-12-23");
    expect(previousSlate(slates, "2026-12-22")).toBeNull();
    const morning = groupByDate([game("1", "2026-12-23"), scheduled("2", "2026-12-25"), scheduled("3", "2026-12-26")], new Date("2026-12-26T12:05:00Z"));
    expect(previousSlate(morning, "2026-12-26")?.date).toBe("2026-12-25");
  });

  it("passes over a day that was called off, in both directions", () => {
    const off = groupByDate(
      [game("1", "2026-12-22"), scheduled("2", "2026-12-23", { status: "Postponed" }), scheduled("3", "2026-12-25", { status: "Postponed" }), scheduled("4", "2026-12-26")],
      noonOn("2026-12-24"),
    );
    expect(previousSlate(off, "2026-12-24")?.date).toBe("2026-12-22");
    expect(nextSlate(off, "2026-12-24")?.date).toBe("2026-12-26");
  });

  it("does not wait for the result of a game that was called off", () => {
    const missing = scheduled("1", "2026-12-22");
    const off = scheduled("2", "2026-12-22", { status: "Postponed" });
    expect(overdueGames(groupByDate([missing, off], noonOn("2026-12-24")), "2026-12-24", 12)).toBe(1);
  });

  it("finds the next day with games", () => {
    expect(nextSlate(slates, "2026-12-24")?.date).toBe("2026-12-25");
    expect(nextSlate(slates, "2026-12-25")).toBeNull();
  });
});

describe("the slate on show", () => {
  const christmas = [
    game("1", "2026-12-25", { start_time: "2026-12-25T17:00:00Z" }),
    scheduled("2", "2026-12-25", { start_time: "2026-12-26T03:30:00Z" }),
  ];
  const at = (now: string, games: Game[]) => currentSlate(groupByDate(games, new Date(now)), new Date(now))?.date ?? null;

  it.each([
    ["ten past midnight in New York", "2026-12-26T05:10:00Z", "2026-12-25"],
    ["the next morning", "2026-12-26T13:00:00Z", "2026-12-25"],
    ["a minute more than six hours before the next tip-off", "2026-12-26T17:59:00Z", "2026-12-25"],
    ["six hours before the next tip-off", "2026-12-26T18:00:00Z", "2026-12-26"],
  ])("%s", (_, now, date) => {
    const evening = scheduled("3", "2026-12-26", { start_time: "2026-12-27T00:00:00Z" });
    expect(at(now, [game("0", "2026-12-23"), ...christmas, evening])).toBe(date);
  });

  it("stays through days without games", () => {
    const later = scheduled("3", "2026-12-28", { start_time: "2026-12-29T00:00:00Z" });
    expect(at("2026-12-27T20:00:00Z", [...christmas, later])).toBe("2026-12-25");
  });

  it("goes by the first game of a day, whatever order they came in", () => {
    const [late, early] = [scheduled("3", "2026-12-26", { start_time: "2026-12-27T03:00:00Z" }), scheduled("4", "2026-12-26", { start_time: "2026-12-26T18:00:00Z" })];
    expect(at("2026-12-26T12:00:00Z", [...christmas, late, early])).toBe("2026-12-26");
  });

  it("changes at six in the morning in New York when no time is known", () => {
    const unknown = scheduled("3", "2026-12-26", { start_time: null });
    expect(at("2026-12-26T10:59:00Z", [...christmas, unknown])).toBe("2026-12-25");
    expect(at("2026-12-26T11:00:00Z", [...christmas, unknown])).toBe("2026-12-26");
  });

  it("is not taken over by a day on which every game was called off", () => {
    expect(at("2026-12-26T23:00:00Z", [...christmas, scheduled("3", "2026-12-26", { status: "Postponed" })])).toBe("2026-12-25");
  });

  it("does not go by the tip-off of a game that was called off", () => {
    const early = scheduled("3", "2026-12-26", { start_time: "2026-12-26T18:00:00Z", status: "Postponed" });
    const evening = scheduled("4", "2026-12-26", { start_time: "2026-12-27T01:00:00Z" });
    expect(at("2026-12-26T12:05:00Z", [...christmas, early, evening])).toBe("2026-12-25");
    expect(at("2026-12-26T19:00:00Z", [...christmas, early, evening])).toBe("2026-12-26");
  });

  it("is missing before the first game of a season", () => {
    expect(at("2026-10-19T12:00:00Z", [scheduled("1", "2026-10-20", { start_time: "2026-10-20T23:00:00Z" })])).toBeNull();
  });
});

describe("describeFreshness", () => {
  const upcoming = scheduled("9", "2026-12-25");

  it("says plainly what the results cover", () => {
    const slates = groupByDate([game("1", "2026-12-23"), upcoming], noonOn("2026-12-24"));
    expect(describeFreshness(slates, "2026-12-24", 9, true)).toEqual({
      late: false, text: "Results through Wed, Dec 23. Updated every morning.",
    });
  });

  it("says when the missing scores come, and once they are late, which day the newest ones are from", () => {
    const now = new Date("2026-12-26T05:10:00Z");
    const slates = groupByDate([game("1", "2026-12-23"), game("2", "2026-12-25"), scheduled("3", "2026-12-25", { start_time: "2026-12-26T03:30:00Z" })], now);
    expect(describeFreshness(slates, "2026-12-26", 0, true)).toEqual({ late: false, text: "Final scores arrive every morning." });
    expect(describeFreshness(slates, "2026-12-26", 12, true)).toEqual({ late: true, text: "Results are running behind. The latest we have are from Fri, Dec 25." });
  });

  it("does not call a day off late", () => {
    const slates = groupByDate([game("1", "2026-12-22"), upcoming], noonOn("2026-12-24"));
    expect(describeFreshness(slates, "2026-12-24", 20, true).late).toBe(false);
  });

  it("gives the morning job until noon before warning about last night", () => {
    const slates = groupByDate([game("1", "2026-12-22"), scheduled("2", "2026-12-23"), upcoming], noonOn("2026-12-24"));
    expect(describeFreshness(slates, "2026-12-24", 8, true).late).toBe(false);
    const noon = describeFreshness(slates, "2026-12-24", 12, true);
    expect(noon.late).toBe(true);
    expect(noon.text).toBe("Results are running behind. The latest we have are from Tue, Dec 22.");
  });

  it("without a schedule, warns only past the longest break in a season", () => {
    const slates = groupByDate([game("1", "2026-12-10")]);
    expect(describeFreshness(slates, "2026-12-18", 12, true).late).toBe(false);
    expect(describeFreshness(slates, "2026-12-24", 12, true).late).toBe(true);
    expect(describeFreshness(slates, "2026-12-24", 12, false).late).toBe(false);
  });

  it("stays quiet when there is nothing to describe", () => {
    expect(describeFreshness([], "2026-12-24", 12, true)).toEqual({ late: false, text: "" });
  });
});
