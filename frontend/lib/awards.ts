import { isSeason, seasonStartYear } from "@/lib/seasons";
import type { Award } from "@/lib/types";

export type Honor = {
  key: string;
  label: string;
  count: number;
  // Compact list of when it happened, "2009, 2010, 2012–2015". Empty for weekly and monthly awards.
  years: string;
  detail?: string;
};

type Kind = { key: string; label: string; test: RegExp; teams?: boolean; countOnly?: boolean };

// Most specific first: "All-Star MVP" has to match before "All-Star" and before "MVP".
// Order here is only for matching; DISPLAY sets the order on the page.
const KINDS: Kind[] = [
  { key: "week", label: "Player of the Week", test: /player of the week/i, countOnly: true },
  { key: "month", label: "Player of the Month", test: /player of the month/i, countOnly: true },
  { key: "rookie-month", label: "Rookie of the Month", test: /rookie of the month/i, countOnly: true },
  { key: "sporting-news", label: "", test: /sporting news/i },
  { key: "champion", label: "NBA champion", test: /^nba champion/i },
  { key: "finals-mvp", label: "Finals MVP", test: /^nba finals most valuable|^finals mvp/i },
  { key: "conference-mvp", label: "Conference finals MVP", test: /conference finals most valuable/i },
  { key: "all-star-mvp", label: "All-Star MVP", test: /all-?star.*(most valuable|mvp)/i },
  { key: "cup-mvp", label: "NBA Cup MVP", test: /(cup|tournament) (most valuable|mvp)/i },
  { key: "cup-team", label: "NBA Cup all-tournament", test: /all-?tournament/i },
  { key: "mvp", label: "MVP", test: /most valuable player/i },
  { key: "dpoy", label: "Defensive Player of the Year", test: /defensive player of the year/i },
  { key: "clutch", label: "Clutch Player of the Year", test: /clutch player/i },
  { key: "sixth", label: "Sixth Man of the Year", test: /sixth man/i },
  { key: "mip", label: "Most Improved Player", test: /most improved/i },
  { key: "roy", label: "Rookie of the Year", test: /rookie of the year/i },
  { key: "all-nba", label: "All-NBA", test: /all-?nba/i, teams: true },
  { key: "all-defense", label: "All-Defensive", test: /all-?defens/i, teams: true },
  { key: "all-rookie", label: "All-Rookie", test: /all-?rookie/i, teams: true },
  { key: "all-star", label: "All-Star", test: /all-?star/i },
  { key: "gold", label: "Olympic gold", test: /olympic gold/i },
  { key: "silver", label: "Olympic silver", test: /olympic silver/i },
  { key: "bronze", label: "Olympic bronze", test: /olympic bronze/i },
  { key: "hall", label: "Hall of Fame", test: /hall of fame/i },
];

const DISPLAY = [
  "hall", "champion", "mvp", "finals-mvp", "all-star", "all-nba", "all-defense", "dpoy", "roy", "clutch", "sixth", "mip",
  "all-star-mvp", "conference-mvp", "cup-mvp", "cup-team", "all-rookie", "gold", "silver", "bronze",
];

const TEAM_NAMES = ["", "first team", "second team", "third team"];

// An NBA season is known by the year it ends in: 2019-20 is 2020.
function awardYear(season: string | null | undefined): number | null {
  const value = season?.trim() ?? "";
  if (isSeason(value)) return seasonStartYear(value) + 1;
  return /^\d{4}$/.test(value) ? Number(value) : null;
}

export function compactYears(years: Iterable<number>): string {
  const sorted = [...new Set(years)].sort((a, b) => a - b);
  const runs: [number, number][] = [];
  for (const year of sorted) {
    const run = runs.at(-1);
    if (run && year === run[1] + 1) run[1] = year;
    else runs.push([year, year]);
  }
  return runs
    .map(([start, end]) => (start === end ? `${start}` : end === start + 1 ? `${start}, ${end}` : `${start}–${end}`))
    .join(", ");
}

export function summarizeAwards(awards: Award[]): { honors: Honor[]; monthly: Honor[] } {
  const groups = new Map<string, { kind: Kind; count: number; years: Set<number>; teams: number[] }>();
  for (const award of awards) {
    const text = award.description?.trim();
    if (!text) continue;
    const kind = KINDS.find((entry) => entry.test.test(text));
    if (!kind || !kind.label) continue;
    const group = groups.get(kind.key) ?? { kind, count: 0, years: new Set<number>(), teams: [] };
    const year = awardYear(award.season);
    // One per season for annual awards, whatever duplicates the source holds.
    if (kind.countOnly || year === null || !group.years.has(year)) {
      group.count += 1;
      const number = Number(award.all_nba_team_number);
      if (kind.teams && number >= 1 && number <= 3) group.teams[number] = (group.teams[number] ?? 0) + 1;
    }
    if (year !== null) group.years.add(year);
    groups.set(kind.key, group);
  }

  const toHonor = ({ kind, count, years, teams }: NonNullable<ReturnType<typeof groups.get>>): Honor => ({
    key: kind.key,
    label: kind.label,
    count,
    years: kind.countOnly ? "" : compactYears(years),
    detail: teams.some(Boolean)
      ? teams.map((value, index) => (value ? `${value} ${TEAM_NAMES[index]}` : "")).filter(Boolean).join(", ")
      : undefined,
  });

  const pick = (keys: string[]) => keys.flatMap((key) => (groups.has(key) ? [toHonor(groups.get(key)!)] : []));
  return { honors: pick(DISPLAY), monthly: pick(["month", "week", "rookie-month"]) };
}

export function honorCount(honors: Honor[], key: string): number {
  return honors.find((honor) => honor.key === key)?.count ?? 0;
}

export function awardSeasons(awards: Award[]): string[] {
  return awards
    .filter((award) => !/olympic|hall of fame/i.test(award.description ?? ""))
    .map((award) => award.season?.trim() ?? "")
    .filter(isSeason);
}
