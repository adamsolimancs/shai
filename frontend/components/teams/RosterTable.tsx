import Headshot from "@/components/ui/Headshot";
import Link from "@/components/ui/Link";
import { decimal, percent, whole } from "@/lib/format";
import type { PlayerStats } from "@/lib/types";

type Key = keyof Omit<PlayerStats, "player_id" | "player_name" | "team_id" | "team_abbreviation" | "games_started">;

const COLUMNS: { key: Key; head: string; title: string; format: (value: number | null | undefined) => string }[] = [
  { key: "games_played", head: "GP", title: "Games played", format: whole },
  { key: "minutes", head: "MIN", title: "Minutes per game", format: decimal },
  { key: "points", head: "PTS", title: "Points per game", format: decimal },
  { key: "rebounds", head: "REB", title: "Rebounds per game", format: decimal },
  { key: "assists", head: "AST", title: "Assists per game", format: decimal },
  { key: "steals", head: "STL", title: "Steals per game", format: decimal },
  { key: "blocks", head: "BLK", title: "Blocks per game", format: decimal },
  { key: "field_goal_pct", head: "FG%", title: "Field goal percentage", format: percent },
  { key: "three_point_pct", head: "3P%", title: "Three-point percentage", format: percent },
  { key: "free_throw_pct", head: "FT%", title: "Free throw percentage", format: percent },
];

export default function RosterTable({ players }: { players: PlayerStats[] }) {
  // A column nobody has data for yet stays off the page.
  const columns = COLUMNS.filter(({ key }) => players.some((player) => typeof player[key] === "number"));
  const rows = players.toSorted((a, b) => (b.minutes ?? 0) - (a.minutes ?? 0) || b.points - a.points);
  return (
    <div className="table-frame" tabIndex={0} role="region" aria-label="Players">
      <table className="stat-table sticky-first">
        <thead>
          <tr>
            <th scope="col">Player</th>
            {columns.map(({ key, head, title }) => (
              <th key={key} scope="col"><abbr title={title} className="no-underline">{head}</abbr></th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((player) => (
            <tr key={player.player_id}>
              <th scope="row">
                <span className="flex items-center gap-2.5">
                  <Headshot playerId={player.player_id} name={player.player_name} width={28} className="max-sm:hidden" />
                  <Link href={`/players/${player.player_id}`} className="name-link">{player.player_name}</Link>
                </span>
              </th>
              {columns.map(({ key, format }) => (
                <td key={key} className={key === "points" ? "strong" : undefined}>{format(player[key])}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
