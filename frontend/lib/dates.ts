// The NBA schedules by Eastern calendar day, so a "date" here is always a plain
// YYYY-MM-DD string in New York time. Never build a Date from one without UTC:
// new Date("2026-12-21") is midnight UTC, which prints as Dec 20 in the Americas.
export const LEAGUE_TIME_ZONE = "America/New_York";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

const easternDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: LEAGUE_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function easternDate(value: Date = new Date()): string {
  return easternDay.format(value);
}

// The day and hour it is somewhere. Without a time zone, where this code runs, which in a
// browser is where the visitor is.
export const dayIn = (value: Date, timeZone?: string): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(value);

export const hourIn = (value: Date, timeZone?: string): number =>
  Number(new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hourCycle: "h23" }).format(value));

export const easternHour = (value: Date = new Date()): number => hourIn(value, LEAGUE_TIME_ZONE);

// A night of basketball ends at five in the morning, not at midnight.
const NIGHT_ENDS = 5;
export const nightOf = (moment: Date, timeZone?: string): string => dayIn(new Date(moment.getTime() - NIGHT_ENDS * 3_600_000), timeZone);

// The league's date for the games a visitor has "today". That is the date where they are,
// except in Asia and Oceania, where an evening in New York is already the next morning.
export function leagueToday(now: Date, timeZone?: string): string {
  const day = dayIn(now, timeZone);
  const evening = new Date(`${day}T23:30:00Z`);
  return nightOf(evening, timeZone) === day ? day : addDays(day, -1);
}

// The same for "tonight", which past midnight is still the night that is ending.
export const leagueTonight = (now: Date, timeZone?: string): string => leagueToday(new Date(now.getTime() - NIGHT_ENDS * 3_600_000), timeZone);

// When a game starts, or null when that is not known. Some sources send a midnight
// placeholder. A real tip-off falls on the game's own day.
export function tipOff(start: string | null | undefined, date: string): Date | null {
  const moment = new Date(start ?? "");
  return !Number.isNaN(moment.getTime()) && easternDate(moment) === date ? moment : null;
}

export function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

// Sunday to Saturday, the way US schedules print a week.
export function weekOf(date: string): string[] {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const sunday = addDays(date, -weekday);
  return Array.from({ length: 7 }, (_, index) => addDays(sunday, index));
}

const formatters = {
  long: { weekday: "long", month: "long", day: "numeric" },
  full: { weekday: "long", month: "long", day: "numeric", year: "numeric" },
  medium: { month: "short", day: "numeric", year: "numeric" },
  short: { month: "short", day: "numeric" },
  weekday: { weekday: "short" },
  weekdayShort: { weekday: "short", month: "short", day: "numeric" },
  day: { day: "numeric" },
  monthDay: { month: "long", day: "numeric" },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;

export type DateStyle = keyof typeof formatters;

export function formatDate(date: string, style: DateStyle = "long"): string {
  const day = date.slice(0, 10);
  if (!isIsoDate(day)) return "";
  return new Intl.DateTimeFormat("en-US", { ...formatters[style], timeZone: "UTC" }).format(
    new Date(`${day}T00:00:00Z`),
  );
}

// "Last night" and "Tonight" only when they are literally true.
export function relativeDay(date: string, today: string): "yesterday" | "today" | "tomorrow" | null {
  const distance = daysBetween(today, date);
  if (distance === 0) return "today";
  if (distance === -1) return "yesterday";
  if (distance === 1) return "tomorrow";
  return null;
}
