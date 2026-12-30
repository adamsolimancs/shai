import { dayIn, formatDate, hourIn, nightOf, relativeDay } from "@/lib/dates";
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

const NIGHT_STARTS = 17;
const isPastMidnight = (moment: Date, timeZone?: string) => dayIn(moment, timeZone) !== nightOf(moment, timeZone);
const isNight = (moment: Date, timeZone?: string) => isPastMidnight(moment, timeZone) || hourIn(moment, timeZone) >= NIGHT_STARTS;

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
  const isLate = isPastMidnight(now, timeZone);
  const wasByDay = tipOff !== null && !isNight(tipOff, timeZone);
  // Past midnight, the evening's games belong to the night that is ending. Afternoon games were
  // on yesterday, and games to come are on the new day, as a calendar beside them would say.
  const today = hasStarted && !wasByDay ? nightOf(now, timeZone) : dayIn(now, timeZone);
  switch (relativeDay(tipOff ? nightOf(tipOff, timeZone) : slate.date, today)) {
    case "today": {
      // Without a time, only the hour can tell that it was in the evening.
      const isTonight = hasStarted ? (tipOff ? !wasByDay && isNight(now, timeZone) : isLate) : tipOff !== null && !wasByDay && !isLate;
      return `${isTonight ? "Tonight’s" : "Today’s"} ${noun}`;
    }
    case "yesterday":
      // It is past midnight, and a game that has not started is on before the morning.
      if (!hasStarted && tipOff) return `Tonight’s ${noun}`;
      return `${wasByDay ? "Yesterday’s" : "Last night’s"} ${noun}`;
    case "tomorrow":
      return `Tomorrow’s ${noun}`;
    default:
      return otherwise ?? `${slate.hasScores ? "Scores from" : "Games on"} ${slateDate(slate, now, timeZone)}`;
  }
}
