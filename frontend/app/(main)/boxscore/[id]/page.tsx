import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { AdvancedBox, LineScore, TeamComparison, TraditionalBox } from "@/components/games/BoxTables";
import Scoreboard from "@/components/games/Scoreboard";
import GameTime from "@/components/ui/GameTime";
import Link from "@/components/ui/Link";
import { Note } from "@/components/ui/Section";
import Switcher from "@/components/ui/Switcher";
import WakingUp from "@/components/ui/WakingUp";
import { advancedById, boxGame, boxSide, periods } from "@/lib/boxscore";
import { formatDate } from "@/lib/dates";
import { thousands } from "@/lib/format";
import { currentSeason, getBoxScore } from "@/lib/queries";
import { seasonForGameDate } from "@/lib/seasons";
import type { BoxScore } from "@/lib/types";
import { isGameId } from "@/lib/validate";

type BoxScoreProps = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: BoxScoreProps): Promise<Metadata> {
  const { id } = await params;
  const result = await getBoxScore(id);
  if (result.state !== "ok") return { title: "Box score", robots: { index: false } };
  const { away, home, date, hasScore } = boxGame(result.data);
  const title = hasScore ? `${away.name} ${away.score}, ${home.name} ${home.score} box score` : `${away.name} at ${home.name}`;
  return {
    title,
    description: `${away.name} at ${home.name}, ${formatDate(date, "full")}: player and team stats.`,
    alternates: { canonical: `/boxscore/${id}` },
    openGraph: { url: `/boxscore/${id}` },
  };
}

export default async function BoxScorePage({ params }: BoxScoreProps) {
  const { id } = await params;
  // Checked before anything streams, so a bad link is a real 404.
  if (!isGameId(id, currentSeason())) notFound();
  return (
    <Suspense fallback={<BoxScoreSkeleton />}>
      <BoxScoreContent id={id} />
    </Suspense>
  );
}

async function BoxScoreContent({ id }: { id: string }) {
  const result = await getBoxScore(id);
  if (result.state === "missing") notFound();
  if (result.state === "down") {
    return (
      <>
        <h1 className="mb-5 text-2xl font-extrabold sm:text-3xl">Box score</h1>
        <WakingUp what="this box score" retryAfter={result.retryAfter} />
      </>
    );
  }
  return <BoxScoreView box={result.data} />;
}

function BoxScoreView({ box }: { box: BoxScore }) {
  const game = boxGame(box);
  const away = boxSide(box, box.away_team);
  const home = boxSide(box, box.home_team);
  const byPeriod = periods(box);
  const season = seasonForGameDate(game.date);
  const advanced = advancedById(box);
  const hasPlayers = away.starters.length + away.bench.length + home.starters.length + home.bench.length > 0;
  const score = game.hasScore ? `${game.away.name} ${game.away.score}, ${game.home.name} ${game.home.score}` : `${game.away.name} at ${game.home.name}`;

  const traditional = (
    <div className="space-y-10">
      <TraditionalBox team={game.away} side={away} />
      <TraditionalBox team={game.home} side={home} />
    </div>
  );
  return (
    <div className="space-y-8">
      <div>
        <h1 className="sr-only">{score}</h1>
        <Scoreboard game={game} season={season === currentSeason() ? undefined : season}>
          <p className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
            <span className="font-semibold">
              {game.phase === "scheduled" ? <GameTime start={game.startTime} date={game.date} /> : game.statusText}
              {game.note ? <span className="font-normal text-muted">, {game.note}</span> : null}
            </span>
            <span className="text-muted">
              <Link href={`/scores?date=${game.date}`} className="link">{formatDate(game.date, "full")}</Link>
              {box.arena ? ` at ${box.arena}` : ""}
              {box.attendance ? `, ${thousands(box.attendance)} fans` : ""}
            </span>
          </p>
        </Scoreboard>
      </div>
      {byPeriod.length ? <LineScore game={game} periods={byPeriod} /> : null}
      {hasPlayers ? (
        advanced.size ? (
          <Switcher
            label="Box score view"
            views={[
              { name: "Box score", content: traditional },
              {
                name: "Advanced",
                content: (
                  <div className="space-y-10">
                    <AdvancedBox team={game.away} side={away} advanced={advanced} />
                    <AdvancedBox team={game.home} side={home} advanced={advanced} />
                  </div>
                ),
              },
            ]}
          />
        ) : (
          traditional
        )
      ) : (
        <Note>
          {game.phase === "scheduled"
            ? "The box score will be here the morning after the game."
            : "Player stats for this game aren’t available yet."}
        </Note>
      )}
      {away.totals && home.totals ? (
        <div className="max-w-2xl">
          <TeamComparison game={game} away={away.totals} home={home.totals} bench={{ away: away.benchPoints, home: home.benchPoints }} />
        </div>
      ) : null}
      {box.officials?.length ? <p className="text-sm text-muted">Officials: {box.officials.join(", ")}</p> : null}
    </div>
  );
}

function BoxScoreSkeleton() {
  return (
    <div className="space-y-8" role="status" aria-label="Loading box score">
      <div className="skeleton h-52 rounded-lg sm:h-40" />
      <div className="skeleton h-10 w-48" />
      <div className="skeleton h-[28rem] rounded-lg" />
    </div>
  );
}
