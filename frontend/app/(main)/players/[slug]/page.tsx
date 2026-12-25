import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { Suspense } from "react";

import InTheNews from "@/components/news/InTheNews";
import CareerTable, { type CareerPart } from "@/components/players/CareerTable";
import GameLogTable from "@/components/players/GameLogTable";
import Honors from "@/components/players/Honors";
import Headshot from "@/components/ui/Headshot";
import Link from "@/components/ui/Link";
import QuerySelect from "@/components/ui/QuerySelect";
import Section, { Note } from "@/components/ui/Section";
import ShowMore from "@/components/ui/ShowMore";
import TeamLogo from "@/components/ui/TeamLogo";
import WakingUp, { RetryQuietly } from "@/components/ui/WakingUp";
import { awardSeasons, honorCount, summarizeAwards } from "@/lib/awards";
import { careerLine, coverage, missingEarlySeasons, partlyRecorded, seasonLines, type SeasonLine } from "@/lib/career";
import { careerRating, careerTitle } from "@/lib/careerRating";
import { easternDate } from "@/lib/dates";
import { decimal, MISSING, percent, plural } from "@/lib/format";
import { newestFirst } from "@/lib/gameLog";
import { storiesAboutPlayer } from "@/lib/news";
import { playerFacts } from "@/lib/profile";
import { currentSeason, findPlayerId, getGameLog, getPlayerCore, type PlayerCore } from "@/lib/queries";
import { FIRST_SEASON, pickSeasonType, type SeasonType } from "@/lib/seasons";
import { dataOr, type Down, type Loaded } from "@/lib/statsCache";
import { teamByAbbreviation, teamById, teamFullName, teamHref } from "@/lib/teams";
import { cn, decodeSegment } from "@/lib/utils";
import { parsePlayerId } from "@/lib/validate";
import { videosAboutPlayer } from "@/lib/videos";

const QUICK_LOOKUP_MS = 2500;

type Search = { season?: string | string[]; type?: string | string[] };
type PlayerProps = { params: Promise<{ slug: string }>; searchParams: Promise<Search> };

export async function generateMetadata({ params }: PlayerProps): Promise<Metadata> {
  const id = parsePlayerId(decodeSegment((await params).slug) ?? "");
  const result = id ? await getPlayerCore(id) : null;
  if (result?.state !== "ok" || !result.data.name) return { title: "Player", robots: { index: false } };
  const { name } = result.data;
  return {
    title: `${name} stats`,
    description: `${name}: season and career stats, playoffs and awards.`,
    alternates: { canonical: `/players/${id}` },
    openGraph: { url: `/players/${id}` },
  };
}

export default async function PlayerPage({ params, searchParams }: PlayerProps) {
  const [{ slug: raw }, search] = await Promise.all([params, searchParams]);
  const slug = decodeSegment(raw);
  if (slug === null) notFound();
  const id = parsePlayerId(slug);
  // All digits but out of range, so there is no name to look up either.
  if (!id && /^\d+$/.test(slug)) notFound();
  if (!id) {
    // Settled before anything is sent, a lookup becomes a real redirect or 404. A backend
    // that is waking up takes longer than this, and then the page streams as usual.
    const found = await Promise.race([findPlayerId(slug), new Promise<null>((resolve) => setTimeout(resolve, QUICK_LOOKUP_MS, null))]);
    if (found) followName(found);
  }
  return (
    <Suspense fallback={<PlayerSkeleton />}>
      {id ? <Player id={id} search={search} /> : <PlayerByName slug={slug} />}
    </Suspense>
  );
}

function followName(found: Loaded<number>): Down {
  if (found.state === "missing") notFound();
  if (found.state === "ok") permanentRedirect(`/players/${found.data}`);
  return found;
}

async function PlayerByName({ slug }: { slug: string }) {
  const { retryAfter } = followName(await findPlayerId(slug));
  return <PlayerDown retryAfter={retryAfter} />;
}

function PlayerDown({ retryAfter }: { retryAfter?: number }) {
  return (
    <>
      <h1 className="mb-5">Player stats</h1>
      <WakingUp what="this player’s stats" retryAfter={retryAfter} />
    </>
  );
}

async function Player({ id, search }: { id: number; search: Search }) {
  const result = await getPlayerCore(id);
  if (result.state === "missing") notFound();
  if (result.state === "down") return <PlayerDown retryAfter={result.retryAfter} />;

  const player = result.data;
  const regular = seasonLines(player.career);
  const playoffs = seasonLines(player.playoffs);
  const { honors, monthly } = summarizeAwards(player.awards);
  const partial = missingEarlySeasons(regular, player.info, [...playoffs.map((line) => line.season), ...awardSeasons(player.awards)]);
  const rating =
    // Without awards on file the score would count a star as a player with none.
    regular.length && !partial && honors.length && !player.unavailable.length
      ? careerRating(regular, { allStars: honorCount(honors, "all-star"), titles: honorCount(honors, "champion") })
      : null;

  return (
    <div className="space-y-10">
      <PlayerHeader player={player} latest={regular[0] ?? playoffs[0]} />
      {regular[0] ? <SeasonStrip line={regular[0]} /> : null}
      <Section title="By season">
        <CareerTable
          regular={careerPart(regular, partial, player.unavailable.includes("career"), "regular season")}
          playoffs={careerPart(playoffs, partial, player.unavailable.includes("playoffs"), "playoff")}
        />
      </Section>
      <GameLogSection player={player} regular={regular} playoffs={playoffs} search={search} />
      {honors.length || monthly.length ? (
        <Section title="Awards and honors">
          <Honors honors={honors} monthly={monthly} />
        </Section>
      ) : null}
      {player.name ? <PlayerNews name={player.name} /> : null}
      {rating ? <Rating value={rating} /> : null}
      {player.unavailable.length ? <RetryQuietly retryAfter={player.retryAfter} /> : null}
    </div>
  );
}

function PlayerNews({ name }: { name: string }) {
  return (
    <Suspense fallback={null}>
      <InTheNews stories={(articles) => storiesAboutPlayer(articles, name)} videos={(videos) => videosAboutPlayer(videos, name)} />
    </Suspense>
  );
}

function unrecordedNote(stats: string[]): string {
  if (!stats.length) return "";
  const names = new Intl.ListFormat("en-US").format(stats);
  return `The league didn’t record ${names} in some of these seasons. Career figures count only the seasons that have them.`;
}

function careerPart(lines: SeasonLine[], partial: boolean, down: boolean, kind: string): CareerPart {
  let note = "";
  if (down) note = `The ${kind} stats are still loading.`;
  else if (!lines.length) note = `No ${kind} games on record.`;
  else if (partial) note = `Covers ${coverage(lines)} only. Earlier seasons haven’t been added yet, so there’s no career line.`;
  else note = unrecordedNote(partlyRecorded(lines));
  return { lines, career: partial ? null : careerLine(lines), note, down };
}

function PlayerHeader({ player, latest }: { player: PlayerCore; latest?: SeasonLine }) {
  const { info, bio } = player;
  const active = info ? info.roster_status?.toLowerCase() === "active" : latest?.season === currentSeason();
  const lastTeam = latest?.teams.at(-1);
  const team = teamById(info?.team_id || lastTeam?.id) ?? teamByAbbreviation(info?.team_abbreviation ?? lastTeam?.abbreviation);
  // His last season gives the page its color. It does not give a released player a club.
  const club = active && (!info || info.team_id || info.team_abbreviation) ? team : undefined;
  const name = player.name ?? "Unknown player";
  const facts = playerFacts(info, bio, easternDate());
  return (
    <header className="overflow-hidden rounded-xl border border-line">
      <div style={{ backgroundColor: team?.band ?? "#0a1f44" }} className="on-band flex items-end gap-4 px-4 pt-5 text-white sm:gap-7 sm:px-8 sm:pt-7">
        <Headshot playerId={player.id} name={name} width={200} shape="photo" on="band" eager className="h-auto! w-28! aspect-[260/190] sm:w-50!" />
        <div className="min-w-0 flex-1 self-center pb-5 sm:pb-7">
          <h1 className="leading-tight sm:text-4xl">{name}</h1>
          <p className="mt-1.5 text-white/90 sm:text-lg">
            {[info?.jersey && club ? `No. ${info.jersey}` : "", info?.position ?? ""].filter(Boolean).join(", ")}
          </p>
          {club ? (
            <Link href={teamHref(club)} className="tap font-medium underline-offset-4 hover:underline">{teamFullName(club)}</Link>
          ) : null}
        </div>
        {club ? <TeamLogo team={club} size={88} on="band" className="mb-7 self-center max-md:hidden" /> : null}
      </div>
      {facts.length ? (
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 bg-surface px-4 py-4 sm:flex sm:flex-wrap sm:gap-x-10 sm:px-8">
          {facts.map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-xs text-muted">{label}</dt>
              <dd className="font-medium">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </header>
  );
}

function SeasonStrip({ line }: { line: SeasonLine }) {
  const { perGame } = line;
  const stats: [label: string, value: string][] = [
    ["Points", decimal(perGame.points)],
    ["Rebounds", decimal(perGame.rebounds)],
    ["Assists", decimal(perGame.assists)],
    ["Steals", decimal(perGame.steals)],
    ["Blocks", decimal(perGame.blocks)],
    ["Field goals", `${percent(line.fieldGoalPct)}%`],
    ["Threes", `${percent(line.threePointPct)}%`],
    ["Free throws", `${percent(line.freeThrowPct)}%`],
  ];
  // Stats the league did not record that season are left out.
  const known = stats.filter(([, value]) => !value.startsWith(MISSING));
  return (
    <Section
      title={`${line.season} season`}
      aside={[plural(perGame.games, "game"), perGame.minutes === null ? "" : `${decimal(perGame.minutes)} minutes per game`].filter(Boolean).join(", ")}
    >
      <dl className={cn("panel grid gap-y-4 px-2 py-4 lg:auto-cols-fr lg:grid-flow-col lg:grid-cols-none", known.length > 4 && known.length < 7 ? "grid-cols-3" : "grid-cols-4")}>
        {known.map(([label, value]) => (
          <div key={label} className="flex flex-col-reverse items-center gap-1 text-center">
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="num text-xl font-semibold leading-none sm:text-2xl">{value}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

function GameLogSection({ player, regular, playoffs, search }: { player: PlayerCore; regular: SeasonLine[]; playoffs: SeasonLine[]; search: Search }) {
  const type = pickSeasonType(search.type);
  const own = type === "Playoffs" ? playoffs : regular;
  const seasons = [...new Set([...regular, ...playoffs].map((line) => line.season))].filter((season) => season >= FIRST_SEASON).sort().reverse();
  if (!seasons.length) return null;
  const fallback = own.find((line) => line.season >= FIRST_SEASON)?.season ?? seasons[0];
  const asked = Array.isArray(search.season) ? search.season[0] : search.season;
  const season = asked && seasons.includes(asked) ? asked : fallback;
  return (
    <section aria-labelledby="game-log">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <h2 id="game-log">Game log</h2>
        <div className="flex flex-wrap gap-3">
          <QuerySelect hideLabel label="Season" name="season" value={season} fallback={fallback} options={seasons.map((value) => ({ value, label: value }))} />
          <QuerySelect
            hideLabel
            label="Games"
            name="type"
            value={type === "Playoffs" ? "playoffs" : "regular"}
            fallback="regular"
            options={[{ value: "regular", label: "Regular season" }, { value: "playoffs", label: "Playoffs" }]}
          />
        </div>
      </div>
      <Suspense key={`${season}-${type}`} fallback={<div className="skeleton h-96 rounded-xl" role="status" aria-label="Loading game log" />}>
        <GameLog id={player.id} season={season} type={type} />
      </Suspense>
    </section>
  );
}

async function GameLog({ id, season, type }: { id: number; season: string; type: SeasonType }) {
  const result = await getGameLog(id, season, type);
  if (result.state === "down") return <WakingUp what="the game log" retryAfter={result.retryAfter} />;
  const rows = newestFirst(dataOr(result, []));
  if (!rows.length) {
    return <Note>{type === "Playoffs" ? `No ${season} playoff games on record.` : `Games from ${season} aren’t available yet.`}</Note>;
  }
  return (
    <ShowMore total={rows.length} noun="games">
      <GameLogTable rows={rows} />
    </ShowMore>
  );
}

function Rating({ value }: { value: number }) {
  const title = careerTitle(value);
  return (
    <Section title="ShAI career rating">
      <div className="panel flex items-center gap-5 px-5 py-4">
        <p className="num text-4xl font-semibold leading-none">{value}</p>
        <div>
          {title ? <p className="font-medium">{title}</p> : null}
          <p className="max-w-prose text-sm text-muted">
            Our own score out of 98. It weighs the latest season, the best years, All-Star picks and championships. It isn’t an official statistic.
          </p>
        </div>
      </div>
    </Section>
  );
}

function PlayerSkeleton() {
  return (
    <div className="space-y-10" role="status" aria-label="Loading player">
      <div className="skeleton h-60 rounded-xl" />
      <div className="skeleton h-28 rounded-xl" />
      <div className="skeleton h-80 rounded-xl" />
    </div>
  );
}
