import { FIRST_SEASON, seasonStartYear } from "@/lib/seasons";
import type { CareerRow, PlayerInfo } from "@/lib/types";

const COMBINED = "TOT"; // The source's own row for a player who changed teams mid-season.

export type StatLine = {
  games: number;
  starts: number | null;
  minutes: number | null;
  points: number | null;
  rebounds: number | null;
  assists: number | null;
  steals: number | null;
  blocks: number | null;
};

export type SeasonLine = {
  season: string;
  teams: { id: number | null; abbreviation: string }[];
  perGame: StatLine;
  totals: StatLine;
  fieldGoalPct: number | null;
  threePointPct: number | null;
  freeThrowPct: number | null;
};

const COUNTING = ["minutes", "points", "rebounds", "assists", "steals", "blocks"] as const;
type Counting = (typeof COUNTING)[number];

const total = (row: CareerRow, stat: Counting): number | null => {
  const value = row[stat];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
};

// Rows carry season totals. The backend sends ready-made averages when it has them;
// otherwise divide the totals by games played.
export function perGame(row: CareerRow, stat: Counting): number | null {
  const ready = row[`${stat}_per_game`];
  if (typeof ready === "number" && Number.isFinite(ready)) return ready;
  const sum = total(row, stat);
  return sum === null || !row.games_played ? null : sum / row.games_played;
}

function lineFor(row: CareerRow, value: (row: CareerRow, stat: Counting) => number | null): StatLine {
  const line = { games: row.games_played, starts: row.games_started ?? null } as StatLine;
  for (const stat of COUNTING) line[stat] = value(row, stat);
  return line;
}

// Sum of several rows from one season. A stat missing from any row stays missing.
function sumTotals(rows: CareerRow[]): StatLine {
  const add = (values: (number | null | undefined)[]) =>
    values.every((value): value is number => typeof value === "number")
      ? values.reduce((sum, value) => sum + value, 0)
      : null;
  const line = {
    games: rows.reduce((sum, row) => sum + row.games_played, 0),
    starts: add(rows.map((row) => row.games_started)),
  } as StatLine;
  for (const stat of COUNTING) line[stat] = add(rows.map((row) => total(row, stat)));
  return line;
}

function average(totals: StatLine): StatLine {
  const line = { games: totals.games, starts: totals.starts } as StatLine;
  for (const stat of COUNTING) {
    const sum = totals[stat];
    line[stat] = sum === null || !totals.games ? null : sum / totals.games;
  }
  return line;
}

// One line per season, newest first, folding a traded player's teams together.
export function seasonLines(rows: CareerRow[]): SeasonLine[] {
  const bySeason = new Map<string, CareerRow[]>();
  for (const row of rows) {
    if (!row?.season_id || !row.games_played) continue;
    bySeason.set(row.season_id, [...(bySeason.get(row.season_id) ?? []), row]);
  }
  return [...bySeason.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([season, entries]) => {
      const stints = entries.filter((row) => row.team_abbreviation !== COMBINED);
      const whole = entries.find((row) => row.team_abbreviation === COMBINED) ?? (stints.length === 1 ? stints[0] : null);
      const totals = whole ? lineFor(whole, total) : sumTotals(stints);
      return {
        season,
        teams: (stints.length ? stints : entries)
          .filter((row) => row.team_abbreviation && row.team_abbreviation !== COMBINED)
          .map((row) => ({ id: row.team_id ?? null, abbreviation: row.team_abbreviation as string })),
        perGame: whole ? lineFor(whole, perGame) : average(totals),
        totals,
        // Percentages cannot be combined without attempts, so a summed season leaves them out.
        fieldGoalPct: whole?.field_goal_pct ?? null,
        threePointPct: whole?.three_point_pct ?? null,
        freeThrowPct: whole?.free_throw_pct ?? null,
      };
    });
}

// The league added stats over time: minutes and rebounds in the 1950s, steals and blocks in
// 1973-74. A career figure adds up the seasons that have the stat and averages over the
// games of those seasons only, which is how the league does it.
export function careerLine(lines: SeasonLine[]): { perGame: StatLine; totals: StatLine } | null {
  if (!lines.length) return null;
  const sum = (own: SeasonLine[], key: keyof StatLine) => own.reduce((result, line) => result + (line.totals[key] ?? 0), 0);
  const totals = { games: sum(lines, "games") } as StatLine;
  const perGame = { games: totals.games } as StatLine;
  for (const stat of ["starts", ...COUNTING] as const) {
    const recorded = lines.filter((line) => line.totals[stat] !== null);
    totals[stat] = recorded.length ? sum(recorded, stat) : null;
    perGame[stat] = totals[stat] === null ? null : totals[stat] / sum(recorded, "games");
  }
  return { totals, perGame };
}

// Stats that some of these seasons have and others do not.
export const partlyRecorded = (lines: SeasonLine[]): Counting[] =>
  COUNTING.filter((stat) => lines.some((line) => line.totals[stat] === null) && lines.some((line) => line.totals[stat] !== null));

// Older seasons are being added over time. A "career" total missing its early years would be
// wrong, so say which seasons it covers. The same goes for the playoffs, where a late first
// appearance is normal and says nothing by itself.
export function missingEarlySeasons(lines: SeasonLine[], info: Pick<PlayerInfo, "from_year"> | null, otherSeasons: string[] = []): boolean {
  if (!lines.length) return false;
  const first = lines[lines.length - 1].season;
  const debut = info?.from_year;
  // Box scores begin in this season, so a table that does too may be cut off there. Only a
  // known debut can rule that out.
  if (first === FIRST_SEASON && !debut) return true;
  return [debut ?? Infinity, ...otherSeasons.map(seasonStartYear)].some((year) => year < seasonStartYear(first));
}

// "1996-97 to 2002-03"
export function coverage(lines: SeasonLine[]): string {
  if (!lines.length) return "";
  const [last, first] = [lines[0].season, lines[lines.length - 1].season];
  return first === last ? first : `${first} to ${last}`;
}
