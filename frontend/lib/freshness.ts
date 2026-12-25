import { daysBetween, formatDate, relativeDay } from "@/lib/dates";
import { latestFinishedSlate, overdueGames, type Slate } from "@/lib/games";

export type Freshness = {
  through: string | null;
  text: string;
  // Set only when results are genuinely late, never because one table has an old timestamp.
  late: boolean;
};

const LONGEST_BREAK_DAYS = 8; // The All-Star break is the longest regular gap.

// `today` and `hour` are New York time.
export function describeFreshness(slates: Slate[], today: string, hour: number, inSeason: boolean): Freshness {
  const through = latestFinishedSlate(slates, today)?.date ?? null;
  if (!through) return { through: null, text: "", late: false };

  const overdue = overdueGames(slates, today, hour);
  const gap = daysBetween(through, today);
  const scheduleLoaded = slates.some((slate) => slate.date >= today);
  // Without a schedule we cannot know whether a game was due, so allow a full break.
  const late = overdue > 0 || (inSeason && !scheduleLoaded && gap > LONGEST_BREAK_DAYS);

  const when = relativeDay(through, today) === "yesterday" ? "last night" : formatDate(through, "weekdayShort");
  return {
    through,
    late,
    text: late
      ? `Results are running behind. The latest we have are from ${formatDate(through, "weekdayShort")}.`
      : `Results through ${when}. Updated every morning.`,
  };
}
