import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import DateNav from "@/components/games/DateNav";
import FreshnessLine from "@/components/games/FreshnessLine";
import { GameGrid, GameGridSkeleton } from "@/components/games/GameTile";
import Link from "@/components/ui/Link";
import { Note } from "@/components/ui/Section";
import WakingUp from "@/components/ui/WakingUp";
import { easternDate, formatDate, relativeDay, weekOf } from "@/lib/dates";
import { groupByDate, nextSlate, type Slate } from "@/lib/games";
import { currentSeason, getWeekGames } from "@/lib/queries";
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

// No date in the URL: today's games, then the latest finished day.
async function CurrentScores() {
  const current = await getCurrentSlates();
  const today = easternDate();
  if (current.state === "down") {
    return (
      <>
        <Heading title="Scores" />
        <WakingUp what="scores" retryAfter={current.retryAfter} />
      </>
    );
  }
  const { slates, latest, freshness, scheduleLoaded } = current;
  const todaysGames = slates.find((slate) => slate.date === today)?.games ?? [];
  const next = nextSlate(slates, today);
  return (
    <>
      <Heading title="Scores">
        <FreshnessLine freshness={freshness} />
      </Heading>
      <DateNav date={today} selected={null} today={today} counts={counts(slates)} complete={scheduleLoaded} />
      <div className="space-y-10">
        <Day heading="Today" date={today}>
          {todaysGames.length ? (
            <GameGrid games={todaysGames} />
          ) : (
            <Note>{scheduleLoaded ? "No games today." : "The schedule for the coming days isn’t available yet."}</Note>
          )}
        </Day>
        {!todaysGames.length && next ? (
          <Day heading="Next games" date={next.date}>
            <GameGrid games={next.games} />
          </Day>
        ) : null}
        {latest && latest.date !== today ? (
          <Day heading={relativeDay(latest.date, today) === "yesterday" ? "Last night" : "Latest results"} date={latest.date}>
            <GameGrid games={latest.games} />
          </Day>
        ) : null}
        {!latest ? <Note>No results yet this season.</Note> : null}
      </div>
    </>
  );
}

async function OneDay({ date }: { date: string }) {
  const today = easternDate();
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
        <DateNav date={date} selected={date} today={today} counts={{}} complete={false} />
        <WakingUp what="scores" retryAfter={loaded.state === "down" ? loaded.retryAfter : undefined} />
      </>
    );
  }
  const slates = "slates" in loaded ? loaded.slates : groupByDate(loaded.data, today);
  const games = slates.find((slate) => slate.date === date)?.games ?? [];
  // With nothing at all around this day, do not claim the league had the day off.
  const known = slates.some((slate) => (date >= today ? slate.date > today : slate.date >= week[0]));
  return (
    <>
      <Heading title={title} />
      <DateNav date={date} selected={date} today={today} counts={counts(slates)} complete={known} />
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
      <h1 className="text-2xl font-extrabold sm:text-3xl">{title}</h1>
      {children}
    </div>
  );
}

function Day({ heading, date, children }: { heading: string; date: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={`day-${date}`}>
      <h2 id={`day-${date}`} className="mb-3 flex flex-wrap items-baseline gap-x-3 text-xl font-bold">
        {heading}
        <span className="text-sm font-normal text-muted [font-stretch:100%]">{formatDate(date)}</span>
      </h2>
      {children}
    </section>
  );
}

function ScoresSkeleton() {
  return (
    <div>
      <div className="skeleton mb-5 h-9 w-72 max-w-full" />
      <div className="skeleton mb-8 h-[4.25rem] rounded-lg" />
      <GameGridSkeleton count={8} />
    </div>
  );
}

