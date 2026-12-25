import { isIsoDate } from "@/lib/dates";
import { FIRST_SEASON, isSeason, seasonForGameDate, seasonStartYear } from "@/lib/seasons";

// Everything a visitor can put in a URL is checked here before it can reach the backend.

// Ids run from 2 (Byron Scott) through about 1.65 million for the newest draft class,
// growing by a few hundred a year. A few retired legends sit at 600,000,000 + n.
const MAX_PLAYER_ID = 2_500_000;
const LEGEND_IDS = [600_000_000, 600_100_000] as const;

export function parsePlayerId(value: string): number | null {
  if (!/^[1-9]\d{0,9}$/.test(value)) return null;
  const id = Number(value);
  return id <= MAX_PLAYER_ID || (id >= LEGEND_IDS[0] && id < LEGEND_IDS[1]) ? id : null;
}

export function isSupportedSeason(season: string, current: string): boolean {
  if (!isSeason(season)) return false;
  const year = seasonStartYear(season);
  return year >= seasonStartYear(FIRST_SEASON) && year <= seasonStartYear(current);
}

// "0022600422": 00, the competition (1-6), the season's two-digit start year, then a number.
export function isGameId(value: string, currentSeason: string): boolean {
  const match = value.match(/^00[1-6](\d{2})\d{5}$/);
  if (!match) return false;
  const short = Number(match[1]);
  const year = short >= 46 ? 1900 + short : 2000 + short;
  return year >= seasonStartYear(FIRST_SEASON) && year <= seasonStartYear(currentSeason);
}

export function isGameDate(value: unknown, currentSeason: string): value is string {
  return isIsoDate(value) && isSupportedSeason(seasonForGameDate(value), currentSeason);
}

// A name from a URL: letters, digits and dashes, no longer than any real player's.
export function isNameSlug(value: string): boolean {
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(value) && value.length >= 2 && value.length <= 60 && /[a-z]/.test(value);
}
