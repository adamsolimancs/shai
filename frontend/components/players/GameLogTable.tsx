import Link from "@/components/ui/Link";
import TeamLogo from "@/components/ui/TeamLogo";
import { formatDate } from "@/lib/dates";
import { madeAttempted, signed, whole } from "@/lib/format";
import { logOpponent, logResult } from "@/lib/gameLog";
import { teamByAbbreviation } from "@/lib/teams";
import type { GameLogRow } from "@/lib/types";

const COLUMNS: { head: string; title: string; cell: (row: GameLogRow) => string; has: (row: GameLogRow) => boolean; strong?: boolean }[] = [
  { head: "MIN", title: "Minutes", cell: (row) => whole(row.minutes), has: (row) => row.minutes != null },
  { head: "PTS", title: "Points", cell: (row) => whole(row.points), has: (row) => row.points != null, strong: true },
  { head: "REB", title: "Rebounds", cell: (row) => whole(row.rebounds), has: (row) => row.rebounds != null },
  { head: "AST", title: "Assists", cell: (row) => whole(row.assists), has: (row) => row.assists != null },
  { head: "FG", title: "Field goals made and attempted", cell: (row) => madeAttempted(row.field_goals_made, row.field_goals_attempted), has: (row) => row.field_goals_attempted != null },
  { head: "3P", title: "Three-pointers made and attempted", cell: (row) => madeAttempted(row.three_point_made, row.three_point_attempted), has: (row) => row.three_point_attempted != null },
  { head: "FT", title: "Free throws made and attempted", cell: (row) => madeAttempted(row.free_throws_made, row.free_throws_attempted), has: (row) => row.free_throws_attempted != null },
  { head: "STL", title: "Steals", cell: (row) => whole(row.steals), has: (row) => row.steals != null },
  { head: "BLK", title: "Blocks", cell: (row) => whole(row.blocks), has: (row) => row.blocks != null },
  { head: "TO", title: "Turnovers", cell: (row) => whole(row.turnovers), has: (row) => row.turnovers != null },
  { head: "+/−", title: "Point difference while on the floor", cell: (row) => signed(row.plus_minus), has: (row) => row.plus_minus != null },
];

export default function GameLogTable({ rows }: { rows: GameLogRow[] }) {
  const columns = COLUMNS.filter((column) => rows.some(column.has));
  const showResults = rows.some((row) => logResult(row));
  return (
    <div className="table-frame" tabIndex={0} role="region" aria-label="Game log">
      <table className="stat-table sticky-first">
        <thead>
          <tr>
            <th scope="col">Game</th>
            {showResults ? <th scope="col">Result</th> : null}
            {columns.map(({ head, title }) => (
              <th key={head} scope="col"><abbr title={title} className="no-underline">{head}</abbr></th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const opponent = logOpponent(row);
            const team = teamByAbbreviation(opponent?.abbreviation);
            const result = logResult(row);
            const date = formatDate(row.game_date, "short");
            return (
              <tr key={row.game_id}>
                <th scope="row">
                  <Link
                    href={`/boxscore/${row.game_id}`}
                    className="group flex items-center gap-2"
                    aria-label={`${date}${opponent ? ` ${opponent.isHome ? "against" : "at"} ${team?.name ?? opponent.abbreviation}` : ""}, box score`}
                  >
                    <span className="w-12 underline-offset-3 group-hover:underline">{date}</span>
                    {opponent ? (
                      <>
                        <span className="w-4 text-muted">{opponent.isHome ? "vs" : "at"}</span>
                        <TeamLogo team={team} abbreviation={opponent.abbreviation} size={20} />
                        <span className="font-semibold">{opponent.abbreviation}</span>
                      </>
                    ) : null}
                  </Link>
                </th>
                {showResults ? (
                  <td>
                    {result ? (
                      <>
                        <span className={result.won ? "font-semibold text-good" : "font-semibold text-bad"}>{result.won ? "W" : "L"}</span> {result.score}
                      </>
                    ) : (
                      "–"
                    )}
                  </td>
                ) : null}
                {columns.map((column) => (
                  <td key={column.head} className={column.strong ? "strong" : undefined}>{column.cell(row)}</td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
