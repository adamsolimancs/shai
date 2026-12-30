import { describe, expect, it } from "vitest";

import { groupByDate } from "@/lib/games";
import { qualifierNote } from "@/lib/leaders";
import { isNbaStory, nbaStories, storyTitle } from "@/lib/news";
import type { Loaded } from "@/lib/statsCache";
import { buildTeamBriefs } from "@/lib/teamBriefs";
import { playoffResult } from "@/lib/teamSeason";
import type { Game, NewsArticle, Standing } from "@/lib/types";

const KNICKS = 1610612752;

describe("the followed team", () => {
  const game = (id: string, date: string, home: number | null, away: number | null): Game => ({
    game_id: id, date, status: home === null ? "Scheduled" : "Final", start_time: `${date}T23:30:00Z`,
    home_team_id: KNICKS, home_team_name: "Knicks", home_team_score: home,
    away_team_id: 1610612762, away_team_name: "Jazz", away_team_score: away,
  });
  const brief = (standings: Standing[], games: Game[], now = new Date("2026-12-24T17:00:00Z")) =>
    buildTeamBriefs(standings, groupByDate(games, now), "2026-12-24").find((entry) => entry.id === KNICKS);

  it("sums up record, streak, last result and next game", () => {
    const row = { team_id: KNICKS, team_name: "Knicks", wins: 15, losses: 15, conference_rank: 7, streak: "L3" };
    expect(brief([row], [game("1", "2026-12-23", 114, 127), game("2", "2026-12-25", null, null)])).toMatchObject({
      record: "15-15", place: "7th in the East", streak: "Lost 3",
      last: { gameId: "1", text: "Lost to Jazz 127-114", won: false },
      next: { date: "2026-12-25", text: "vs Jazz" },
    });
  });

  it("does not call a game that has started the next one", () => {
    const games = [game("1", "2026-12-24", null, null), game("2", "2026-12-26", null, null)];
    expect(brief([], games)?.next?.date).toBe("2026-12-24");
    expect(brief([], games, new Date("2026-12-24T23:31:00Z"))?.next?.date).toBe("2026-12-26");
  });

  it("says so while a result is awaited, and stops once a newer one is in", () => {
    const evening = new Date("2026-12-24T23:31:00Z");
    const games = [game("1", "2026-12-23", 114, 127), game("2", "2026-12-24", null, null), game("3", "2026-12-26", null, null)];
    expect(brief([], games, new Date("2026-12-24T17:00:00Z"))).not.toHaveProperty("awaiting");
    expect(brief([], games, evening)).toMatchObject({ last: { gameId: "1" }, awaiting: { date: "2026-12-24", text: "vs Jazz" }, next: { date: "2026-12-26" } });
    expect(brief([], [game("0", "2026-12-21", null, null), games[0]], evening)).not.toHaveProperty("awaiting");
  });

  it("still names the team when nothing else is known", () => {
    expect(brief([], [])).toEqual({ id: KNICKS });
  });
});

it.each([
  [{ finals_result: "LEAGUE CHAMPION", playoff_wins: 16, playoff_losses: 5 }, "Champions"],
  [{ finals_result: "FINALS APPEARANCE", playoff_wins: 14, playoff_losses: 9 }, "Lost in Finals"],
  [{ finals_result: null, playoff_wins: 2, playoff_losses: 4 }, "2-4"],
  [{ finals_result: null, playoff_wins: 0, playoff_losses: 0 }, ""],
])("describes a postseason: %o", (row, text) => expect(playoffResult(row)).toBe(text));

describe("news", () => {
  const story = (url: string, title = "Story", published_at = "2026-12-24T12:00:00Z"): NewsArticle => ({ id: url, source: "ESPN", title, url, published_at });

  it("keeps NBA stories and drops other sports, promotions and unsafe links", () => {
    expect(isNbaStory(story("https://www.espn.com/nba/story/_/id/1"))).toBe(true);
    expect(isNbaStory(story("https://www.espn.com/nfl/story/_/id/1"))).toBe(false);
    expect(isNbaStory(story("https://www.cbssports.com/nba/news/x", "Bet365 bonus code for tonight"))).toBe(false);
    expect(isNbaStory(story("javascript:alert(1)"))).toBe(false);
  });

  it("lists each story once, newest first", () => {
    const [old, recent] = [story("https://example.com/a", "A", "2026-12-22T00:00:00Z"), story("https://example.com/b", "B")];
    expect(nbaStories([old, recent, old])).toEqual([recent, old]);
    expect(storyTitle("🏀 Tip-off")).toBe("Tip-off");
  });
});

describe("the note under a leaderboard", () => {
  const board = (note: string | null): Loaded<unknown> => ({ state: "ok", data: [], meta: { source: "db", as_of: null, stale: false, note } });

  it("shows the rule for one list, and a general line when lists differ", () => {
    expect(qualifierNote([board("Minimum: 300 makes over 82 games.")])).toBe("Minimum: 300 makes over 82 games.");
    expect(qualifierNote([board("Same rule"), board("Same rule")])).toBe("Same rule.");
    expect(qualifierNote([board("Rule A."), board("Rule B.")])).toMatch(/^Players need a minimum number of games/);
    expect(qualifierNote([board(null), { state: "down" }])).toBe("");
  });
});
