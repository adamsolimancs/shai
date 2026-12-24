import type { ReactNode } from "react";

import Link from "@/components/ui/Link";
import TeamLogo from "@/components/ui/TeamLogo";
import type { GameSide, GameView } from "@/lib/games";
import { teamById, teamHref } from "@/lib/teams";
import { cn } from "@/lib/utils";

type HalfProps = { side: GameSide; showScore: boolean; faded: boolean; align: "left" | "right"; season?: string };

function Half({ side, showScore, faded, align, season }: HalfProps) {
  const team = side.franchise;
  const page = teamById(side.id) ?? team;
  return (
    <div
      style={{ backgroundColor: team?.band ?? "#0a1f44" }}
      className={cn(
        "on-band flex min-w-0 flex-col gap-3 px-4 py-5 text-white sm:items-center sm:gap-5 sm:px-8 sm:py-7",
        align === "right" ? "items-end text-right sm:flex-row-reverse" : "sm:flex-row",
      )}
    >
      <TeamLogo team={team} abbreviation={side.abbreviation} size={72} on="band" className="size-14! sm:size-18!" />
      <p className="min-w-0 max-w-full text-base font-bold leading-tight sm:flex-1 sm:text-xl">
        {page ? (
          <Link href={teamHref(page, season)} className="underline-offset-4 hover:underline">
            {side.name}
          </Link>
        ) : (
          side.name
        )}
      </p>
      {showScore ? (
        <p className={cn("num text-5xl font-extrabold leading-none sm:text-6xl", faded && "opacity-75")}>{side.score}</p>
      ) : null}
    </div>
  );
}

// The top of a box score: each side in its own team's color.
type ScoreboardProps = {
  game: GameView;
  // Set for a past season, so team links open that season.
  season?: string;
  children: ReactNode;
};

export default function Scoreboard({ game, season, children }: ScoreboardProps) {
  const decided = game.phase === "final" && game.hasScore;
  return (
    <div className="overflow-hidden rounded-lg border border-line">
      <div className="grid grid-cols-2 gap-px bg-surface">
        <Half side={game.away} showScore={game.hasScore} faded={decided && !game.away.won} align="left" season={season} />
        <Half side={game.home} showScore={game.hasScore} faded={decided && !game.home.won} align="right" season={season} />
      </div>
      <div className="bg-surface px-4 py-3 text-sm sm:px-8">{children}</div>
    </div>
  );
}
