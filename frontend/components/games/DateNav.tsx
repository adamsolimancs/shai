"use client";

import DatePicker from "@/components/games/DatePicker";
import Link from "@/components/ui/Link";
import { addDays, formatDate, leagueToday, weekOf } from "@/lib/dates";
import { useVisitorsZone } from "@/lib/useVisitorsZone";

type DateNavProps = {
  // When the server put the page together. Which day is "today" depends on where the visitor is.
  now: string;
  // The day being shown, or null on the plain /scores page.
  selected: string | null;
  // Games per day.
  counts: Record<string, number>;
  // The last day of which it is known that having no entry means having no games.
  completeThrough: string | null;
};

const hrefFor = (date: string) => `/scores?date=${date}`;

function Arrow({ direction }: { direction: "left" | "right" }) {
  return (
    <svg viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={direction === "left" ? "M10 3 5 8l5 5" : "m6 3 5 5-5 5"} />
    </svg>
  );
}

export default function DateNav({ now, selected, counts, completeThrough }: DateNavProps) {
  const today = useVisitorsZone((timeZone) => leagueToday(new Date(now), timeZone));
  const step = selected ?? today;
  const arrow = "button size-11 shrink-0 px-0";
  return (
    <nav aria-label="Choose a day" className="mb-8 flex flex-wrap items-center gap-2">
      <Link href={hrefFor(addDays(step, -1))} className={arrow} aria-label="Previous day">
        <Arrow direction="left" />
      </Link>
      <ol className="order-last grid w-full grid-cols-7 overflow-hidden rounded-xl border border-line bg-surface sm:order-none sm:w-auto sm:flex-1">
        {weekOf(step).map((day) => {
          const count = counts[day] ?? 0;
          const label = count ? `${count} ${count === 1 ? "game" : "games"}` : completeThrough && day <= completeThrough ? "None" : "";
          return (
            <li key={day} className="border-l border-line first:border-l-0">
              <Link
                href={hrefFor(day)}
                aria-current={day === selected ? "date" : undefined}
                aria-label={`${formatDate(day)}${day === today ? ", today" : ""}${label ? `, ${count ? label : "no games"}` : ""}`}
                className="relative flex h-16 flex-col items-center justify-center text-sm leading-tight after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 hover:bg-highlight focus-visible:-outline-offset-2 aria-[current]:bg-sunken aria-[current]:after:bg-accent"
              >
                <span className="text-center font-medium">
                  <span className="max-sm:block max-sm:text-xs max-sm:font-normal">{day === today ? "Today" : formatDate(day, "weekday")}</span> {formatDate(day, "day")}
                </span>
                <span className="min-h-4 text-xs text-muted sm:mt-1">
                  <span className="max-sm:hidden">{label}</span>
                  <span className="sm:hidden">{count || ""}</span>
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
      <Link href={hrefFor(addDays(step, 1))} className={arrow} aria-label="Next day">
        <Arrow direction="right" />
      </Link>
      <DatePicker value={step} />
      {selected && selected !== today ? (
        <Link href="/scores" className="button h-11 max-sm:ml-auto">Today</Link>
      ) : null}
    </nav>
  );
}
