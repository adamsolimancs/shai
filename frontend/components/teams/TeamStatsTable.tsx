"use client";

import Link from "next/link";
import { useState } from "react";

import TeamLogo from "@/components/ui/TeamLogo";
import { decimal, percent, signed, whole } from "@/lib/format";
import { isCurrentIdentity, teamById, teamHref } from "@/lib/teams";
import type { TeamStats } from "@/lib/types";

type Key = keyof Pick<
  TeamStats,
  "games_played" | "points" | "rebounds" | "assists" | "steals" | "blocks" | "turnovers" | "field_goal_pct" | "three_point_pct" | "plus_minus"
>;

const COLUMNS: { key: Key; head: string; title: string; format: (value: number | null | undefined) => string }[] = [
  { key: "games_played", head: "GP", title: "Games played", format: whole },
  { key: "points", head: "PTS", title: "Points per game", format: decimal },
  { key: "rebounds", head: "REB", title: "Rebounds per game", format: decimal },
  { key: "assists", head: "AST", title: "Assists per game", format: decimal },
  { key: "steals", head: "STL", title: "Steals per game", format: decimal },
  { key: "blocks", head: "BLK", title: "Blocks per game", format: decimal },
  { key: "turnovers", head: "TO", title: "Turnovers per game", format: decimal },
  { key: "field_goal_pct", head: "FG%", title: "Field goal percentage", format: percent },
  { key: "three_point_pct", head: "3P%", title: "Three-point percentage", format: percent },
  { key: "plus_minus", head: "+/−", title: "Average point difference", format: (value) => signed(value, 1) },
];

export default function TeamStatsTable({ rows }: { rows: TeamStats[] }) {
  const columns = COLUMNS.filter(({ key }) => rows.some((row) => typeof row[key] === "number"));
  const [sort, setSort] = useState<{ key: Key; down: boolean }>({
    key: columns.some((column) => column.key === "plus_minus") ? "plus_minus" : "points",
    down: true,
  });
  const sorted = rows.toSorted((a, b) => {
    const [first, second] = [a[sort.key], b[sort.key]];
    // Teams without a value go last whichever way the column is sorted.
    if (typeof first !== "number") return 1;
    if (typeof second !== "number") return -1;
    return sort.down ? second - first : first - second;
  });

  return (
    <div className="table-frame" tabIndex={0} role="region" aria-label="Team stats per game">
      <table className="stat-table sticky-first">
        <thead>
          <tr>
            <th scope="col">Team</th>
            {columns.map(({ key, head, title }) => {
              const active = sort.key === key;
              return (
                <th key={key} scope="col" aria-sort={active ? (sort.down ? "descending" : "ascending") : "none"}>
                  <button
                    type="button"
                    title={title}
                    aria-label={`Sort by ${title.toLowerCase()}`}
                    onClick={() => setSort({ key, down: active ? !sort.down : true })}
                    className={`-my-1 inline-flex items-center gap-1 py-1 font-semibold hover:text-ink ${active ? "text-ink" : ""}`}
                  >
                    {active ? (
                      <svg viewBox="0 0 8 8" className={`size-2 ${sort.down ? "" : "rotate-180"}`} fill="currentColor" aria-hidden="true">
                        <path d="M0 2h8L4 7z" />
                      </svg>
                    ) : null}
                    {head}
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => {
            const team = teamById(row.team_id);
            const current = isCurrentIdentity(row.team_id, row.team_name);
            const name = row.team_name || team?.name || "";
            return (
              <tr key={row.team_id}>
                <th scope="row">
                  <span className="flex items-center gap-2.5">
                    <TeamLogo team={current ? team : undefined} abbreviation={name.slice(0, 3).toUpperCase()} size={22} />
                    {team ? (
                      <Link href={teamHref(team)} className="name-link">
                        {current ? (
                          <>
                            <span className="sm:hidden">{team.name}</span>
                            <span className="max-sm:hidden">{name}</span>
                          </>
                        ) : (
                          name
                        )}
                      </Link>
                    ) : (
                      <span className="font-semibold">{name}</span>
                    )}
                  </span>
                </th>
                {columns.map(({ key, format }) => (
                  <td key={key} className={sort.key === key ? "strong" : undefined}>{format(row[key])}</td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
