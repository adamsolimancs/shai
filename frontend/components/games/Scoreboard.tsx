import type { CSSProperties, ReactNode } from "react";

import Link from "@/components/ui/Link";
import TeamLogo from "@/components/ui/TeamLogo";
import type { GameSide, GameView } from "@/lib/games";
import { teamById, teamHref } from "@/lib/teams";
import { cn } from "@/lib/utils";

type HalfProps = { side: GameSide; showScore: boolean; lost: boolean; align: "left" | "right"; season?: string };

function Half({ side, showScore, lost, align, season }: HalfProps) {
  const team = side.franchise;
  const page = teamById(side.id) ?? team;
  return (
    <div
      className={cn(
        "relative flex min-w-0 flex-col gap-3 px-4 pb-5 pt-6 sm:items-center sm:gap-5 sm:px-8 sm:pb-7 sm:pt-8",
        align === "right" ? "items-end text-right sm:flex-row-reverse" : "sm:flex-row",
      )}
    >
      {team ? (
        <span
          className="team-key absolute inset-x-0 top-0 h-1"
          style={{ "--key-light": team.key.light, "--key-dark": team.key.dark } as CSSProperties}
          aria-hidden="true"
        />
      ) : null}
      <TeamLogo team={team} abbreviation={side.abbreviation} size={72} className="size-14! sm:size-18!" />
      <p className={cn("min-w-0 max-w-full font-medium leading-tight sm:flex-1 sm:text-xl", lost && "text-muted")}>
        {page ? (
          <Link href={teamHref(page, season)} className="tap underline-offset-4 hover:underline">
            {side.name}
          </Link>
        ) : (
          side.name
        )}
      </p>
      {showScore ? (
        <p className={cn("num text-5xl font-semibold leading-none tracking-tight sm:text-6xl", lost && "font-medium text-muted")}>{side.score}</p>
      ) : null}
    </div>
  );
}

// The top of a box score, with each side under its own team's color.
type ScoreboardProps = {
  game: GameView;
  // Set for a past season, so team links open that season.
  season?: string;
  children: ReactNode;
};

export default function Scoreboard({ game, season, children }: ScoreboardProps) {
  const decided = game.phase === "final" && game.hasScore;
  return (
    <div className="panel overflow-hidden">
      <div className="grid grid-cols-2 divide-x divide-line">
        <Half side={game.away} showScore={game.hasScore} lost={decided && !game.away.won} align="left" season={season} />
        <Half side={game.home} showScore={game.hasScore} lost={decided && !game.home.won} align="right" season={season} />
      </div>
      <div className="border-t border-line px-4 py-3 text-sm sm:px-8">{children}</div>
    </div>
  );
}
