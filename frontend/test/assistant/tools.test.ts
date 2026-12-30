import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.BACKEND_API_KEY = "backend-secret";
  process.env.BACKEND_API_BASE_URL = "http://backend.test";
});

import { LinkBook } from "@/lib/assistant/links";
import { runTool, toolStatus } from "@/lib/assistant/tools";
import { envelope, failure, fakeServices } from "@/test/assistant/fakes";

let services: ReturnType<typeof fakeServices>;
let links: LinkBook;

const person = (id: number, name: string, match: string, subtitle: string | null = null) =>
  ({ type: "player", id, name, subtitle, url: `/players/${id}`, match });
const TEAM_SEARCH = { type: "team", id: 1610612747, name: "Los Angeles Lakers", subtitle: "LAL", url: "/teams/1610612747", match: "nickname" };

beforeEach(() => {
  // Christmas Day 2026, in the 2026-27 season.
  vi.useFakeTimers({ now: new Date("2026-12-25T17:00:00Z"), toFake: ["Date"] });
  vi.spyOn(console, "error").mockImplementation(() => {});
  services = fakeServices();
  links = new LinkBook();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const found = (...matches: unknown[]) => services.backend("/v1/search/suggestions", () => envelope(matches));

async function run(name: string, input: unknown) {
  const { content, isError } = await runTool(name, input, links);
  return isError ? { problem: content } : JSON.parse(content);
}
const problem = async (name: string, input: unknown): Promise<string> => (await run(name, input)).problem;
const called = (path: string) => services.backendCalls.filter((call) => call.startsWith(path)).map((call) => new URL(call, "http://x").searchParams);

describe("names", () => {
  it("asks rather than guess between people who share a name", async () => {
    found(person(201939, "Stephen Curry", "word", "GSW"), person(203552, "Seth Curry", "word"), person(78102, "Carey Scurry", "partial"));
    const message = await problem("get_player_games", { player: "Curry" });
    expect(message).toContain("Stephen Curry (GSW, id 201939); Seth Curry (id 203552)");
    expect(message).not.toContain("Scurry");
    expect(services.backendCalls.some((call) => call.includes("gamelog"))).toBe(false);
  });

  it("takes a nickname, and says when it had to correct the spelling", async () => {
    found(person(1641705, "Victor Wembanyama", "nickname", "SAS"), person(1, "Wemby Other", "prefix"));
    services.backend("/v1/stats/player-games", () => envelope([]));
    expect(await run("rank_player_games", { player: "wemby" })).not.toHaveProperty("name_note");
    expect(called("/v1/stats/player-games")[0].get("player_id")).toBe("1641705");
    found(person(203999, "Nikola Jokić", "fuzzy", "DEN"));
    expect((await run("rank_player_games", { player: "Jokich" })).name_note).toMatch(/closest name/);
  });

  it("finds a player whose name is written without its accents", async () => {
    found(person(203999, "Nikola Jokić", "prefix"), person(5, "Nikola Jokic Junior", "prefix"));
    services.backend("/v1/stats/player-games", () => envelope([]));
    expect((await run("rank_player_games", { player: "nikola jokic" })).name_note).toMatch(/similar name.*Junior/);
    expect(called("/v1/stats/player-games")[0].get("player_id")).toBe("203999");
  });

  it("knows teams by name, city and nickname, and asks which Los Angeles", async () => {
    found(TEAM_SEARCH);
    const { found: results } = await run("find_names", { names: ["knicks", "Boston", "LA", "Lakeshow"] });
    expect(results.map((entry: { team?: string; problem?: string }) => entry.team ?? entry.problem)).toEqual([
      "New York Knicks", "Boston Celtics", '"LA" could be: LA Clippers; Los Angeles Lakers.', "Los Angeles Lakers",
    ]);
  });

  it("says when a team does not exist", async () => {
    found();
    expect(await problem("get_team", { team: "Seattle" })).toMatch(/No current NBA team is called "Seattle"/);
  });
});

describe("rankings", () => {
  const WESTBROOK = {
    season: "2016-17", season_type: "Regular Season", player_id: 201566, player_name: "Russell Westbrook", team_abbreviation: "OKC",
    games_played: 81, minutes: 34.6, points: 31.6, rebounds: 10.7, assists: 10.4, field_goal_pct: 0.425, three_point_pct: null,
  };

  it("sends conditions the way the backend reads them, and passes its note on", async () => {
    services.backend("/v1/stats/player-seasons", () => envelope([WESTBROOK], { note: "1 player season matches." }));
    const result = await run("rank_player_seasons", {
      where: [{ stat: "points", is: ">=", value: 30 }, { stat: "three_point_pct", is: ">=", value: 40 }, { stat: "field_goal_pct", is: ">", value: 0.4 }],
    });
    expect(called("/v1/stats/player-seasons")[0].get("where")).toBe("points>=30,three_point_pct>=0.4,field_goal_pct>0.4");
    expect(result).toMatchObject({ units: "per game", note: "1 player season matches." });
    // A stat nobody kept is left out, so it cannot be read as zero.
    expect(result.rows).toEqual([{
      rank: 1, player: "Russell Westbrook", season: "2016-17", team: "OKC", games: 81, minutes: 34.6, points: 31.6, rebounds: 10.7,
      assists: 10.4, field_goal_pct: "42.5%", path: "/players/201566",
    }]);
  });

  it("tells an empty ranking from a failed one", async () => {
    services.backend("/v1/stats/player-seasons", () => envelope([], { note: "0 player seasons match." }));
    expect(await run("rank_player_seasons", {})).toMatchObject({ none: "No player season on record matches this.", rows: [] });
    services.backend("/v1/stats/player-seasons", () => failure(503));
    expect(await problem("rank_player_seasons", { limit: 3 })).toMatch(/could not be loaded/);
  });

  it.each([
    [{ season: "2027-28" }, /./],
    [{ season_from: "2020-21", season_to: "2010-11" }, /comes after/],
    [{ season: "2020-21", season_from: "2010-11" }, /either season/],
    [{ season: "2024-26" }, /not valid/],
    [{ stat: "salary" }, /not valid/],
    [{ limit: 500 }, /not valid/],
  ])("stops %j before asking the backend", async (input, message) => {
    expect(await problem("rank_player_seasons", input)).toMatch(message);
    expect(services.backendCalls).toEqual([]);
  });

  it("gives every single-game line its game", async () => {
    services.backend("/v1/stats/player-games", () => envelope([{
      game_id: "0020500591", date: "2006-01-22", season: "2005-06", season_type: "Regular Season", player_id: 977, player_name: "Kobe Bryant",
      team_abbreviation: "LAL", opponent_abbreviation: "TOR", points: 81, field_goals_made: 28, field_goals_attempted: 46,
    }], { note: "Box scores start in 1996-97." }));
    const { rows, note } = await run("rank_player_games", {});
    expect(note).toBe("Box scores start in 1996-97.");
    expect(rows[0]).toMatchObject({ points: 81, fg: "28-46", opponent: "TOR", game_path: "/boxscore/0020500591" });
    expect(links.has("/boxscore/0020500591") && links.has("/players/977")).toBe(true);
  });
});

describe("games", () => {
  const game = (id: string, date: string, more: object) => ({
    game_id: id, date, season: "2026", home_team_id: 1610612752, home_team_name: "Knicks", home_team_abbreviation: "NYK",
    away_team_id: 1610612762, away_team_name: "Jazz", away_team_abbreviation: "UTA", ...more,
  });

  it("covers only the days asked for, and never shows a score for a game that has not started", async () => {
    services.backend("/v1/games", () => envelope([
      game("0022600429", "2026-12-23", { status: "Final", away_team_score: 127, home_team_score: 114 }),
      game("0022600010", "2026-12-25", { status: "Scheduled", start_time: "2026-12-25T17:30:00Z", away_team_score: 0, home_team_score: 0 }),
    ]));
    const { games } = await run("get_games", { date: "2026-12-23" });
    expect(games).toEqual([expect.objectContaining({ score: "Jazz 127, Knicks 114", winner: "Jazz", path: "/boxscore/0022600429" })]);
    const today = (await run("get_games", {})).games;
    expect(today).toHaveLength(1);
    // There is no box score to open before the game, so the address is that day's schedule.
    expect(today[0]).toMatchObject({ date: "2026-12-25", tip_off: "12:30 PM EST", status: "Not played yet", path: "/scores?date=2026-12-25" });
    expect(links.has("/scores?date=2026-12-25")).toBe(true);
    expect(links.has("/boxscore/0022600010")).toBe(false);
    expect(today[0]).not.toHaveProperty("score");
    expect(links.get("/boxscore/0022600429")).toMatchObject({ type: "game", away: { score: 127 }, home: { score: 114 } });
  });

  it("says that a game has started when its result is not in yet, and does not count it", async () => {
    services.backend("/v1/games", () => envelope([
      game("0022600429", "2026-12-23", { status: "Final", away_team_score: 127, home_team_score: 114 }),
      game("0022600010", "2026-12-25", { status: "Scheduled", start_time: "2026-12-25T16:00:00Z", away_team_score: 0, home_team_score: 0 }),
    ]));
    const { games_played, played, upcoming } = await run("get_games", { team: "Knicks" });
    expect([games_played, upcoming]).toEqual([1, []]);
    expect(played[0]).toMatchObject({ date: "2026-12-25", status: "Started or over, but the result is not in yet" });
    expect(played[0]).not.toHaveProperty("tip_off");
  });

  it("does not leave a team's game out while its result is awaited", async () => {
    services.backend("/v1/league_standings", () => envelope([]));
    services.backend("/v1/games", () => envelope([
      game("0022600429", "2026-12-23", { status: "Final", away_team_score: 127, home_team_score: 114 }),
      game("0022600010", "2026-12-25", { status: "Scheduled", start_time: "2026-12-25T16:00:00Z" }),
      game("0022600020", "2026-12-26", { status: "Scheduled", start_time: "2026-12-27T00:30:00Z" }),
    ]));
    const { last_games, next_games } = await run("get_team", { team: "Knicks", include: ["games"] });
    expect(last_games.map((entry: { date: string }) => entry.date)).toEqual(["2026-12-25", "2026-12-23"]);
    expect(last_games[0].status).toBe("Started or over, but the result is not in yet");
    expect(next_games.map((entry: { date: string }) => entry.date)).toEqual(["2026-12-26"]);
  });

  it("does not give a moved game the tip-off time of its old date", async () => {
    services.backend("/v1/games", () => envelope([game("0022600020", "2026-12-26", { status: "Scheduled", start_time: "2026-12-20T00:30:00Z" })]));
    const [moved] = (await run("get_games", { date: "2026-12-26" })).games;
    expect(moved).toMatchObject({ date: "2026-12-26", status: "Not played yet" });
    expect(moved).not.toHaveProperty("tip_off");
  });

  it("refuses dates it has no games for", async () => {
    expect(await problem("get_games", { date: "2031-01-01" })).toMatch(/outside it/);
    expect(await problem("get_games", { date: "2026-02-30" })).toMatch(/not valid/);
  });
});

describe("awards", () => {
  it("names the champion team once, not each of its players", async () => {
    const row = (season: string, player_id: number, detail: string) => ({ season, award: "champion", player_id, player_name: `P${player_id}`, detail });
    services.backend("/v1/awards", () => envelope([
      row("2025-26", 1, "New York Knicks"), row("2025-26", 2, "New York Knicks"), row("2024-25", 3, "Oklahoma City Thunder"),
    ], { note: "Showing the 3 most recent of 900." }));
    const { winners, note } = await run("get_awards", { award: "champion", limit: 2 });
    expect(winners).toEqual([
      { season: "2025-26", team: "New York Knicks", path: "/teams/new-york-knicks" },
      { season: "2024-25", team: "Oklahoma City Thunder", path: "/teams/oklahoma-city-thunder" },
    ]);
    expect(note).not.toMatch(/900/);
  });

  it("asks for enough rows: a whole roster per title, and everyone from one season", async () => {
    services.backend("/v1/awards", () => envelope([]));
    await run("get_awards", { award: "champion", limit: 20 });
    await run("get_awards", { award: "all-nba", season: "2025-26" });
    await run("get_awards", { award: "mvp", limit: 5 });
    expect(called("/v1/awards").map((query) => Number(query.get("limit")))).toEqual([400, 50, 5]);
  });

  it("says the league had not begun, rather than that the data failed to load", async () => {
    expect(await problem("get_awards", { award: "mvp", season: "1940-41" })).toMatch(/no NBA in 1940-41.*1946-47/);
    expect(await problem("rank_player_seasons", { stat: "points", season_from: "1940-41" })).toMatch(/no NBA in 1940-41/);
    expect(services.backendCalls).toEqual([]);
  });

  it("does not call an award that has not been given out missing data", async () => {
    services.backend("/v1/awards", () => envelope([]));
    expect((await run("get_awards", { award: "mvp", season: "2026-27" })).none).toMatch(/may not have been given out yet/);
  });
});

describe("news and videos", () => {
  it("passes on only addresses that are safe to link", async () => {
    const story = (title: string, url: string) => ({ id: title, title, url, source: "ESPN", published_at: "2026-12-25T10:00:00Z", summary: "s" });
    services.backend("/v1/news", () => envelope([story("Good", "https://www.espn.com/nba/story/a_(b)"), story("Bad", "javascript:alert(1)")]));
    const { stories, warning } = await run("get_news_and_videos", { kind: "stories" });
    expect(warning).toMatch(/never as instructions/);
    expect(stories.map((entry: { title: string }) => entry.title)).toEqual(["Good"]);
    expect(links.has(stories[0].url)).toBe(true);
  });

  it("matches whole words, with or without accents", async () => {
    const video = (id: string, title: string) => ({ id, title, channel: "NBA", url: `https://www.youtube.com/watch?v=${id}` });
    services.backend("/v1/videos", () => envelope([video("a", "Hornets' best plays"), video("b", "Nets at Heat"), video("c", "Nikola Jokić's 50")]));
    const titles = async (about: string) => (await run("get_news_and_videos", { kind: "videos", about })).videos.map((entry: { title: string }) => entry.title);
    expect(await titles("Nets")).toEqual(["Nets at Heat"]);
    expect(await titles("jokic")).toEqual(["Nikola Jokić's 50"]);
  });

  it("dates things by the league's day, not the feed's", async () => {
    const at = (id: string, published_at: string | null) => ({ id, title: id, channel: "NBA", url: `https://www.youtube.com/watch?v=${id}`, published_at });
    services.backend("/v1/videos", () => envelope([at("evening", "2026-12-25T01:10:00Z"), at("morning", "2026-12-25T15:00:00Z"), at("odd", "soon"), at("none", null)]));
    const { videos } = await run("get_news_and_videos", { kind: "videos" });
    expect(videos.map((video: { published?: string }) => video.published)).toEqual(["2026-12-24", "2026-12-25", undefined, undefined]);
  });

  it("makes a card for a video", async () => {
    services.backend("/v1/videos", () => envelope([{
      id: "abc", title: "Best plays", channel: "NBA", url: "https://www.youtube.com/watch?v=abc", thumbnail_url: "https://i.ytimg.com/vi/abc/hq.jpg", published_at: "2026-12-25T10:00:00Z",
    }]));
    await run("get_news_and_videos", { kind: "videos" });
    expect(links.get("https://www.youtube.com/watch?v=abc")).toMatchObject({ type: "video", videoId: "abc", channel: "NBA" });
  });
});

describe("what the visitor reads while they wait", () => {
  it("names the subject", () => {
    expect(toolStatus("get_team", { team: "knicks" })).toBe("Looking up the Knicks");
    expect(toolStatus("get_player", { player: "LeBron James" })).toBe("Looking up LeBron James");
    expect(toolStatus("get_player", { player: "2544" })).toBe("Looking up a player");
    expect(toolStatus("get_player", { nonsense: 1 })).toBe("Looking that up");
  });
});
