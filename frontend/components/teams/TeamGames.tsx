import GameTime from "@/components/ui/GameTime";
import Link from "@/components/ui/Link";
import TeamLogo from "@/components/ui/TeamLogo";
import { formatDate } from "@/lib/dates";
import type { GameView } from "@/lib/games";
import { fromTeamSide } from "@/lib/teamSeason";
import { cn } from "@/lib/utils";

function Outcome({ game, teamId }: { game: GameView; teamId: number }) {
  if (game.phase === "scheduled") return <GameTime start={game.startTime} date={game.date} />;
  if (!game.hasScore) return <>{game.statusText}</>;
  const { own, opponent } = fromTeamSide(game, teamId);
  const overtime = game.statusText.match(/\/(\d*OT)/)?.[1];
  return (
    <Link
      href={`/boxscore/${game.id}`}
      className="name-link"
      aria-label={`${own.won ? "Won" : "Lost"} ${own.score}-${opponent.score}, box score`}
    >
      <span className={cn("mr-2 inline-block w-3", own.won ? "text-good" : "text-bad")}>{game.phase === "final" ? (own.won ? "W" : "L") : ""}</span>
      {own.score}-{opponent.score}
      {overtime ? ` ${overtime}` : ""}
    </Link>
  );
}

// One line per game, seen from one team's side.
export function TeamGameList({ games, teamId }: { games: GameView[]; teamId: number }) {
  return (
    <ul className="panel divide-y divide-line px-4">
      {games.map((game) => {
        const { isHome, opponent } = fromTeamSide(game, teamId);
        return (
          <li key={game.id} className="flex items-center gap-2.5 py-2.5 text-sm">
            <span className="num w-12 shrink-0 text-muted">{formatDate(game.date, "short")}</span>
            <span className="w-4 shrink-0 text-muted">{isHome ? "vs" : "at"}</span>
            <TeamLogo team={opponent.franchise} abbreviation={opponent.abbreviation} size={22} />
            <span className="min-w-0 flex-1 truncate font-semibold">{opponent.name}</span>
            <span className="num shrink-0"><Outcome game={game} teamId={teamId} /></span>
          </li>
        );
      })}
    </ul>
  );
}

export function TeamScheduleTable({ games, teamId }: { games: GameView[]; teamId: number }) {
  return (
    <div className="table-frame" tabIndex={0} role="region" aria-label="Season schedule">
      <table className="stat-table">
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col" className="left">Opponent</th>
            <th scope="col">Result</th>
          </tr>
        </thead>
        <tbody>
          {games.map((game) => {
            const { isHome, opponent } = fromTeamSide(game, teamId);
            return (
              <tr key={game.id}>
                <td>{formatDate(game.date, "weekdayShort")}</td>
                <td className="left">
                  <span className="flex items-center gap-2.5">
                    <span className="w-4 text-muted">{isHome ? "vs" : "at"}</span>
                    <TeamLogo team={opponent.franchise} abbreviation={opponent.abbreviation} size={20} />
                    <span className="font-semibold">{opponent.name}</span>
                    {game.note ? <span className="text-muted max-sm:hidden">{game.note}</span> : null}
                  </span>
                </td>
                <td><Outcome game={game} teamId={teamId} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
