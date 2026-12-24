import { describe, expect, it } from "vitest";

import { awardSeasons, compactYears, summarizeAwards } from "@/lib/awards";
import { careerLine, coverage, missingEarlySeasons, partlyRecorded, perGame, seasonLines } from "@/lib/career";
import { careerRating, careerTitle } from "@/lib/careerRating";
import type { CareerRow } from "@/lib/types";

const row = (season: string, overrides: Partial<CareerRow> = {}): CareerRow => ({
  season_id: season,
  team_id: 1610612752,
  team_abbreviation: "NYK",
  games_played: 10,
  games_started: 10,
  minutes: 300,
  points: 100,
  rebounds: 50,
  assists: 40,
  steals: 10,
  blocks: 5,
  field_goal_pct: 0.5,
  ...overrides,
});

describe("career lines", () => {
  it("divides season totals, and prefers averages the backend already worked out", () => {
    expect(perGame(row("2023-24"), "points")).toBe(10);
    expect(perGame(row("2023-24", { points_per_game: 10.4 }), "points")).toBe(10.4);
    expect(perGame(row("2023-24", { steals: null }), "steals")).toBeNull();
    expect(perGame(row("2023-24", { games_played: 0 }), "points")).toBeNull();
  });

  it("orders seasons newest first and uses the combined row for a traded player", () => {
    const lines = seasonLines([
      row("2022-23"),
      row("2023-24", { team_abbreviation: "TOT", team_id: 0, games_played: 30, points: 600 }),
      row("2023-24", { team_abbreviation: "DAL", games_played: 20, points: 500 }),
      row("2023-24", { team_abbreviation: "LAL", games_played: 10, points: 100 }),
    ]);
    expect(lines.map((line) => line.season)).toEqual(["2023-24", "2022-23"]);
    expect(lines[0].teams.map((team) => team.abbreviation)).toEqual(["DAL", "LAL"]);
    expect(lines[0].perGame.points).toBe(20);
  });

  it("adds stints up when there is no combined row, without inventing percentages", () => {
    const [line] = seasonLines([
      row("2023-24", { team_abbreviation: "DAL", games_played: 20, points: 500 }),
      row("2023-24", { team_abbreviation: "LAL", games_played: 10, points: 100, steals: null }),
    ]);
    expect(line.totals).toMatchObject({ games: 30, points: 600, steals: null });
    expect(line.perGame.points).toBe(20);
    expect(line.fieldGoalPct).toBeNull();
  });

  it("weights career averages by games played", () => {
    const career = careerLine(seasonLines([row("2022-23"), row("2023-24", { games_played: 20, points: 400 })]));
    expect(career?.totals.games).toBe(30);
    expect(career?.perGame.points).toBeCloseTo(16.67, 2);
    expect(careerLine([])).toBeNull();
  });

  it("notices when early seasons are not loaded yet", () => {
    const lines = seasonLines([row("2026-27")]);
    expect(missingEarlySeasons(lines, { from_year: 2003 })).toBe(true);
    expect(missingEarlySeasons(lines, null, ["2005-06"])).toBe(true);
    expect(missingEarlySeasons(lines, { from_year: 2026 })).toBe(false);
    expect(missingEarlySeasons(lines, null)).toBe(false);
    expect(missingEarlySeasons([], { from_year: 1984 })).toBe(false);
  });

  it("does not trust a history that begins in the first stored season", () => {
    const lines = seasonLines([row("1997-98"), row("1996-97")]);
    expect(missingEarlySeasons(lines, null)).toBe(true);
    expect(missingEarlySeasons(lines, { from_year: 1984 })).toBe(true);
    expect(missingEarlySeasons(lines, { from_year: 1996 })).toBe(false);
  });

  it("averages a stat over the seasons that recorded it", () => {
    const lines = seasonLines([
      row("1974-75", { games_played: 20, points: 400, steals: 30, blocks: 40 }),
      row("1973-74", { games_played: 30, points: 600, steals: 30, blocks: 60 }),
      row("1972-73", { games_played: 50, points: 500, steals: null, blocks: null }),
    ]);
    const career = careerLine(lines);
    expect(career?.totals).toMatchObject({ games: 100, points: 1500, steals: 60, blocks: 100 });
    expect(career?.perGame).toMatchObject({ points: 15, steals: 1.2, blocks: 2 });
    expect(partlyRecorded(lines)).toEqual(["steals", "blocks"]);
  });

  it("leaves a stat empty when no season recorded it", () => {
    const lines = seasonLines([row("1946-47", { minutes: null, rebounds: null, steals: null, blocks: null })]);
    expect(careerLine(lines)?.perGame).toMatchObject({ points: 10, minutes: null, rebounds: null, steals: null, blocks: null });
    expect(partlyRecorded(lines)).toEqual([]);
  });

  it("names the seasons a table covers", () => {
    expect(coverage(seasonLines([row("2002-03"), row("1996-97")]))).toBe("1996-97 to 2002-03");
    expect(coverage(seasonLines([row("2026-27")]))).toBe("2026-27");
    expect(coverage([])).toBe("");
  });
});

describe("awards", () => {
  it("sorts look-alike names into the right honors", () => {
    const { honors, monthly } = summarizeAwards([
      { season: "2008-09", description: "NBA Most Valuable Player" },
      { season: "2009-10", description: "NBA Most Valuable Player" },
      { season: "2011-12", description: "NBA Finals Most Valuable Player" },
      { season: "2005-06", description: "NBA All-Star Most Valuable Player" },
      { season: "2005-06", description: "NBA All-Star" },
      { season: "2005-06", description: "NBA All-Star" },
      { season: "1997-98", description: "NBA Sporting News Most Valuable Player of the Year" },
      { season: "2023-24", description: "NBA Cup Most Valuable Player" },
      { season: "2023-24", description: "NBA Cup All-Tournament Team", all_nba_team_number: 1 },
      { season: "2008-09", description: "All-NBA", all_nba_team_number: 1 },
      { season: "2009-10", description: "All-NBA", all_nba_team_number: 2 },
      { season: "2012", description: "Olympic Gold Medal" },
      { season: "2012-13", description: "NBA Player of the Week", week: "nan" },
      { season: "2012-13", description: "NBA Player of the Week" },
    ]);
    const byKey = Object.fromEntries(honors.map((honor) => [honor.key, honor]));
    expect(byKey.mvp).toMatchObject({ count: 2, years: "2009, 2010" });
    expect(byKey["all-star"].count).toBe(1);
    expect(byKey["all-star-mvp"].count).toBe(1);
    expect(byKey["cup-mvp"].count).toBe(1);
    expect(byKey["cup-team"].detail).toBeUndefined();
    expect(byKey["all-nba"].detail).toBe("1 first team, 1 second team");
    expect(byKey.gold.years).toBe("2012");
    expect(honors.some((honor) => /sporting/i.test(honor.label))).toBe(false);
    expect(monthly).toMatchObject([{ key: "week", count: 2, years: "" }]);
  });

  it("compacts runs of years", () => {
    expect(compactYears([2005, 2007, 2006, 2010, 2011, 2014])).toBe("2005–2007, 2010, 2011, 2014");
  });

  it("ignores Olympic years when looking for the first NBA season", () => {
    expect(awardSeasons([{ season: "2004", description: "Olympic Bronze Medal" }, { season: "2003-04", description: "All-Rookie Team" }])).toEqual(["2003-04"]);
  });
});

describe("career rating", () => {
  const star = seasonLines(Array.from({ length: 12 }, (_, index) =>
    row(`${2010 + index}-${11 + index}`, { games_played: 75, minutes: 2700, points: 2025, rebounds: 560, assists: 560, steals: 110, blocks: 60 })));

  it("rewards titles and longevity, and caps a career without one", () => {
    const withTitles = careerRating(star, { allStars: 12, titles: 3 })!;
    const without = careerRating(star, { allStars: 12, titles: 0 })!;
    expect(withTitles).toBe(98);
    expect(without).toBeLessThanOrEqual(95);
    expect(careerTitle(withTitles)).toBe("GOAT status");
  });

  it("has a floor and says nothing without data", () => {
    expect(careerRating(seasonLines([row("2023-24", { points: 10, minutes: 50, rebounds: 5, assists: 2, steals: 0, blocks: 0 })]), { allStars: 0, titles: 0 })).toBe(63);
    expect(careerTitle(63)).toBeNull();
    expect(careerRating([], { allStars: 0, titles: 0 })).toBeNull();
    // Unrecorded blocks are not zero blocks.
    expect(careerRating(seasonLines([row("1961-62", { points: 500, steals: null, blocks: null })]), { allStars: 13, titles: 2 })).toBeNull();
  });
});
