import { dayIn, formatDate, hourIn, relativeDay } from "@/lib/dates";
import { firstAndLastTipOff, hasScores, type Slate } from "@/lib/games";

// What to call a day of games. "Tonight" depends on where the visitor is, so this runs in the
// browser too, and gets no more than it needs.
export type SlateDay = {
  // The league's own date, in New York.
  date: string;
  // The first and last tip-off, when they are known.
  first: string | null;
  last: string | null;
  hasScores: boolean;
};

export function slateDay(slate: Slate): SlateDay {
  const [first, last] = firstAndLastTipOff(slate)?.map((time) => time.toISOString()) ?? [];
  return { date: slate.date, first: first ?? null, last: last ?? null, hasScores: hasScores(slate) };
}

// A night of basketball ends at five in the morning, not at midnight.
const NIGHT_ENDS = 5;
const NIGHT_STARTS = 17;
const nightOf = (moment: Date, timeZone?: string) => dayIn(new Date(moment.getTime() - NIGHT_ENDS * 3_600_000), timeZone);
const isNight = (moment: Date, timeZone?: string) => {
  const hour = hourIn(moment, timeZone);
  return hour >= NIGHT_STARTS || hour < NIGHT_ENDS;
};

// Far from New York the games of one date can fall on two days. Before they start, the first
// one says when to watch. After that, the last one says how recent the scores are.
function decidingGame({ first, last, hasScores: isScored }: SlateDay, now: Date) {
  const hasStarted = isScored || (first !== null && new Date(first) <= now);
  const start = hasStarted ? last : first;
  return { hasStarted, tipOff: start === null ? null : new Date(start) };
}

export function slateDate(slate: SlateDay, now: Date, timeZone?: string): string {
  const { tipOff } = decidingGame(slate, now);
  return formatDate(tipOff ? nightOf(tipOff, timeZone) : slate.date, "weekdayShort");
}

// `otherwise` replaces the title with a date in it, for a place that shows the date itself.
export function slateTitle(slate: SlateDay, now: Date, timeZone?: string, otherwise?: string): string {
  const { hasStarted, tipOff } = decidingGame(slate, now);
  const noun = slate.hasScores ? "scores" : "games";
  const calendarDay = dayIn(now, timeZone);
  const isPastMidnight = calendarDay !== nightOf(now, timeZone);
  // Past midnight, games that were on belong to the night that is ending. Games to come are
  // on the new day, as a calendar beside them would say.
  const day = tipOff ? nightOf(tipOff, timeZone) : slate.date;
  switch (relativeDay(day, hasStarted ? nightOf(now, timeZone) : calendarDay)) {
    case "today": {
      const isTonight = hasStarted
        ? isPastMidnight || (isNight(now, timeZone) && tipOff !== null && isNight(tipOff, timeZone))
        : !isPastMidnight && tipOff !== null && isNight(tipOff, timeZone);
      return `${isTonight ? "Tonight’s" : "Today’s"} ${noun}`;
    }
    case "yesterday":
      // It is past midnight, and a game that has not started is on before the morning.
      if (!hasStarted && tipOff) return `Tonight’s ${noun}`;
      return `${tipOff && !isNight(tipOff, timeZone) ? "Yesterday’s" : "Last night’s"} ${noun}`;
    case "tomorrow":
      return `Tomorrow’s ${noun}`;
    default:
      return otherwise ?? `${slate.hasScores ? "Scores from" : "Games on"} ${slateDate(slate, now, timeZone)}`;
  }
}
