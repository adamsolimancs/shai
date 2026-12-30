import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import DateNav from "@/components/games/DateNav";
import FreshnessLine from "@/components/games/FreshnessLine";
import { GameGrid, GameGridSkeleton } from "@/components/games/GameTile";
import SlateTitle from "@/components/games/SlateTitle";
import Link from "@/components/ui/Link";
import Section, { Note } from "@/components/ui/Section";
import WakingUp from "@/components/ui/WakingUp";
import { addDays, easternDate, formatDate, weekOf } from "@/lib/dates";
import { groupByDate, hasScores, type Slate } from "@/lib/games";
import { currentSeason, getWeekGames, SLATE_DAYS } from "@/lib/queries";
import { slateDay } from "@/lib/slateNames";
import { getCurrentSlates } from "@/lib/slates";
import { isGameDate } from "@/lib/validate";

type ScoresProps = { searchParams: Promise<{ date?: string | string[] }> };

export async function generateMetadata({ searchParams }: ScoresProps): Promise<Metadata> {
  const { date } = await searchParams;
  const valid = isGameDate(date, currentSeason());
  return {
    title: valid ? `NBA scores for ${formatDate(date, "medium")}` : "NBA scores",
    description: "NBA scores and schedules by day, with a box score for every finished game.",
    alternates: { canonical: valid ? `/scores?date=${date}` : "/scores" },
  };
}

export default async function ScoresPage({ searchParams }: ScoresProps) {
  const { date } = await searchParams;
  if (date !== undefined && !isGameDate(date, currentSeason())) redirect("/scores");
  return (
    <Suspense key={date ?? "current"} fallback={<ScoresSkeleton />}>
      {date ? <OneDay date={date} /> : <CurrentScores />}
    </Suspense>
  );
}

// Keeps a quiet day, like the All-Star break, from being a dead end.
function NearestDays({ slates, date }: { slates: Slate[]; date: string }) {
  const nearest = [
    { label: "Previous games", slate: slates.findLast((slate) => slate.date < date) },
    { label: "Next games", slate: slates.find((slate) => slate.date > date) },
  ];
  return nearest.map(({ label, slate }) =>
    slate ? (
      <span key={label} className="mt-1 block">
        {label}: <Link href={`/scores?date=${slate.date}`} className="link">{formatDate(slate.date, "full")}</Link>
      </span>
    ) : null,
  );
}

const counts = (slates: Slate[]) => Object.fromEntries(slates.map((slate) => [slate.date, slate.games.length]));

// No later schedule is loaded than this.
const scheduleEnd = (today: string) => addDays(today, SLATE_DAYS);

// No date in the URL: the games on show, then the next ones and the ones before them.
async function CurrentScores() {
  const loaded = await getCurrentSlates();
  if (loaded.state === "down") {
    return (
      <>
        <Heading title="Scores" />
        <WakingUp what="scores" retryAfter={loaded.retryAfter} />
      </>
    );
  }
  const { slates, current, next, previous, now, today, freshness, scheduleLoaded } = loaded;
  return (
    <>
      <Heading title="Scores">
        <FreshnessLine freshness={freshness} />
      </Heading>
      <DateNav now={now} selected={null} counts={counts(slates)} completeThrough={scheduleLoaded ? scheduleEnd(today) : null} />
      <div className="space-y-10">
        {current ? <Day slate={current} now={now} otherwise="Latest scores" /> : <Note>No results yet this season.</Note>}
        {next ? <Day slate={next} now={now} otherwise="Next games" /> : null}
        {scheduleLoaded ? null : <Note>The schedule for the coming days isn’t available yet.</Note>}
        {previous ? <Day slate={previous} now={now} otherwise={hasScores(previous) ? "Earlier scores" : "Earlier games"} /> : null}
      </div>
    </>
  );
}

async function OneDay({ date }: { date: string }) {
  const now = new Date();
  const today = easternDate(now);
  const title = formatDate(date, "full");
  // This week is already in the rolling slate, which can answer while the backend sleeps.
  const week = weekOf(date);
  const isThisWeek = week.includes(today);
  const current = isThisWeek ? await getCurrentSlates() : null;
  const loaded = current ?? (await getWeekGames(date));
  if (loaded.state !== "ok") {
    return (
      <>
        <Heading title={title} />
        <DateNav now={now.toISOString()} selected={date} counts={{}} completeThrough={null} />
        <WakingUp what="scores" retryAfter={loaded.state === "down" ? loaded.retryAfter : undefined} />
      </>
    );
  }
  const slates = "slates" in loaded ? loaded.slates : groupByDate(loaded.data);
  const games = slates.find((slate) => slate.date === date)?.games ?? [];
  // With nothing at all around this day, do not claim the league had the day off.
  const known = slates.some((slate) => (date >= today ? slate.date > today : slate.date >= week[0]));
  return (
    <>
      <Heading title={title} />
      <DateNav now={now.toISOString()} selected={date} counts={counts(slates)} completeThrough={known ? scheduleEnd(today) : null} />
      {games.length ? (
        <GameGrid games={games} />
      ) : (
        <Note>
          {known
            ? "No regular season or playoff games on this day."
            : date >= today
              ? "The schedule for this day isn’t available yet."
              : "No games found for this week."}
          <NearestDays slates={slates} date={date} />
        </Note>
      )}
    </>
  );
}

function Heading({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="mb-5 space-y-1.5">
      <h1>{title}</h1>
      {children}
    </div>
  );
}

function Day({ slate, now, otherwise }: { slate: Slate; now: string; otherwise: string }) {
  return (
    <Section title={<SlateTitle slate={slateDay(slate)} now={now} otherwise={otherwise} />} aside={formatDate(slate.date)}>
      <GameGrid games={slate.games} />
    </Section>
  );
}

function ScoresSkeleton() {
  return (
    <div>
      <div className="skeleton mb-5 h-9 w-72 max-w-full" />
      <div className="skeleton mb-8 h-[4.25rem] rounded-xl" />
      <GameGridSkeleton count={8} />
    </div>
  );
}

