import Headshot from "@/components/ui/Headshot";
import Link from "@/components/ui/Link";
import { decimal, whole } from "@/lib/format";
import { LEADER_LABELS } from "@/lib/leaders";
import type { LeaderStat } from "@/lib/queries";
import { teamByAbbreviation, teamById, teamHref } from "@/lib/teams";
import type { Leader } from "@/lib/types";

type Key = "games_played" | "minutes" | "points" | "rebounds" | "assists" | "steals" | "blocks";

const COLUMNS: { key: Key; head: string; title: string; stat?: LeaderStat }[] = [
  { key: "games_played", head: "GP", title: "Games played" },
  { key: "minutes", head: "MIN", title: "Minutes per game" },
  { key: "points", head: "PTS", title: "Points per game", stat: "PTS" },
  { key: "rebounds", head: "REB", title: "Rebounds per game", stat: "REB" },
  { key: "assists", head: "AST", title: "Assists per game", stat: "AST" },
  { key: "steals", head: "STL", title: "Steals per game", stat: "STL" },
  { key: "blocks", head: "BLK", title: "Blocks per game", stat: "BLK" },
];

// The ranked stat comes first; the rest give it context.
export default function LeaderTable({ stat, rows, season }: { stat: LeaderStat; rows: Leader[]; season?: string }) {
  const { title } = LEADER_LABELS[stat];
  const others = COLUMNS.filter(({ key, stat: own }) => own !== stat && rows.some((row) => typeof row[key] === "number"));
  return (
    <div className="table-frame" tabIndex={0} role="region" aria-label={`${title} leaders`}>
      <table className="stat-table sticky-first">
        <thead>
          <tr>
            <th scope="col">Player</th>
            <th scope="col" className="text-ink!">{title}</th>
            <th scope="col" className="left">Team</th>
            {others.map(({ key, head, title: full }) => (
              <th key={key} scope="col"><abbr title={full} className="no-underline">{head}</abbr></th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const team = teamById(row.team_id) ?? teamByAbbreviation(row.team_abbreviation);
            return (
              <tr key={row.player_id}>
                <th scope="row">
                  <span className="flex items-center gap-2.5">
                    <span className="num w-5 shrink-0 text-right text-muted">{row.rank}</span>
                    <Headshot playerId={row.player_id} name={row.player_name} width={28} className="max-sm:hidden" />
                    <Link href={`/players/${row.player_id}`} className="name-link">{row.player_name}</Link>
                  </span>
                </th>
                <td className="strong">{decimal(row.stat_value)}</td>
                <td className="left">
                  {team ? <Link href={teamHref(team, season)} className="underline-offset-3 hover:underline">{row.team_abbreviation}</Link> : row.team_abbreviation}
                </td>
                {others.map(({ key }) => (
                  <td key={key}>{key === "games_played" ? whole(row[key]) : decimal(row[key])}</td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
