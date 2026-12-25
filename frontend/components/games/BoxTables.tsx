import type { ReactNode } from "react";

import Link from "@/components/ui/Link";
import TeamLogo from "@/components/ui/TeamLogo";
import { shortName, type BoxSide, type Period } from "@/lib/boxscore";
import { clockMinutes, decimal, madeAttempted, MISSING, percent, signed, whole } from "@/lib/format";
import type { GameSide, GameView } from "@/lib/games";
import type { AdvancedPlayer, BoxLine, BoxPlayer } from "@/lib/types";

type Column<Row> = { head: string; title: string; cell: (row: Row) => ReactNode; strong?: boolean };

// Read left to right by how often people look for them, since phones show the first few.
const TRADITIONAL: Column<BoxLine>[] = [
  { head: "MIN", title: "Minutes", cell: (row) => clockMinutes(row.minutes) },
  { head: "PTS", title: "Points", cell: (row) => whole(row.points), strong: true },
  { head: "REB", title: "Rebounds", cell: (row) => whole(row.rebounds) },
  { head: "AST", title: "Assists", cell: (row) => whole(row.assists) },
  { head: "FG", title: "Field goals made and attempted", cell: (row) => madeAttempted(row.field_goals_made, row.field_goals_attempted) },
  { head: "3P", title: "Three-pointers made and attempted", cell: (row) => madeAttempted(row.three_point_made, row.three_point_attempted) },
  { head: "FT", title: "Free throws made and attempted", cell: (row) => madeAttempted(row.free_throws_made, row.free_throws_attempted) },
  { head: "STL", title: "Steals", cell: (row) => whole(row.steals) },
  { head: "BLK", title: "Blocks", cell: (row) => whole(row.blocks) },
  { head: "TO", title: "Turnovers", cell: (row) => whole(row.turnovers) },
  { head: "PF", title: "Personal fouls", cell: (row) => whole(row.fouls) },
  { head: "+/−", title: "Point difference while on the floor", cell: (row) => signed(row.plus_minus) },
];

const ADVANCED: Column<AdvancedPlayer>[] = [
  { head: "MIN", title: "Minutes", cell: (row) => clockMinutes(row.minutes) },
  { head: "ORtg", title: "Offensive rating: team points per 100 possessions with this player on the floor", cell: (row) => decimal(row.offensive_rating) },
  { head: "DRtg", title: "Defensive rating: points allowed per 100 possessions with this player on the floor", cell: (row) => decimal(row.defensive_rating) },
  { head: "Net", title: "Net rating: offensive rating minus defensive rating", cell: (row) => signed(row.net_rating, 1), strong: true },
  { head: "USG%", title: "Usage: share of team possessions finished by this player", cell: (row) => percent(row.usage_pct) },
  { head: "TS%", title: "True shooting: scoring efficiency counting threes and free throws", cell: (row) => percent(row.true_shooting_pct) },
  { head: "AST%", title: "Share of teammates' baskets assisted", cell: (row) => percent(row.assist_pct) },
  { head: "REB%", title: "Share of available rebounds grabbed", cell: (row) => percent(row.rebound_pct) },
];

function Heads({ columns }: { columns: { head: string; title: string }[] }) {
  return columns.map(({ head, title }) => (
    <th key={head} scope="col">
      <abbr title={title} className="no-underline">{head}</abbr>
    </th>
  ));
}

function PlayerName({ player }: { player: BoxPlayer }) {
  return (
    <Link href={`/players/${player.player_id}`} className="name-link">
      <span className="sm:hidden">{shortName(player.player_name)}</span>
      <span className="max-sm:hidden">{player.player_name}</span>
    </Link>
  );
}

type TableProps<Row> = {
  caption: string;
  side: BoxSide;
  columns: Column<Row>[];
  rowFor: (player: BoxPlayer) => Row | undefined;
  totals?: Row | null;
};

function PlayerTable<Row>({ caption, side, columns, rowFor, totals }: TableProps<Row>) {
  // Older games don't record who started. Everyone in one list beats a "Bench" of 11.
  const split = side.starters.length > 0 && side.bench.length > 0;
  // A stat nobody has is a stat that was not recorded, so its column is left out.
  const rows = [...side.starters, ...side.bench].map(rowFor);
  const shown = columns.filter((column) => rows.some((row) => row && column.cell(row) !== MISSING));
  const group = (label: string, players: BoxPlayer[]) =>
    players.length ? (
      <tbody>
        {split ? (
          <tr>
            <th scope="rowgroup" className="pt-3! text-xs font-semibold! text-muted">{label}</th>
            <td colSpan={shown.length} />
          </tr>
        ) : null}
        {players.map((player) => {
          const row = rowFor(player);
          return (
            <tr key={player.player_id}>
              <th scope="row"><PlayerName player={player} /></th>
              {shown.map((column) => (
                <td key={column.head} className={column.strong ? "strong" : undefined}>{row ? column.cell(row) : MISSING}</td>
              ))}
            </tr>
          );
        })}
      </tbody>
    ) : null;
  return (
    <div className="table-frame" tabIndex={0} role="region" aria-label={caption}>
      <table className="stat-table sticky-first">
        <thead>
          <tr>
            <th scope="col">Player</th>
            <Heads columns={shown} />
          </tr>
        </thead>
        {group("Starters", side.starters)}
        {group("Bench", side.bench)}
        {totals ? (
          <tfoot>
            <tr>
              <th scope="row">Total</th>
              {shown.map((column) => (
                <td key={column.head}>{column.head === "MIN" || column.cell(totals) === MISSING ? "" : column.cell(totals)}</td>
              ))}
            </tr>
          </tfoot>
        ) : null}
      </table>
    </div>
  );
}

function TeamHeading({ team }: { team: GameSide }) {
  return (
    <h2 className="mb-3 flex items-center gap-2.5 text-xl font-bold">
      <TeamLogo team={team.franchise} abbreviation={team.abbreviation} size={32} />
      {team.name}
    </h2>
  );
}

export function TraditionalBox({ team, side }: { team: GameSide; side: BoxSide }) {
  return (
    <section>
      <TeamHeading team={team} />
      <PlayerTable caption={`${team.name} box score`} side={side} columns={TRADITIONAL} rowFor={(player) => player} totals={side.totals} />
      {side.unused.length ? (
        <p className="mt-2.5 text-sm text-muted">Did not play: {side.unused.map((player) => player.player_name).join(", ")}.</p>
      ) : null}
    </section>
  );
}

export function AdvancedBox({ team, side, advanced }: { team: GameSide; side: BoxSide; advanced: Map<number, AdvancedPlayer> }) {
  return (
    <section>
      <TeamHeading team={team} />
      <PlayerTable caption={`${team.name} advanced box score`} side={side} columns={ADVANCED} rowFor={(player) => advanced.get(player.player_id)} />
    </section>
  );
}

export function LineScore({ game, periods }: { game: GameView; periods: Period[] }) {
  return (
    <div className="table-frame" tabIndex={0} role="region" aria-label="Points by period">
      <table className="stat-table sticky-first">
        <thead>
          <tr>
            <th scope="col">Points by period</th>
            {periods.map((period) => <th key={period.label} scope="col">{period.label.replace(/^Q/, "")}</th>)}
            <th scope="col">Total</th>
          </tr>
        </thead>
        <tbody>
          {(["away", "home"] as const).map((key) => (
            <tr key={key}>
              <th scope="row" className="font-semibold!">{game[key].name}</th>
              {periods.map((period) => <td key={period.label}>{period[key]}</td>)}
              <td className="strong">{game[key].score}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function shooting(made: number | null | undefined, attempted: number | null | undefined): string {
  const line = madeAttempted(made, attempted);
  return line === MISSING || !attempted ? line : `${line} (${percent((made ?? 0) / attempted)}%)`;
}

const COMPARISON: { label: string; cell: (row: BoxLine) => string }[] = [
  { label: "Field goals", cell: (row) => shooting(row.field_goals_made, row.field_goals_attempted) },
  { label: "Three-pointers", cell: (row) => shooting(row.three_point_made, row.three_point_attempted) },
  { label: "Free throws", cell: (row) => shooting(row.free_throws_made, row.free_throws_attempted) },
  { label: "Offensive rebounds", cell: (row) => whole(row.offensive_rebounds) },
  { label: "Total rebounds", cell: (row) => whole(row.rebounds) },
  { label: "Assists", cell: (row) => whole(row.assists) },
  { label: "Turnovers", cell: (row) => whole(row.turnovers) },
  { label: "Steals", cell: (row) => whole(row.steals) },
  { label: "Blocks", cell: (row) => whole(row.blocks) },
  { label: "Fouls", cell: (row) => whole(row.fouls) },
];

type ComparisonProps = { game: GameView; away: BoxLine; home: BoxLine; bench: { away: number | null; home: number | null } };

export function TeamComparison({ game, away, home, bench }: ComparisonProps) {
  return (
    <div className="table-frame" tabIndex={0} role="region" aria-label="Team stats">
      <table className="stat-table">
        <thead>
          <tr>
            <th scope="col">Team stats</th>
            <th scope="col">{game.away.name}</th>
            <th scope="col">{game.home.name}</th>
          </tr>
        </thead>
        <tbody>
          {COMPARISON.map(({ label, cell }) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td>{cell(away)}</td>
              <td>{cell(home)}</td>
            </tr>
          ))}
          {bench.away !== null && bench.home !== null ? (
            <tr>
              <th scope="row">Bench points</th>
              <td>{whole(bench.away)}</td>
              <td>{whole(bench.home)}</td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}
