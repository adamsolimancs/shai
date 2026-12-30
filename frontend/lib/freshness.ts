import { daysBetween, formatDate } from "@/lib/dates";
import { latestResults, overdueGames, type Slate } from "@/lib/games";

export type Freshness = {
  text: string;
  // Set only when results are genuinely late, never because one table has an old timestamp.
  late: boolean;
};

const LONGEST_BREAK_DAYS = 8; // The All-Star break is the longest regular gap.

// `today` and `hour` are New York time.
export function describeFreshness(slates: Slate[], today: string, hour: number, inSeason: boolean): Freshness {
  const through = latestResults(slates)?.date;
  if (!through) return { text: "", late: false };

  const overdue = overdueGames(slates, today, hour);
  const gap = daysBetween(through, today);
  const scheduleLoaded = slates.some((slate) => slate.date >= today);
  // Without a schedule we cannot know whether a game was due, so allow a full break.
  const late = overdue > 0 || (inSeason && !scheduleLoaded && gap > LONGEST_BREAK_DAYS);

  const date = formatDate(through, "weekdayShort");
  if (late) return { late, text: `Results are running behind. The latest we have are from ${date}.` };
  // "Through" a day would say that all of its scores are in, and that nothing has been on since.
  const isWaiting = slates.some((slate) => slate.date >= through && slate.games.some((game) => game.phase === "awaiting"));
  return { late, text: isWaiting ? "Final scores arrive every morning." : `Results through ${date}. Updated every morning.` };
}
