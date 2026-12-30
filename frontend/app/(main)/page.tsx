import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";

import AskIcon from "@/components/ask/AskIcon";
import FreshnessLine from "@/components/games/FreshnessLine";
import { GameGrid, GameGridSkeleton, TipOffList } from "@/components/games/GameTile";
import SlateTitle, { SlateDate } from "@/components/games/SlateTitle";
import Hero from "@/components/home/Hero";
import SeasonRecap from "@/components/home/SeasonRecap";
import Headlines from "@/components/news/Headlines";
import LeaderBoards from "@/components/players/LeaderBoards";
import MyTeam from "@/components/teams/MyTeam";
import StandingsTable, { byConference } from "@/components/teams/StandingsTable";
import Link from "@/components/ui/Link";
import Section, { Note } from "@/components/ui/Section";
import WakingUp, { RetryQuietly } from "@/components/ui/WakingUp";
import VideoGrid from "@/components/videos/VideoGrid";
import { assistantEnabled } from "@/lib/assistant/config";
import { formatDate } from "@/lib/dates";
import { hasScores, type Slate } from "@/lib/games";
import { qualifierNote } from "@/lib/leaders";
import { nbaStories } from "@/lib/news";
import { currentSeason, getLeaders, getNews, getRecentSlates, getStandings, getVideos, LEADER_STATS } from "@/lib/queries";
import { askHref } from "@/lib/searchIntent";
import { resolveSeasonalMode } from "@/lib/seasonMode";
import { slateDay } from "@/lib/slateNames";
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

async function Scoreboard() {
  const [loaded, standings] = await Promise.all([getCurrentSlates(), getStandings(currentSeason())]);
  if (loaded.state === "down") {
    return (
      <Section title="NBA scores">
        <WakingUp what="scores" retryAfter={loaded.retryAfter} />
      </Section>
    );
  }

  const { current, now, today, slates, freshness } = loaded;
  return (
    <div className="space-y-10">
      <Section
        title={current ? <SlateTitle slate={slateDay(current)} now={now} /> : "NBA scores"}
        aside={<FreshnessLine freshness={freshness} />}
      >
        {current ? <GameGrid games={current.games} /> : <Note>No results yet this season.</Note>}
        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-3">
          <Link href="/scores" className="button">Show more games</Link>
          {current && assistantEnabled() ? (
            <Suspense fallback={null}>
              <AskWhoPlayedBest slate={current} />
            </Suspense>
          ) : null}
        </div>
      </Section>
      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <OtherGames slates={loaded} />
        <Section title="Your team">
          <MyTeam briefs={buildTeamBriefs(dataOr(standings, []), slates, today)} />
        </Section>
      </div>
    </div>
  );
}

// The final scores come in hours before the players' lines, and without all of those the
// answer would be wrong or missing.
async function AskWhoPlayedBest({ slate }: { slate: Slate }) {
  const played = slate.games.filter((game) => game.phase === "final");
  if (!played.length) return null;
  const { slates } = dataOr(await getRecentSlates(), { slates: [] });
  const withPlayers = new Set(slates.find(({ date }) => date === slate.date)?.games.map(({ id }) => id));
  if (!played.every(({ id }) => withPlayers.has(id))) return null;
  return (
    <Link href={askHref(`Who had the best game on ${formatDate(slate.date, "monthDay")}?`)} className="link tap inline-flex items-center gap-1.5 text-sm">
      <AskIcon className="size-4.5" />
      Ask AI who played best
    </Link>
  );
}

// What comes next. Once the games above are the ones still to be played, their schedule is
// already on the page, and the games before them take this place instead.
function OtherGames({ slates: { current, next, previous, now, scheduleLoaded } }: { slates: CurrentSlates }) {
  const other = current && !hasScores(current) && previous ? previous : next;
  if (!other) {
    return (
      <Section title="Next games">
        <Note>{scheduleLoaded ? "No games in the coming days." : "The schedule for the coming days isn’t available yet."}</Note>
      </Section>
    );
  }
  const day = slateDay(other);
  const otherwise = other === next ? "Next games" : hasScores(other) ? "Latest scores" : "Earlier games";
  return (
    <Section title={<SlateTitle slate={day} now={now} otherwise={otherwise} />} aside={<SlateDate slate={day} now={now} />}>
      <TipOffList games={other.games} />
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
