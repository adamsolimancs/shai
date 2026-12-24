import Link from "next/link";

import DatePicker from "@/components/games/DatePicker";
import { addDays, formatDate, weekOf } from "@/lib/dates";
import { cn } from "@/lib/utils";

type DateNavProps = {
  // The day the week is built around.
  date: string;
  // The day being shown, or null on the plain /scores page.
  selected: string | null;
  today: string;
  // Games per day.
  counts: Record<string, number>;
  // Whether a day with no entry really has no games.
  complete: boolean;
};

const hrefFor = (date: string) => `/scores?date=${date}`;

function Arrow({ direction }: { direction: "left" | "right" }) {
  return (
    <svg viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={direction === "left" ? "M10 3 5 8l5 5" : "m6 3 5 5-5 5"} />
    </svg>
  );
}

export default function DateNav({ date, selected, today, counts, complete }: DateNavProps) {
  const step = selected ?? today;
  const arrow = "button size-11 shrink-0 px-0";
  return (
    <nav aria-label="Choose a day" className="mb-8 flex flex-wrap items-center gap-2">
      <Link href={hrefFor(addDays(step, -1))} className={arrow} aria-label="Previous day" prefetch={false}>
        <Arrow direction="left" />
      </Link>
      <ol className="order-last grid w-full grid-cols-7 overflow-hidden rounded-lg border border-line bg-surface sm:order-none sm:w-auto sm:flex-1">
        {weekOf(date).map((day) => {
          const count = counts[day] ?? 0;
          const label = count ? `${count} ${count === 1 ? "game" : "games"}` : complete && day <= addDays(today, 7) ? "None" : "";
          return (
            <li key={day} className="border-l border-line first:border-l-0">
              <Link
                href={hrefFor(day)}
                prefetch={false}
                aria-current={day === selected ? "date" : undefined}
                aria-label={`${formatDate(day)}${day === today ? ", today" : ""}${label ? `, ${count ? label : "no games"}` : ""}`}
                className="flex h-16 flex-col items-center justify-center text-sm leading-tight hover:bg-highlight focus-visible:-outline-offset-2 aria-[current]:bg-primary aria-[current]:text-on-primary"
              >
                <span className="text-center font-semibold">
                  <span className="max-sm:block max-sm:text-xs max-sm:font-normal">{formatDate(day, "weekday")}</span>{" "}
                  <span className={cn(day === today && "underline decoration-2 underline-offset-4")}>{formatDate(day, "day")}</span>
                </span>
                <span className="min-h-4 text-xs sm:mt-1">
                  <span className="max-sm:hidden">{label}</span>
                  <span className="sm:hidden">{count || ""}</span>
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
      <Link href={hrefFor(addDays(step, 1))} className={arrow} aria-label="Next day" prefetch={false}>
        <Arrow direction="right" />
      </Link>
      <DatePicker value={step} />
      {selected && selected !== today ? (
        <Link href="/scores" className="button h-11 max-sm:ml-auto">Today</Link>
      ) : null}
    </nav>
  );
}
