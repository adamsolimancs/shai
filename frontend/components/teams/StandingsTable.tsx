import Link from "@/components/ui/Link";
import TeamLogo from "@/components/ui/TeamLogo";
import { gamesBack, streak, winPct } from "@/lib/format";
import { isCurrentIdentity, teamById, teamHref, teamNameFor } from "@/lib/teams";
import type { Standing } from "@/lib/types";
import { cn } from "@/lib/utils";

export type ConferenceName = "East" | "West";

export function byConference(rows: Standing[], conference: ConferenceName): Standing[] {
  return rows
    .filter((row) => row.conference?.toLowerCase().startsWith(conference.toLowerCase()))
    .sort((a, b) => (a.conference_rank ?? 99) - (b.conference_rank ?? 99) || (b.win_pct ?? 0) - (a.win_pct ?? 0));
}

function TeamCell({ row, short, season }: { row: Standing; short: boolean; season?: string }) {
  const current = isCurrentIdentity(row.team_id, row.team_name, row.team_city);
  const team = teamById(row.team_id);
  const fullName = teamNameFor(row.team_id, row.team_city, row.team_name);
  return (
    <span className="flex items-center gap-2.5">
      <span className="num w-4 shrink-0 text-right text-muted">{row.conference_rank ?? ""}</span>
      <TeamLogo team={current ? team : undefined} abbreviation={row.team_abbreviation ?? ""} size={22} />
      {team ? (
        <Link href={teamHref(team, season)} className="name-link">
          {short ? (
            row.team_name
          ) : (
            <>
              {/* Phones and the side-by-side layout have room for the nickname only. */}
              <span className="sm:max-xl:hidden">{row.team_name}</span>
              <span className="hidden sm:max-xl:inline">{fullName}</span>
            </>
          )}
        </Link>
      ) : (
        <span className="font-semibold">{short ? row.team_name : fullName}</span>
      )}
    </span>
  );
}

type StandingsTableProps = {
  title: string;
  rows: Standing[];
  // Set for a past season, so team links open that season.
  season?: string;
  // The home page needs only the headline columns.
  compact?: boolean;
  // Seeds 1 to 6 make the playoffs and 7 to 10 the play-in, since 2020-21.
  showCutoffs?: boolean;
};

export default function StandingsTable({ title, season, rows, compact = false, showCutoffs = true }: StandingsTableProps) {
  // Last ten and streak are not kept for past seasons.
  const has = (key: "home_record" | "road_record" | "last_ten" | "streak") => rows.some((row) => row[key]);
  const columns = { home: !compact && has("home_record"), road: !compact && has("road_record"), lastTen: has("last_ten"), streak: has("streak") };
  return (
    <div className="table-frame" tabIndex={0} role="region" aria-label={title}>
      <table className="stat-table sticky-first">
        <thead>
          <tr>
            <th scope="col" className="text-ink">{title}</th>
            <th scope="col">W</th>
            <th scope="col">L</th>
            {compact ? null : <th scope="col"><abbr title="Winning percentage" className="no-underline">Pct</abbr></th>}
            <th scope="col"><abbr title="Games behind first place" className="no-underline">GB</abbr></th>
            {columns.home ? <th scope="col">Home</th> : null}
            {columns.road ? <th scope="col">Road</th> : null}
            {columns.lastTen ? <th scope="col"><abbr title="Last ten games" className="no-underline">L10</abbr></th> : null}
            {columns.streak ? <th scope="col">Streak</th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const cutoff = showCutoffs && (row.conference_rank === 6 || row.conference_rank === 10);
            return (
              <tr key={row.team_id} className={cn(cutoff && "*:border-b-line-strong!")}>
                <th scope="row"><TeamCell row={row} short={compact} season={season} /></th>
                <td className="strong">{row.wins}</td>
                <td className="strong">{row.losses}</td>
                {compact ? null : <td>{winPct(row.win_pct)}</td>}
                <td>{gamesBack(row.games_back)}</td>
                {columns.home ? <td>{row.home_record || "–"}</td> : null}
                {columns.road ? <td>{row.road_record || "–"}</td> : null}
                {columns.lastTen ? <td>{row.last_ten || "–"}</td> : null}
                {columns.streak ? <td>{streak(row.streak)}</td> : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
