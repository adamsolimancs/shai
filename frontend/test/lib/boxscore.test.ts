import { describe, expect, it } from "vitest";

import { boxSide, periods, shortName } from "@/lib/boxscore";
import { isFinalsGame, summarizeSeries } from "@/lib/finals";
import { toGameView } from "@/lib/games";
import type { BoxPlayer, BoxScore } from "@/lib/types";

const player = (id: number, minutes: string | null, start_position: string | null = null): BoxPlayer => ({
  player_id: id, player_name: `Player ${id}`, team_id: 1, minutes, start_position,
});
const box = (overrides: Partial<BoxScore> = {}): BoxScore => ({
  game_id: "0022600001",
  status: "Final",
  game_date: "2026-12-23",
  home_team: { team_id: 1, team_name: "Lakers", score: 110 },
  away_team: { team_id: 2, team_name: "Celtics", score: 102 },
  ...overrides,
} as BoxScore);

describe("boxSide", () => {
  it("puts starters first, the bench by minutes, and players who sat out aside", () => {
    const score = box({
      traditional_players: [player(1, "12:00"), player(2, "30:10", "G"), player(3, "PT25M01S"), player(4, null), player(5, "00:00", "F"), { ...player(6, "20:00"), team_id: 2 }],
      starter_bench: [{ team_id: 1, label: "Starters", points: 80 }, { team_id: 1, label: "Bench", points: 30 }],
    });
    const side = boxSide(score, score.home_team);
    expect(side.starters.map((entry) => entry.player_id)).toEqual([2]);
    expect(side.bench.map((entry) => entry.player_id)).toEqual([3, 1]);
    expect(side.unused.map((entry) => entry.player_id)).toEqual([4, 5]);
    expect(side.benchPoints).toBe(30);
  });

  it("has no bench points when the starters were not recorded", () => {
    const score = box({ starter_bench: [] });
    expect(boxSide(score, score.home_team).benchPoints).toBeNull();
  });
});

describe("periods", () => {
  const rows = [{ label: "Q1", home: 60, away: 52 }, { label: "Q2", home: 50, away: 50 }];

  it("shows periods only when they add up to the final score", () => {
    expect(periods(box({ line_score: rows }))).toEqual(rows);
    expect(periods(box({ line_score: rows.map((row) => ({ ...row, home: 0, away: 0 })) }))).toEqual([]);
    expect(periods(box({ line_score: [rows[0], { label: "Q2", home: null, away: 50 }] as BoxScore["line_score"] }))).toEqual([]);
    expect(periods(box({ line_score: [] }))).toEqual([]);
  });
});

it.each([
  ["Shai Gilgeous-Alexander", "S. Gilgeous-Alexander"],
  ["Tim Hardaway Jr.", "T. Hardaway Jr."],
  ["P.J. Washington", "P.J. Washington"],
  ["LJ Cryer", "LJ Cryer"],
  ["Nene", "Nene"],
])("shortens %s to %s", (name, short) => expect(shortName(name)).toBe(short));

describe("the Finals", () => {
  const game = (id: string, date: string, home: number, away: number) =>
    toGameView({ game_id: id, date, status: "Final", home_team_id: 1610612752, home_team_name: "Knicks", home_team_score: home, away_team_id: 1610612759, away_team_name: "Spurs", away_team_score: away });

  it("picks out Finals games by id", () => {
    expect(isFinalsGame("0042500401")).toBe(true);
    expect(isFinalsGame("0042500301")).toBe(false);
    expect(isFinalsGame("0022500401")).toBe(false);
  });

  it("counts the series and says when it is over", () => {
    const wins = [1, 2, 3].map((number) => game(`004250040${number}`, `2026-06-0${number}`, 100, 90));
    expect(summarizeSeries(wins)).toMatchObject({ leader: { name: "Knicks", wins: 3 }, other: { wins: 0 }, decided: false });
    expect(summarizeSeries([...wins, game("0042500404", "2026-06-04", 101, 99)])).toMatchObject({ decided: true });
    expect(summarizeSeries([])).toBeNull();
  });
});
