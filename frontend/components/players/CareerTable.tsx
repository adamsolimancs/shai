"use client";

import { useState } from "react";

import Link from "@/components/ui/Link";
import Segmented from "@/components/ui/Segmented";
import type { SeasonLine, StatLine } from "@/lib/career";
import { decimal, percent, thousands, whole } from "@/lib/format";
import { FIRST_SEASON } from "@/lib/seasons";
import { teamByAbbreviation, teamById, teamHref } from "@/lib/teams";

type Totals = { perGame: StatLine; totals: StatLine };

export type CareerPart = {
  lines: SeasonLine[];
  // Absent while earlier seasons are missing, when a career figure would be wrong.
  career: Totals | null;
  // Why the table is empty or incomplete.
  note: string;
  // Could not be loaded, which says nothing about whether there are games.
  down: boolean;
};

type Mode = "perGame" | "totals";
type Kind = "regular" | "playoffs";

const STATS: { key: keyof StatLine; head: string; title: string }[] = [
  { key: "minutes", head: "MIN", title: "Minutes" },
  { key: "points", head: "PTS", title: "Points" },
  { key: "rebounds", head: "REB", title: "Rebounds" },
  { key: "assists", head: "AST", title: "Assists" },
  { key: "steals", head: "STL", title: "Steals" },
  { key: "blocks", head: "BLK", title: "Blocks" },
];

const PERCENTAGES: { key: "fieldGoalPct" | "threePointPct" | "freeThrowPct"; head: string; title: string }[] = [
  { key: "fieldGoalPct", head: "FG%", title: "Field goal percentage" },
  { key: "threePointPct", head: "3P%", title: "Three-point percentage" },
  { key: "freeThrowPct", head: "FT%", title: "Free throw percentage" },
];

function Teams({ line }: { line: SeasonLine }) {
  return line.teams.map((entry, index) => {
    const team = teamById(entry.id) ?? teamByAbbreviation(entry.abbreviation);
    // Team pages go back to 1996-97.
    const linked = team && line.season >= FIRST_SEASON;
    return (
      <span key={`${entry.abbreviation}-${index}`}>
        {index ? ", " : ""}
        {linked ? (
          <Link href={teamHref(team, line.season)} className="underline-offset-3 hover:underline">
            {entry.abbreviation}
          </Link>
        ) : (
          entry.abbreviation
        )}
      </span>
    );
  });
}

export default function CareerTable({ regular, playoffs }: { regular: CareerPart; playoffs: CareerPart }) {
  const [kind, setKind] = useState<Kind>(regular.lines.length || regular.down || !playoffs.lines.length ? "regular" : "playoffs");
  const [mode, setMode] = useState<Mode>("perGame");
  const part = kind === "regular" ? regular : playoffs;
  // Nobody counted Wilt's blocks. A column with nothing in it is left out.
  const stats = STATS.filter(({ key }) => part.lines.some((line) => line.totals[key] !== null));
  const percentages = PERCENTAGES.filter(({ key }) => part.lines.some((line) => line[key] !== null));
  const show = (line: Totals, key: keyof StatLine) => (mode === "perGame" ? decimal(line.perGame[key]) : thousands(line.totals[key]));

  return (
    <div>
      <div className="mb-4 flex flex-wrap gap-3">
        <Segmented
          label="Games"
          value={kind}
          onChange={setKind}
          options={[{ value: "regular", label: "Regular season" }, { value: "playoffs", label: "Playoffs" }]}
        />
        <Segmented
          label="Numbers"
          value={mode}
          onChange={setMode}
          options={[{ value: "perGame", label: "Per game" }, { value: "totals", label: "Totals" }]}
        />
      </div>
      {part.lines.length ? (
        <div className="table-frame" tabIndex={0} role="region" aria-label={`${kind === "regular" ? "Regular season" : "Playoff"} stats by season`}>
          <table className="stat-table sticky-first">
            <thead>
              <tr>
                <th scope="col">Season</th>
                <th scope="col" className="left">Team</th>
                <th scope="col"><abbr title="Games played" className="no-underline">GP</abbr></th>
                {[...stats, ...percentages].map(({ key, head, title }) => (
                  <th key={key} scope="col"><abbr title={title} className="no-underline">{head}</abbr></th>
                ))}
              </tr>
            </thead>
            <tbody>
              {part.lines.map((line) => (
                <tr key={line.season}>
                  <th scope="row" className="font-semibold!">{line.season}</th>
                  <td className="left"><Teams line={line} /></td>
                  <td>{whole(line.perGame.games)}</td>
                  {stats.map(({ key }) => (
                    <td key={key} className={key === "points" ? "strong" : undefined}>{show(line, key)}</td>
                  ))}
                  {percentages.map(({ key }) => <td key={key}>{percent(line[key])}</td>)}
                </tr>
              ))}
            </tbody>
            {part.career && part.lines.length > 1 ? (
              <tfoot>
                <tr>
                  <th scope="row">Career</th>
                  <td />
                  <td>{thousands(part.career.totals.games)}</td>
                  {stats.map(({ key }) => <td key={key}>{show(part.career as Totals, key)}</td>)}
                  {percentages.length ? <td colSpan={percentages.length} /> : null}
                </tr>
              </tfoot>
            ) : null}
          </table>
        </div>
      ) : null}
      {part.note ? <p className={part.lines.length ? "mt-2.5 text-sm text-muted" : "panel px-4 py-3 text-sm text-muted"}>{part.note}</p> : null}
    </div>
  );
}
