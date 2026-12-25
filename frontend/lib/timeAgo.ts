import { easternDate, formatDate } from "@/lib/dates";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const count = (value: number, unit: string) => `${value} ${unit}${value === 1 ? "" : "s"} ago`;

// "3 hours ago" for the last week, then a date. Empty when the feed gave no usable time.
export function timeAgo(published: string | null | undefined, now = Date.now()): string {
  const at = published ? Date.parse(published) : NaN;
  if (Number.isNaN(at)) return "";
  const age = now - at;
  if (age < MINUTE) return "Just now";
  if (age < HOUR) return count(Math.floor(age / MINUTE), "minute");
  if (age < DAY) return count(Math.floor(age / HOUR), "hour");
  if (age < 7 * DAY) return count(Math.floor(age / DAY), "day");
  return formatDate(easternDate(new Date(at)), "short");
}
