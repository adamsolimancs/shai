import type { Metadata } from "next";
import { Suspense } from "react";

import StandingsTable, { byConference } from "@/components/teams/StandingsTable";
import TeamStatsTable from "@/components/teams/TeamStatsTable";
import QuerySelect from "@/components/ui/QuerySelect";
import Section, { Note } from "@/components/ui/Section";
import WakingUp, { RetryQuietly } from "@/components/ui/WakingUp";
import { currentSeason, getStandings, getTeamStats } from "@/lib/queries";
import { pickSeason, seasonStartYear, seasonsThrough } from "@/lib/seasons";
import { dataOr } from "@/lib/statsCache";

type TeamsProps = { searchParams: Promise<{ season?: string | string[] }> };

export async function generateMetadata({ searchParams }: TeamsProps): Promise<Metadata> {
  const current = currentSeason();
  const season = pickSeason((await searchParams).season, current);
  const url = season === current ? "/teams" : `/teams?season=${season}`;
  return {
    title: season === current ? "NBA standings and teams" : `${season} NBA standings`,
    description: `Conference standings and team stats for the ${season} NBA season.`,
    alternates: { canonical: url },
    openGraph: { url },
  };
}

// The play-in tournament, and the seed 6 and 10 lines that go with it, began in 2020-21.
const hasPlayIn = (season: string) => seasonStartYear(season) >= 2020;

export default async function TeamsPage({ searchParams }: TeamsProps) {
  const current = currentSeason();
  const season = pickSeason((await searchParams).season, current);
  return (
    <>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-3xl font-extrabold">Standings</h1>
        <QuerySelect
          label="Season"
          name="season"
          value={season}
          fallback={current}
          options={seasonsThrough(current).map((value) => ({ value, label: value }))}
        />
      </div>
      <Suspense key={season} fallback={<StandingsSkeleton />}>
        <Season season={season} />
      </Suspense>
    </>
  );
}

async function Season({ season }: { season: string }) {
  const [standings, stats] = await Promise.all([getStandings(season), getTeamStats(season)]);
  if (standings.state === "down") return <WakingUp what="the standings" retryAfter={standings.retryAfter} />;
  const rows = dataOr(standings, []);
  const teamStats = dataOr(stats, []);
  const playIn = hasPlayIn(season);
  const linkSeason = season === currentSeason() ? undefined : season;
  return (
    <div className="space-y-12">
      {rows.length ? (
        <div>
          <div className="grid gap-8 xl:grid-cols-2">
            <StandingsTable title="Eastern Conference" rows={byConference(rows, "East")} season={linkSeason} showCutoffs={playIn} />
            <StandingsTable title="Western Conference" rows={byConference(rows, "West")} season={linkSeason} showCutoffs={playIn} />
          </div>
          {playIn ? (
            <p className="mt-3 text-sm text-muted">The heavier lines mark the top six, who go straight to the playoffs, and the top ten, who reach at least the play-in.</p>
          ) : null}
        </div>
      ) : (
        <Note>Standings for {season} aren’t available yet.</Note>
      )}
      {teamStats.length ? (
        <Section title="Team stats" aside="Per game">
          <TeamStatsTable rows={teamStats} season={linkSeason} />
        </Section>
      ) : null}
      {stats.state === "down" ? <RetryQuietly retryAfter={stats.retryAfter} /> : null}
    </div>
  );
}

function StandingsSkeleton() {
  return (
    <div className="grid gap-8 xl:grid-cols-2" role="status" aria-label="Loading standings">
      <div className="skeleton h-[36.5rem] rounded-lg" />
      <div className="skeleton h-[36.5rem] rounded-lg" />
    </div>
  );
}
