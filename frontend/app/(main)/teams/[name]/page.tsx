import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { Fragment, Suspense } from "react";

import InTheNews from "@/components/news/InTheNews";
import RosterTable from "@/components/teams/RosterTable";
import { TeamGameList, TeamScheduleTable } from "@/components/teams/TeamGames";
import TeamHistory from "@/components/teams/TeamHistory";
import QuerySelect from "@/components/ui/QuerySelect";
import Section, { Note } from "@/components/ui/Section";
import ShowMore from "@/components/ui/ShowMore";
import TeamLogo from "@/components/ui/TeamLogo";
import WakingUp, { RetryQuietly } from "@/components/ui/WakingUp";
import { compactYears } from "@/lib/awards";
import { easternDate } from "@/lib/dates";
import { gamesBack, ordinal, plural, thousands } from "@/lib/format";
import { groupByDate, type GameView } from "@/lib/games";
import { storiesAboutTeam } from "@/lib/news";
import { currentSeason, getRoster, getStandings, getTeamDetails, getTeamGames, getTeamHistory } from "@/lib/queries";
import { pickSeason, seasonsThrough } from "@/lib/seasons";
import { dataOr, longestWait } from "@/lib/statsCache";
import { isCurrentIdentity, teamFromSlug, teamFullName, teamHref, teamNameFor, type Franchise } from "@/lib/teams";
import type { Standing } from "@/lib/types";
import { decodeSegment } from "@/lib/utils";
import { videosAboutTeam } from "@/lib/videos";

type TeamProps = { params: Promise<{ name: string }>; searchParams: Promise<{ season?: string | string[] }> };

export async function generateMetadata({ params }: TeamProps): Promise<Metadata> {
  const team = teamFromSlug(decodeSegment((await params).name) ?? "");
  if (!team) return { title: "Team not found" };
  const name = teamFullName(team);
  return {
    title: `${name} roster, schedule and stats`,
    description: `${name} results, schedule, player stats and season history.`,
    alternates: { canonical: teamHref(team) },
    openGraph: { url: teamHref(team) },
  };
}

export default async function TeamPage({ params, searchParams }: TeamProps) {
  const [{ name: raw }, query] = await Promise.all([params, searchParams]);
  const name = decodeSegment(raw) ?? "";
  const team = teamFromSlug(name);
  if (!team) notFound();
  const current = currentSeason();
  const season = pickSeason(query.season, current);
  // Older links used "lal" or "lakers". One address per team.
  if (name !== team.slug) permanentRedirect(season === current ? teamHref(team) : `${teamHref(team)}?season=${season}`);

  return (
    <div className="space-y-10">
      <header style={{ backgroundColor: team.band }} className="on-band flex items-center gap-5 rounded-xl px-5 py-6 text-white sm:gap-8 sm:px-8">
        <TeamLogo team={team} size={96} on="band" className="size-18! sm:size-24!" />
        <div className="min-w-0">
          <h1 className="leading-tight sm:text-4xl">{teamFullName(team)}</h1>
          <Suspense key={season} fallback={<p className="mt-2 min-h-13" />}>
            <Standing team={team} season={season} />
          </Suspense>
        </div>
      </header>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="text-2xl">{season} season</h2>
        <QuerySelect
          hideLabel
          label="Season"
          name="season"
          value={season}
          fallback={current}
          options={seasonsThrough(current).map((value) => ({ value, label: value }))}
        />
      </div>
      <Suspense key={season} fallback={<SeasonSkeleton />}>
        <Season team={team} season={season} isCurrent={season === current} />
      </Suspense>
      {/* The news is about this season, whichever one the page shows. */}
      {season === current ? (
        <Suspense fallback={null}>
          <InTheNews
            stories={(articles) => storiesAboutTeam(articles, team)}
            videos={(videos) => videosAboutTeam(videos, team)}
            link={{ href: `/news?team=${team.slug}`, label: `All ${team.name} news` }}
          />
        </Suspense>
      ) : null}
      <Suspense fallback={null}>
        <History team={team} />
      </Suspense>
      <Suspense fallback={null}>
        <Details team={team} />
      </Suspense>
    </div>
  );
}

// A comma list that only breaks between items, never inside "22-19".
function Facts({ items }: { items: string[] }) {
  return items.map((item, index) => (
    <Fragment key={item}>
      <span className="inline-block">{index < items.length - 1 ? `${item},` : item}</span>{" "}
    </Fragment>
  ));
}

function standingFacts(row: Standing, team: Franchise): string[] {
  const back = row.games_back;
  return [
    `${row.wins}-${row.losses}`,
    row.conference_rank ? `${ordinal(row.conference_rank)} in the ${team.conference}` : "",
    back ? `${gamesBack(back)} ${back === 1 ? "game" : "games"} back` : "",
  ].filter(Boolean);
}

async function Standing({ team, season }: { team: Franchise; season: string }) {
  const row = dataOr(await getStandings(season), []).find((entry) => entry.team_id === team.id);
  if (!row) return <p className="mt-2 min-h-13 text-white/85">{team.division} Division</p>;
  const splits = [
    // The Thunder's 2005-06 season belongs to the SuperSonics.
    isCurrentIdentity(team.id, row.team_name, row.team_city) ? "" : `As the ${teamNameFor(team.id, row.team_city, row.team_name)}`,
    row.home_record ? `${row.home_record} at home` : "",
    row.road_record ? `${row.road_record} on the road` : "",
    row.last_ten ? `${row.last_ten} in the last 10` : "",
  ].filter(Boolean);
  return (
    <>
      <p className="mt-2 text-lg font-semibold"><Facts items={standingFacts(row, team)} /></p>
      {splits.length ? <p className="text-white/85"><Facts items={splits} /></p> : null}
    </>
  );
}

async function Season({ team, season, isCurrent }: { team: Franchise; season: string; isCurrent: boolean }) {
  const [games, roster] = await Promise.all([getTeamGames(team.id, season), getRoster(team.id, season)]);
  const today = easternDate();
  const schedule = groupByDate(dataOr(games, []), today).flatMap((slate) => slate.games);
  const players = dataOr(roster, []);
  const down = [games, roster].some((result) => result.state === "down");
  const retryAfter = longestWait([games, roster]);
  if (!schedule.length && !players.length) {
    return down ? (
      <WakingUp what={`the ${season} season`} retryAfter={retryAfter} />
    ) : (
      <Note>
        Nothing is loaded for {season} yet.
      </Note>
    );
  }

  const played = schedule.filter((game) => game.phase === "final");
  const upcoming = schedule.filter((game) => game.phase === "scheduled" && game.date >= today);
  return (
    <div className="grid gap-x-10 gap-y-10 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <Section title="Players" aside={players.length ? "Per game" : null}>
        {players.length ? <RosterTable players={players} /> : <Note>{roster.state === "down" ? "Player stats are still loading." : `Player stats for ${season} aren’t available yet.`}</Note>}
      </Section>
      <div className="space-y-10">
        {upcoming.length ? (
          <Section title="Next games">
            <TeamGameList games={upcoming.slice(0, 5)} teamId={team.id} />
          </Section>
        ) : null}
        {played.length ? (
          <Section title={isCurrent ? "Latest results" : "Last games"}>
            <TeamGameList games={played.slice(-5).toReversed()} teamId={team.id} />
          </Section>
        ) : null}
        {!schedule.length ? (
          <Section title="Results">
            <Note>{games.state === "down" ? "Results are still loading." : `Results for ${season} aren’t available yet.`}</Note>
          </Section>
        ) : null}
      </div>
      {schedule.length > 10 ? <Schedule team={team} season={season} games={schedule} /> : null}
      {down ? <RetryQuietly retryAfter={retryAfter} /> : null}
    </div>
  );
}

function Schedule({ team, season, games }: { team: Franchise; season: string; games: GameView[] }) {
  return (
    <details className="group lg:col-span-2">
      <summary className="button w-full cursor-pointer list-none justify-between! sm:w-auto">
        All {plural(games.length, "game")} of {season}
        <svg viewBox="0 0 12 12" className="size-3 group-open:rotate-180" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
          <path d="m2 4 4 4 4-4" />
        </svg>
      </summary>
      <div className="mt-4 max-w-3xl">
        <TeamScheduleTable games={games} teamId={team.id} />
      </div>
    </details>
  );
}

async function History({ team }: { team: Franchise }) {
  const history = await getTeamHistory(team.id);
  // The season in progress is already at the top of the page.
  const seasons = dataOr(history, []).filter((row) => row.season !== currentSeason() && row.games_played > 0);
  if (!seasons.length) return history.state === "down" ? <RetryQuietly retryAfter={history.retryAfter} /> : null;
  return (
    <Section title="Past seasons">
      <ShowMore total={seasons.length} noun="seasons">
        <TeamHistory team={team} seasons={seasons} />
      </ShowMore>
    </Section>
  );
}

// "Bob Blackburn #" is an honored broadcaster, who never had a number.
const retiredNumbers = (numbers: string[] | null | undefined) =>
  numbers?.map((entry) => entry?.replace(/\s*#\s*$/, "").trim()).filter(Boolean).join(", ");

async function Details({ team }: { team: Franchise }) {
  const details = dataOr(await getTeamDetails(team.id), null);
  if (!details) return null;
  // "1980 vs Philadelphia 76ers" and "1980" both mean the 1980 title.
  const titles = (details.championships ?? []).map((title) => Number(title?.match(/^\d{4}/)?.[0])).filter(Boolean);
  const facts: [string, string | null | undefined][] = [
    ["Arena", details.arena ? `${details.arena}${details.arena_capacity ? ` (${thousands(details.arena_capacity)} seats)` : ""}` : null],
    ["Head coach", details.head_coach],
    ["General manager", details.general_manager],
    ["Owner", details.owner],
    ["Founded", details.year_founded ? String(details.year_founded) : null],
    ["G League team", details.dleague_affiliation],
    ["Championships", titles.length ? `${titles.length} (${compactYears(titles)})` : null],
    ["Retired numbers", retiredNumbers(details.retired_numbers)],
  ];
  const known = facts.filter(([, value]) => value);
  if (!known.length) return null;
  return (
    <Section title={`About the ${team.name}`}>
      <dl className="grid gap-x-10 sm:grid-cols-2">
        {known.map(([label, value]) => (
          <div key={label} className="flex gap-4 border-t border-line py-2.5">
            <dt className="w-36 shrink-0 text-muted">{label}</dt>
            <dd className="min-w-0 font-medium">{value}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

function SeasonSkeleton() {
  return (
    <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_22rem]" role="status" aria-label="Loading season">
      <div className="skeleton h-[32rem] rounded-xl" />
      <div className="skeleton h-60 rounded-xl" />
    </div>
  );
}
