import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AdvancedBox, TeamComparison, TraditionalBox } from "@/components/games/BoxTables";
import { TipOffList } from "@/components/games/GameTile";
import Honors from "@/components/players/Honors";
import LeaderTable from "@/components/players/LeaderTable";
import StandingsTable from "@/components/teams/StandingsTable";
import { TeamGameList } from "@/components/teams/TeamGames";
import TeamStatsTable from "@/components/teams/TeamStatsTable";
import type { BoxSide } from "@/lib/boxscore";
import { toGameView } from "@/lib/games";
import type { AdvancedPlayer, BoxLine, BoxPlayer, Game, Leader, Standing, TeamStats } from "@/lib/types";

const cells = (row: HTMLElement) => within(row).getAllByRole("cell").map((cell) => cell.textContent);
const heads = () => screen.getAllByRole("columnheader").map((head) => head.textContent);

const LAKERS = 1610612747;
const NOW = new Date("2026-12-24T17:00:00Z");
const game = (extra: Partial<Game> = {}) => toGameView({
  game_id: "0022600422", date: "2026-12-23", status: "Final", start_time: "2026-12-24T00:30:00Z",
  away_team_id: 1610612738, away_team_name: "Celtics", away_team_abbreviation: "BOS", away_team_score: 102,
  home_team_id: LAKERS, home_team_name: "Lakers", home_team_abbreviation: "LAL", home_team_score: 110, ...extra,
} as Game, NOW);

describe("a box score", () => {
  const player = (id: number, name: string, extra: Partial<BoxPlayer> = {}) =>
    ({ player_id: id, player_name: name, team_id: LAKERS, minutes: "30:00", points: 20, plus_minus: 5, ...extra }) as BoxPlayer;
  const side = (extra: Partial<BoxSide> = {}): BoxSide => ({
    team: {} as BoxSide["team"], starters: [player(1, "Ann One", { start_position: "F" })], bench: [player(2, "Bea Two")], unused: [], totals: null, benchPoints: null, ...extra,
  });

  it("leaves a team's total blank for minutes and plus-minus, which do not add up", () => {
    render(<TraditionalBox team={game().home} side={side({ totals: { minutes: "240:00", points: 110, plus_minus: null } as BoxLine })} />);
    expect(heads()).toEqual(["Player", "MIN", "PTS", "+/−"]);
    expect(cells(screen.getByRole("row", { name: /^Total/ }))).toEqual(["", "110", ""]);
  });

  it("names who did not play", () => {
    render(<TraditionalBox team={game().home} side={side({ unused: [player(3, "Cy Three"), player(4, "Di Four")] })} />);
    expect(screen.getByText("Did not play: Cy Three, Di Four.")).toBeInTheDocument();
  });

  it("marks a player without advanced numbers instead of dropping him", () => {
    const advanced = new Map([[1, { player_id: 1, minutes: "30:00", net_rating: -4.25 } as AdvancedPlayer]]);
    render(<AdvancedBox team={game().home} side={side()} advanced={advanced} />);
    expect(heads()).toEqual(["Player", "MIN", "Net"]);
    expect(cells(screen.getByRole("row", { name: /Ann One/ }))).toEqual(["30:00", "−4.3"]);
    expect(cells(screen.getByRole("row", { name: /Bea Two/ }))).toEqual(["–", "–"]);
  });

  it("gives no percentage for shots nobody took", () => {
    const line = (made: number | null, attempted: number | null) => ({ three_point_made: made, three_point_attempted: attempted }) as BoxLine;
    render(<TeamComparison game={game()} away={line(0, 0)} home={line(1, 3)} bench={{ away: null, home: 12 }} />);
    expect(cells(screen.getByRole("row", { name: /^Three-pointers/ }))).toEqual(["0-0", "1-3 (33.3%)"]);
    // Bench points for one side only would compare it with nothing.
    expect(screen.queryByText("Bench points")).not.toBeInTheDocument();
  });
});

describe("games in a list", () => {
  it("shows a time, a score or a reason, and links only what was played", () => {
    render(<TipOffList games={[game(), game({ game_id: "0022600430", status: "Postponed", home_team_score: 0, away_team_score: 0 })]} />);
    expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual(["/boxscore/0022600422"]);
    expect(screen.getByRole("link")).toHaveTextContent("102-110 Final");
    expect(screen.getByText("Postponed")).toBeInTheDocument();
  });

  it("reads from one team's side, home or away", () => {
    render(<TeamGameList teamId={LAKERS} games={[
      game({ status: "Final/OT" }),
      game({ game_id: "0022600400", date: "2026-12-20", home_team_id: 1610612743, home_team_name: "Nuggets", away_team_id: LAKERS, away_team_name: "Lakers", away_team_score: 99, home_team_score: 100 }),
      game({ game_id: "0022600450", date: "2026-12-26", status: "Scheduled", start_time: null, home_team_score: null, away_team_score: null }),
      game({ game_id: "0022600451", date: "2026-12-22", status: "Postponed" }),
    ]} />);
    const lines = screen.getAllByRole("listitem").map((item) => item.textContent);
    expect(lines).toEqual(["Dec 23vsCelticsW110-102 OT", "Dec 20atNuggetsL99-100", "Dec 26vsCelticsTime to be set", "Dec 22vsCelticsPostponed"]);
    expect(screen.getByRole("link", { name: "Lost 99-100, box score" })).toBeInTheDocument();
  });
});

describe("team stats", () => {
  const row = (id: number, name: string, extra: Partial<TeamStats>) => ({ team_id: id, team_name: name, team_abbreviation: name.slice(0, 3).toUpperCase(), ...extra }) as TeamStats;
  const rows = [
    row(1610612738, "Boston Celtics", { points: 118, points_allowed: 105, plus_minus: 13 }),
    row(1610612743, "Denver Nuggets", { points: 121, points_allowed: 119, plus_minus: 2 }),
    row(1610612760, "Seattle SuperSonics", { points: 99, points_allowed: null, plus_minus: -8 }),
  ];
  const order = () => screen.getAllByRole("rowheader").map((head) => within(head).getByRole("link").textContent?.match(/Celtics|Nuggets|SuperSonics/)?.[0]);
  const direction = () => screen.getByRole("button", { name: "Sort by points allowed per game" }).closest("th")?.getAttribute("aria-sort");
  const sortBy = (title: string) => fireEvent.click(screen.getByRole("button", { name: `Sort by ${title}` }));

  it("sorts best first, the other way on a second press, and keeps unknown values last", () => {
    render(<TeamStatsTable rows={rows} season="2005-06" />);
    expect(order()).toEqual(["Celtics", "Nuggets", "SuperSonics"]);
    sortBy("points per game");
    expect(order()).toEqual(["Nuggets", "Celtics", "SuperSonics"]);
    // Allowing the fewest points is best.
    sortBy("points allowed per game");
    expect(order()).toEqual(["Celtics", "Nuggets", "SuperSonics"]);
    expect(direction()).toBe("ascending");
    sortBy("points allowed per game");
    expect(order()).toEqual(["Nuggets", "Celtics", "SuperSonics"]);
    expect(direction()).toBe("descending");
  });

  it("does not put today's logo on an old name, and keeps the season in its link", () => {
    render(<TeamStatsTable rows={rows} season="2005-06" />);
    const old = screen.getByRole("rowheader", { name: /SuperSonics/ });
    expect(old.querySelector("img")).toBeNull();
    expect(within(old).getByRole("link")).toHaveAttribute("href", "/teams/oklahoma-city-thunder?season=2005-06");
  });

  it("starts from points when an old season has no point difference", () => {
    render(<TeamStatsTable rows={rows.map((entry) => ({ ...entry, plus_minus: null }))} />);
    expect(order()).toEqual(["Nuggets", "Celtics", "SuperSonics"]);
    expect(heads().some((head) => head?.includes("+/−"))).toBe(false);
  });
});

it("draws the playoff and play-in lines only for seasons that had them", () => {
  const rows = [5, 6, 7, 10].map((rank) => ({ team_id: rank, team_name: `Team ${rank}`, conference_rank: rank, wins: 1, losses: 1, win_pct: 0.5, games_back: 0 }) as Standing);
  const lines = (container: HTMLElement) => [...container.querySelectorAll("tbody tr")].filter((row) => row.className).map((row) => row.querySelector("th")?.textContent);
  expect(lines(render(<StandingsTable title="East" rows={rows} showCutoffs />).container)).toEqual(["6Team 6", "10Team 10"]);
  expect(lines(render(<StandingsTable title="East" rows={rows} showCutoffs={false} />).container)).toEqual([]);
});

it("leaders: an unknown club is plain text and a stat nobody has gets no column", () => {
  const rows = [
    { player_id: 1, player_name: "Ann One", rank: 1, team_id: 5, team_abbreviation: "INO", stat_value: 20.25, points: 20.25, rebounds: null, games_played: 60 },
    { player_id: 2, player_name: "Bea Two", rank: 2, team_id: LAKERS, team_abbreviation: "LAL", stat_value: 20, points: 20, rebounds: 5, games_played: 61 },
  ] as Leader[];
  render(<LeaderTable stat="PTS" rows={rows} season="1999-00" />);
  expect(heads()).toEqual(["Player", "Points", "Team", "GP", "REB"]);
  expect(cells(screen.getByRole("row", { name: /Ann One/ }))).toEqual(["20.3", "INO", "60", "–"]);
  expect(screen.queryByRole("link", { name: "INO" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "LAL" })).toHaveAttribute("href", "/teams/los-angeles-lakers?season=1999-00");
});

it("honors: counts what was won, but not the Hall of Fame", () => {
  render(<Honors
    honors={[{ key: "hall", label: "Hall of Fame", count: 1, years: "1979" }, { key: "all-star", label: "All-Star", count: 13, years: "1960 to 1973" }]}
    monthly={[{ key: "month", label: "Player of the Month", count: 1, years: "" }, { key: "week", label: "Player of the Week", count: 3, years: "" }]}
  />);
  expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Hall of Fame1979", "13All-Star1960 to 1973"]);
  expect(screen.getByText("Also Player of the Month 1 time, Player of the Week 3 times.")).toBeInTheDocument();
});
