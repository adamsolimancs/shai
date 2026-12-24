export const FIRST_SEASON = "1996-97";

export function seasonLabel(startYear: number): string {
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
}

export function seasonStartYear(season: string): number {
  return Number(season.slice(0, 4));
}

export function seasonForDate(value: Date = new Date()): string {
  const year = value.getUTCFullYear();
  const month = value.getUTCMonth();
  return seasonLabel(month >= 9 ? year : year - 1);
}

// The 2019-20 Finals ran to October 11, 2020, past the usual October rollover.
export function seasonForGameDate(date: string): string {
  if (date >= "2020-10-01" && date <= "2020-10-11") return "2019-20";
  return seasonForDate(new Date(`${date}T00:00:00Z`));
}

export function isSeason(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}$/.test(value)) return false;
  return seasonLabel(seasonStartYear(value)) === value;
}

// Newest first, for season menus.
export function seasonsThrough(current: string, first = FIRST_SEASON): string[] {
  const seasons: string[] = [];
  for (let year = seasonStartYear(current); year >= seasonStartYear(first); year -= 1) {
    seasons.push(seasonLabel(year));
  }
  return seasons;
}

// A season from the URL, or the current one when it is missing or out of range.
export function pickSeason(value: string | string[] | undefined, current: string): string {
  const candidate = Array.isArray(value) ? value[0] : value;
  if (!isSeason(candidate)) return current;
  const year = seasonStartYear(candidate);
  return year >= seasonStartYear(FIRST_SEASON) && year <= seasonStartYear(current) ? candidate : current;
}

export type SeasonType = "Regular Season" | "Playoffs";

export function pickSeasonType(value: string | string[] | undefined): SeasonType {
  return (Array.isArray(value) ? value[0] : value) === "playoffs" ? "Playoffs" : "Regular Season";
}
