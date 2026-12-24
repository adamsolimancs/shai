import { ordinal, winPct } from "@/lib/format";
import { teamNameFor, type Franchise } from "@/lib/teams";
import { playoffResult } from "@/lib/teamSeason";
import type { TeamSeason } from "@/lib/types";

export default function TeamHistory({ team, seasons }: { team: Franchise; seasons: TeamSeason[] }) {
  const current = teamNameFor(team.id, team.city, team.name);
  return (
    <div className="table-frame" tabIndex={0} role="region" aria-label="Past seasons">
      <table className="stat-table">
        <thead>
          <tr>
            <th scope="col">Season</th>
            <th scope="col">W</th>
            <th scope="col">L</th>
            <th scope="col"><abbr title="Winning percentage" className="no-underline">Pct</abbr></th>
            <th scope="col"><abbr title="Place in the conference" className="no-underline">Conf</abbr></th>
            <th scope="col">Playoffs</th>
          </tr>
        </thead>
        <tbody>
          {seasons.map((row) => {
            const name = teamNameFor(team.id, row.team_city, row.team_name);
            const result = playoffResult(row);
            return (
              <tr key={row.season}>
                <th scope="row">
                  <span className="font-semibold">{row.season}</span>
                  {name === current ? null : <span className="ml-2 text-muted">{name}</span>}
                </th>
                <td>{row.wins}</td>
                <td>{row.losses}</td>
                <td>{winPct(row.win_pct)}</td>
                <td>{row.conference_rank ? ordinal(row.conference_rank) : "–"}</td>
                <td className={result.startsWith("Champions") ? "strong" : undefined}>{result || "–"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
