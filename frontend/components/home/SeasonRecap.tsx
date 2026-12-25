import { GameGrid } from "@/components/games/GameTile";
import LeaderBoards from "@/components/players/LeaderBoards";
import Link from "@/components/ui/Link";
import Section, { Note } from "@/components/ui/Section";
import TeamLogo from "@/components/ui/TeamLogo";
import WakingUp from "@/components/ui/WakingUp";
import { isFinalsGame, summarizeSeries } from "@/lib/finals";
import { decimal } from "@/lib/format";
import { toGameView } from "@/lib/games";
import { currentSeason, getFinalsGames, getLeaders, LEADER_STATS } from "@/lib/queries";
import { dataOr, longestWait } from "@/lib/statsCache";
import { teamHref } from "@/lib/teams";

// The summer home page: who won it all, and who led the season that just ended.
export default async function SeasonRecap() {
  const season = currentSeason();
  const [finals, playoffScoring, ...seasonLeaders] = await Promise.all([
    getFinalsGames(),
    getLeaders("PTS", season, "Playoffs", 10),
    ...LEADER_STATS.map((stat) => getLeaders(stat, season, "Regular Season", 10)),
  ]);
  const boards = LEADER_STATS.map((stat, index) => ({ stat, rows: dataOr(seasonLeaders[index], []) })).filter((board) => board.rows.length);
  const series = summarizeSeries(dataOr(finals, []).filter((game) => isFinalsGame(game.game_id)).map((game) => toGameView(game)));
  const heading = <h1 className="text-3xl font-extrabold">{season} season recap</h1>;

  const results = [finals, playoffScoring, ...seasonLeaders];
  if (!series && !boards.length && results.some((result) => result.state === "down")) {
    return (
      <div className="space-y-4">
        {heading}
        <WakingUp what="the season recap" retryAfter={longestWait(results)} />
      </div>
    );
  }

  const topScorers = dataOr(playoffScoring, []).slice(0, 6);
  return (
    <div className="space-y-12">
      <div className="space-y-6">
        {heading}
        <Section title="NBA Finals">
          {series ? (
            <div className="space-y-4">
              <p className="flex flex-wrap items-center gap-3 text-xl font-bold">
                <TeamLogo team={series.leader.franchise} abbreviation={series.leader.abbreviation} size={44} />
                <span>
                  {series.leader.franchise ? (
                    <Link href={teamHref(series.leader.franchise)} className="name-link">{series.leader.name}</Link>
                  ) : (
                    series.leader.name
                  )}{" "}
                  {series.decided ? "beat" : series.leader.wins === series.other.wins ? "are tied with" : "lead"} the {series.other.name} {series.leader.wins}-{series.other.wins}
                </span>
              </p>
              {/* The heading already says NBA Finals. */}
              <GameGrid games={series.games.map((game) => ({ ...game, note: game.note.replace("NBA Finals, g", "G") }))} />
            </div>
          ) : (
            <Note>The Finals results aren’t available yet.</Note>
          )}
        </Section>
      </div>
      {boards.length ? (
        <Section title="Season leaders" aside="Regular season, per game" link={{ href: "/players", label: "All leaders" }}>
          <LeaderBoards boards={boards} size={5} />
        </Section>
      ) : null}
      {topScorers.length ? (
        <Section title="Playoff scoring" aside="Points per game" link={{ href: "/players?type=playoffs", label: "Playoff leaders" }}>
          <ol className="grid gap-x-8 sm:grid-cols-2 lg:grid-cols-3">
            {topScorers.map((player) => (
              <li key={player.player_id} className="flex items-baseline gap-3 border-t border-line py-2.5">
                <Link href={`/players/${player.player_id}`} className="name-link min-w-0 flex-1 truncate">{player.player_name}</Link>
                <span className="text-sm text-muted">{player.team_abbreviation}</span>
                <span className="num font-bold">{decimal(player.stat_value)}</span>
              </li>
            ))}
          </ol>
        </Section>
      ) : null}
    </div>
  );
}
