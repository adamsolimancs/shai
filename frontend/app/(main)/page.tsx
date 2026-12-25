import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";

import FreshnessLine from "@/components/games/FreshnessLine";
import { GameGrid, GameGridSkeleton, TipOffList } from "@/components/games/GameTile";
import Hero from "@/components/home/Hero";
import SeasonRecap from "@/components/home/SeasonRecap";
import Headlines from "@/components/news/Headlines";
import LeaderBoards from "@/components/players/LeaderBoards";
import MyTeam from "@/components/teams/MyTeam";
import StandingsTable, { byConference } from "@/components/teams/StandingsTable";
import Section, { Note } from "@/components/ui/Section";
import WakingUp, { RetryQuietly } from "@/components/ui/WakingUp";
import VideoGrid from "@/components/videos/VideoGrid";
import { formatDate, relativeDay } from "@/lib/dates";
import { nextSlate } from "@/lib/games";
import { qualifierNote } from "@/lib/leaders";
import { nbaStories } from "@/lib/news";
import { currentSeason, getLeaders, getNews, getStandings, getVideos, LEADER_STATS } from "@/lib/queries";
import { resolveSeasonalMode } from "@/lib/seasonMode";
import { getCurrentSlates, type CurrentSlates } from "@/lib/slates";
import { dataOr, longestWait } from "@/lib/statsCache";
import { buildTeamBriefs } from "@/lib/teamBriefs";
import { videoCards } from "@/lib/videos";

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
    <div className="space-y-14">
      {/* The scores belong to the search box above them, so they sit closer than the sections do. */}
      <div>
        <Hero />
        <Suspense fallback={<TopSkeleton />}>{mode === "offseason" ? <SeasonRecap /> : <Scoreboard />}</Suspense>
      </div>
      {mode === "offseason" ? null : (
        <Suspense fallback={<BlockSkeleton title="League leaders" className="h-64" />}>
          <Leaders />
        </Suspense>
      )}
      {/* Each half loads by itself, and takes the whole width when the other has nothing. */}
      <div className="grid gap-x-12 gap-y-14 empty:hidden lg:grid-cols-2">
        <Suspense fallback={<BlockSkeleton title="Headlines" className="h-96" />}>
          <News />
        </Suspense>
        <Suspense fallback={<BlockSkeleton title="Videos" className="h-96" />}>
          <Videos />
        </Suspense>
      </div>
      <Suspense fallback={<BlockSkeleton title="Standings" className="h-[34rem]" />}>
        <Standings />
      </Suspense>
    </div>
  );
}

const headingFor = (date: string, today: string) =>
  relativeDay(date, today) === "yesterday" ? "Last night’s scores" : `Scores from ${formatDate(date, "weekdayShort")}`;

async function Scoreboard() {
  const [current, standings] = await Promise.all([getCurrentSlates(), getStandings(currentSeason())]);
  if (current.state === "down") {
    return (
      <Section title="NBA scores">
        <WakingUp what="scores" retryAfter={current.retryAfter} />
      </Section>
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
      <Section
        title={latest ? headingFor(latest.date, today) : "NBA scores"}
        aside={<FreshnessLine freshness={freshness} />}
        link={{ href: "/scores", label: "All scores" }}
      >
        {latest ? <GameGrid games={latest.games} /> : <Note>No results yet this season.</Note>}
        {previous ? (
          <div className="max-sm:hidden">
            <h3 className="mb-2.5 mt-6">{formatDate(previous.date)}</h3>
            <GameGrid games={previous.games} />
          </div>
        ) : null}
      </Section>
      <div className="grid content-start gap-x-10 gap-y-10 sm:max-lg:grid-cols-2">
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
          <h3 className="mb-2 mt-5 text-sm">Next up, {formatDate(next.date)}</h3>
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
    <Section title="Headlines" link={{ href: "/news", label: "All news" }} className="lg:only:col-span-2">
      <Headlines articles={articles.slice(0, 7)} />
    </Section>
  );
}

async function Videos() {
  const videos = videoCards(dataOr(await getVideos(), [])).slice(0, 4);
  if (!videos.length) return null;
  return (
    <Section title="Videos" link={{ href: "/videos", label: "All videos" }} className="lg:only:col-span-2">
      <VideoGrid videos={videos} />
    </Section>
  );
}

function TopSkeleton() {
  return (
    <div className="space-y-4">
      <div className="skeleton h-7 w-80 max-w-full" />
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
