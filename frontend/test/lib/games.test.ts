import { describe, expect, it } from "vitest";

import { describeFreshness } from "@/lib/freshness";
import { gameNote, gamePhase, groupByDate, latestFinishedSlate, nextSlate, toGameView } from "@/lib/games";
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
    expect(toGameView(game("0022600001", "2026-12-20", { status }), "2026-12-24")).toMatchObject({ phase, statusText: text });
  });

  it("falls back to the date when there is no status", () => {
    expect(gamePhase(game("1", "2026-12-20", { status: null }), "2026-12-24")).toBe("final");
    expect(gamePhase(scheduled("1", "2026-12-20", { status: null }), "2026-12-24")).toBe("scheduled");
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
  ]);

  it("groups by day in order and drops duplicates", () => {
    expect(slates.map((slate) => [slate.date, slate.games.length])).toEqual([["2026-12-22", 1], ["2026-12-23", 2], ["2026-12-25", 1]]);
  });

  it("prefers a complete day over a half-loaded newer one", () => {
    expect(latestFinishedSlate(slates, "2026-12-24")?.date).toBe("2026-12-22");
    expect(latestFinishedSlate(groupByDate([game("2", "2026-12-23"), scheduled("3", "2026-12-23")]), "2026-12-24")?.date).toBe("2026-12-23");
  });

  it("finds the next day with games", () => {
    expect(nextSlate(slates, "2026-12-24")?.date).toBe("2026-12-25");
    expect(nextSlate(slates, "2026-12-25")).toBeNull();
  });
});

describe("describeFreshness", () => {
  const upcoming = scheduled("9", "2026-12-25");

  it("says plainly what the results cover", () => {
    const slates = groupByDate([game("1", "2026-12-23"), upcoming]);
    expect(describeFreshness(slates, "2026-12-24", 9, true)).toEqual({
      through: "2026-12-23", late: false, text: "Results through last night. Updated every morning.",
    });
  });

  it("does not call a day off late", () => {
    const slates = groupByDate([game("1", "2026-12-22"), upcoming]);
    expect(describeFreshness(slates, "2026-12-24", 20, true).late).toBe(false);
  });

  it("gives the morning job until noon before warning about last night", () => {
    const slates = groupByDate([game("1", "2026-12-22"), scheduled("2", "2026-12-23"), upcoming]);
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
    expect(describeFreshness([], "2026-12-24", 12, true)).toEqual({ through: null, late: false, text: "" });
  });
});
