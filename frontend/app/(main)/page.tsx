import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";

import FreshnessLine from "@/components/games/FreshnessLine";
import { GameGrid, GameGridSkeleton, TipOffList } from "@/components/games/GameTile";
import SeasonRecap from "@/components/home/SeasonRecap";
import Headlines from "@/components/news/Headlines";
import LeaderBoards from "@/components/players/LeaderBoards";
import MyTeam from "@/components/teams/MyTeam";
import StandingsTable, { byConference } from "@/components/teams/StandingsTable";
import Link from "@/components/ui/Link";
import Section, { Note } from "@/components/ui/Section";
import WakingUp, { RetryQuietly } from "@/components/ui/WakingUp";
import { formatDate, relativeDay } from "@/lib/dates";
import { nextSlate } from "@/lib/games";
import { qualifierNote } from "@/lib/leaders";
import { nbaStories } from "@/lib/news";
import { currentSeason, getLeaders, getNews, getStandings, LEADER_STATS } from "@/lib/queries";
import { resolveSeasonalMode } from "@/lib/seasonMode";
import { getCurrentSlates, type CurrentSlates } from "@/lib/slates";
import { dataOr, longestWait } from "@/lib/statsCache";
import { buildTeamBriefs } from "@/lib/teamBriefs";

export const metadata: Metadata = { alternates: { canonical: "/" } };

type HomeProps = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function HomePage({ searchParams }: HomeProps) {
  // The page says "today" and "last night", so it is put together on every visit. A saved
  // copy would greet the first morning visitor with yesterday's. The numbers are cached.
  await connection();
  // `?offseason=1` previews the summer page during development. Production goes by the date.
  const preview = process.env.NODE_ENV === "production" ? undefined : (await searchParams).offseason;
  const mode = resolveSeasonalMode(new Date(), typeof preview === "string" ? preview : undefined);
  return (
    <div className="space-y-12">
      {mode === "offseason" ? (
        <Suspense fallback={<TopSkeleton />}>
          <SeasonRecap />
        </Suspense>
      ) : (
        <>
          <Suspense fallback={<TopSkeleton />}>
            <Scoreboard />
          </Suspense>
          <Suspense fallback={<BlockSkeleton title="League leaders" className="h-64" />}>
            <Leaders />
          </Suspense>
        </>
      )}
      <Suspense fallback={<BlockSkeleton title="Standings" className="h-[34rem]" />}>
        <Standings />
      </Suspense>
      <Suspense fallback={<BlockSkeleton title="Headlines" className="h-64" />}>
        <News />
      </Suspense>
    </div>
  );
}

const headingFor = (date: string, today: string) =>
  relativeDay(date, today) === "yesterday" ? "Last night’s scores" : `Scores from ${formatDate(date)}`;

async function Scoreboard() {
  const [current, standings] = await Promise.all([getCurrentSlates(), getStandings(currentSeason())]);
  if (current.state === "down") {
    return (
      <>
        <h1 className="mb-4 text-3xl font-extrabold">NBA scores</h1>
        <WakingUp what="scores" retryAfter={current.retryAfter} />
      </>
    );
  }

  const { latest, today, slates, freshness } = current;
  // A quiet night leaves room for the day before.
  const previous =
    latest && latest.games.length <= 6
      ? slates.findLast((slate) => slate.date < latest.date && slate.games.every((game) => game.phase === "final"))
      : undefined;
  return (
    <div className="grid gap-x-10 gap-y-10 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <section aria-labelledby="latest-scores">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
          <div className="space-y-1.5">
            <h1 id="latest-scores" className="text-2xl font-extrabold sm:text-3xl">
              {latest ? headingFor(latest.date, today) : "NBA scores"}
            </h1>
            <FreshnessLine freshness={freshness} />
          </div>
          <Link href="/scores" className="link text-sm font-semibold">All scores</Link>
        </div>
        {latest ? <GameGrid games={latest.games} /> : <Note>No results yet this season.</Note>}
        {previous ? (
          <div className="max-sm:hidden">
            <h2 className="mb-2.5 mt-6 font-bold">{formatDate(previous.date)}</h2>
            <GameGrid games={previous.games} />
          </div>
        ) : null}
      </section>
      <div className="grid content-start gap-x-10 gap-y-8 sm:max-lg:grid-cols-2">
        <Today current={current} />
        <Section title="Your team">
          <MyTeam briefs={buildTeamBriefs(dataOr(standings, []), slates, today)} />
        </Section>
      </div>
    </div>
  );
}

function Today({ current }: { current: CurrentSlates }) {
  const { today, slates, scheduleLoaded } = current;
  const games = slates.find((slate) => slate.date === today)?.games ?? [];
  const next = games.length ? null : nextSlate(slates, today);
  return (
    <Section title="Today" aside={formatDate(today, "weekdayShort")}>
      {games.length ? <TipOffList games={games} /> : <Note>{scheduleLoaded ? "No games today." : "The schedule for the coming days isn’t available yet."}</Note>}
      {next ? (
        <>
          <h3 className="mb-2 mt-4 text-sm font-bold [font-stretch:100%]">Next up, {formatDate(next.date)}</h3>
          <TipOffList games={next.games} />
        </>
      ) : null}
    </Section>
  );
}

async function Leaders() {
  const season = currentSeason();
  const results = await Promise.all(LEADER_STATS.map((stat) => getLeaders(stat, season, "Regular Season", 10)));
  const boards = LEADER_STATS.map((stat, index) => ({ stat, rows: dataOr(results[index], []) })).filter(
    (board) => board.rows.length,
  );
  const down = results.some((result) => result.state === "down");
  const note = qualifierNote(results);
  if (!boards.length && !down) return null;
  return (
    <Section title="League leaders" aside="Per game" link={{ href: "/players", label: "All leaders" }}>
      {boards.length ? <LeaderBoards boards={boards} size={5} /> : <Note>Leaders are still loading.</Note>}
      {note ? <p className="mt-4 text-sm text-muted">{note}</p> : null}
      {down ? <RetryQuietly retryAfter={longestWait(results)} /> : null}
    </Section>
  );
}

async function Standings() {
  const season = currentSeason();
  const standings = await getStandings(season);
  const rows = dataOr(standings, []);
  if (!rows.length && standings.state !== "down") return null;
  return (
    <Section title="Standings" aside={season} link={{ href: "/teams", label: "Full standings" }}>
      {rows.length ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <StandingsTable compact title="East" rows={byConference(rows, "East")} />
          <StandingsTable compact title="West" rows={byConference(rows, "West")} />
        </div>
      ) : (
        <Note>Standings are still loading.</Note>
      )}
      {standings.state === "down" ? <RetryQuietly retryAfter={standings.retryAfter} /> : null}
    </Section>
  );
}

async function News() {
  const articles = nbaStories(dataOr(await getNews(), []));
  if (!articles.length) return null;
  return (
    <Section title="Headlines" link={{ href: "/news", label: "All news" }}>
      <Headlines articles={articles.slice(0, 6)} />
    </Section>
  );
}

function TopSkeleton() {
  return (
    <div className="space-y-4">
      <div className="skeleton h-9 w-80 max-w-full" />
      <GameGridSkeleton count={8} />
    </div>
  );
}

function BlockSkeleton({ title, className }: { title: string; className: string }) {
  return (
    <Section title={title}>
      <div className={`skeleton ${className}`} />
    </Section>
  );
}
