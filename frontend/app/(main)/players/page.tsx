import type { Metadata } from "next";
import { Suspense } from "react";

import LeaderBoards from "@/components/players/LeaderBoards";
import LeaderTable from "@/components/players/LeaderTable";
import Link from "@/components/ui/Link";
import QuerySelect from "@/components/ui/QuerySelect";
import { Note } from "@/components/ui/Section";
import WakingUp, { RetryQuietly } from "@/components/ui/WakingUp";
import { LEADER_LABELS, qualifierNote } from "@/lib/leaders";
import { currentSeason, getLeaders, LEADER_STATS, type LeaderStat } from "@/lib/queries";
import { pickSeason, pickSeasonType, seasonsThrough, type SeasonType } from "@/lib/seasons";
import { dataOr, longestWait } from "@/lib/statsCache";

type Search = { season?: string | string[]; type?: string | string[]; stat?: string | string[] };
type PlayersProps = { searchParams: Promise<Search> };
type View = { season: string; type: SeasonType; stat: LeaderStat | null };

const pickStat = (value: Search["stat"]): LeaderStat | null => LEADER_STATS.find((stat) => stat === value) ?? null;

function readView(search: Search): View {
  return { season: pickSeason(search.season, currentSeason()), type: pickSeasonType(search.type), stat: pickStat(search.stat) };
}

function hrefFor({ season, type, stat }: View): string {
  const params = new URLSearchParams();
  if (stat) params.set("stat", stat);
  if (season !== currentSeason()) params.set("season", season);
  if (type === "Playoffs") params.set("type", "playoffs");
  return params.size ? `/players?${params}` : "/players";
}

export async function generateMetadata({ searchParams }: PlayersProps): Promise<Metadata> {
  const view = readView(await searchParams);
  const what = view.stat ? `${LEADER_LABELS[view.stat].title} leaders` : "NBA league leaders";
  const when = `${view.season}${view.type === "Playoffs" ? " playoffs" : ""}`;
  return {
    title: `${what}, ${when}`,
    description: `Per-game leaders in points, rebounds, assists, steals and blocks for the ${when}.`,
    alternates: { canonical: hrefFor(view) },
    openGraph: { url: hrefFor(view) },
  };
}

export default async function PlayersPage({ searchParams }: PlayersProps) {
  const view = readView(await searchParams);
  const current = currentSeason();
  return (
    <>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
        <h1>{view.stat ? `${LEADER_LABELS[view.stat].title} leaders` : "League leaders"}</h1>
        <div className="flex flex-wrap gap-3">
          <QuerySelect
            hideLabel
            label="Season"
            name="season"
            value={view.season}
            fallback={current}
            options={seasonsThrough(current).map((value) => ({ value, label: value }))}
          />
          <QuerySelect
            hideLabel
            label="Games"
            name="type"
            value={view.type === "Playoffs" ? "playoffs" : "regular"}
            fallback="regular"
            options={[{ value: "regular", label: "Regular season" }, { value: "playoffs", label: "Playoffs" }]}
          />
        </div>
      </div>
      {view.stat ? (
        <nav aria-label="Categories" className="-mx-4 mb-2 flex gap-x-5 overflow-x-auto px-4 text-sm font-medium [scrollbar-width:none] *:shrink-0 sm:mx-0 sm:mb-4 sm:flex-wrap sm:px-0">
          <Link href={hrefFor({ ...view, stat: null })} className="link py-3 sm:py-1.5">All categories</Link>
          {LEADER_STATS.map((stat) => (
            <Link
              key={stat}
              href={hrefFor({ ...view, stat })}
              aria-current={stat === view.stat ? "page" : undefined}
              className="py-3 text-muted underline-offset-6 hover:text-ink aria-[current]:text-ink aria-[current]:underline aria-[current]:decoration-accent aria-[current]:decoration-2 sm:py-1.5"
            >
              {LEADER_LABELS[stat].title}
            </Link>
          ))}
        </nav>
      ) : null}
      <Suspense key={hrefFor(view)} fallback={<LeadersSkeleton />}>
        {view.stat ? <OneStat view={view} stat={view.stat} /> : <AllStats view={view} />}
      </Suspense>
    </>
  );
}

const emptyNote = ({ season, type }: View) =>
  type === "Playoffs" ? `No leaders for the ${season} playoffs yet.` : `Leaders for ${season} aren’t available yet.`;

async function AllStats({ view }: { view: View }) {
  const results = await Promise.all(LEADER_STATS.map((stat) => getLeaders(stat, view.season, view.type, 10)));
  const boards = LEADER_STATS.map((stat, index) => ({ stat, rows: dataOr(results[index], []) })).filter((board) => board.rows.length);
  const down = results.some((result) => result.state === "down");
  if (!boards.length) return down ? <WakingUp what="the league leaders" retryAfter={longestWait(results)} /> : <Note>{emptyNote(view)}</Note>;
  return (
    <>
      <LeaderBoards boards={boards} size={10} hrefFor={(stat) => hrefFor({ ...view, stat })} />
      <p className="mt-6 text-sm text-muted">All figures are per game. {qualifierNote(results)}</p>
      {down ? <RetryQuietly retryAfter={longestWait(results)} /> : null}
    </>
  );
}

async function OneStat({ view, stat }: { view: View; stat: LeaderStat }) {
  const result = await getLeaders(stat, view.season, view.type, 50);
  if (result.state === "down") return <WakingUp what="the league leaders" retryAfter={result.retryAfter} />;
  const rows = dataOr(result, []);
  if (!rows.length) return <Note>{emptyNote(view)}</Note>;
  return (
    <>
      <LeaderTable stat={stat} rows={rows} season={view.season === currentSeason() ? undefined : view.season} />
      <p className="mt-3 text-sm text-muted">All figures are per game. {qualifierNote([result])}</p>
    </>
  );
}

function LeadersSkeleton() {
  return <div className="skeleton h-[22rem] rounded-xl" role="status" aria-label="Loading leaders" />;
}
