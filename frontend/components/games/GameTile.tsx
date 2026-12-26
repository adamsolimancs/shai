import GameTime from "@/components/ui/GameTime";
import Link from "@/components/ui/Link";
import TeamLogo from "@/components/ui/TeamLogo";
import type { GameSide, GameView } from "@/lib/games";
import { cn } from "@/lib/utils";

function SideRow({ side, showScore, decided }: { side: GameSide; showScore: boolean; decided: boolean }) {
  return (
    <span className="flex items-center gap-2.5">
      <TeamLogo team={side.franchise} abbreviation={side.abbreviation} size={26} />
      <span className={cn("min-w-0 flex-1 truncate", decided && !side.won ? "text-muted" : "font-medium")}>
        <span className="@max-[11.5rem]:hidden">{side.name}</span>
        <span className="@[11.5rem]:hidden">{side.abbreviation}</span>
      </span>
      {showScore ? (
        <span className={cn("num flex items-center gap-1.5 text-lg leading-none", decided && !side.won ? "text-muted" : "font-semibold")}>
          {side.score}
          {/* The winner's marker keeps its space on the other row, so scores line up. */}
          <span className="w-1.5" aria-hidden="true">
            {side.won ? <span className="block border-y-4 border-r-[6px] border-y-transparent border-r-current" /> : null}
          </span>
        </span>
      ) : null}
    </span>
  );
}

function describe(game: GameView): string {
  const { away, home } = game;
  if (!game.hasScore) return `${away.name} at ${home.name}`;
  return `${away.name} ${away.score}, ${home.name} ${home.score}, ${game.statusText}. Box score`;
}

export default function GameTile({ game }: { game: GameView }) {
  const body = (
    <>
      <span className="flex items-center justify-between gap-3 text-xs text-muted">
        <span className={cn("font-medium", game.phase === "live" && "text-accent")}>
          {game.phase === "scheduled" ? <GameTime start={game.startTime} date={game.date} /> : game.statusText}
        </span>
        {game.note ? <span className="truncate">{game.note}</span> : null}
      </span>
      <SideRow side={game.away} showScore={game.hasScore} decided={game.phase === "final" && game.hasScore} />
      <SideRow side={game.home} showScore={game.hasScore} decided={game.phase === "final" && game.hasScore} />
    </>
  );
  const box = "panel @container flex h-full flex-col gap-2.5 px-4 py-3.5";
  // Only a game that has been played has a box score to open.
  if (game.phase !== "final" && game.phase !== "live") return <div className={box}>{body}</div>;
  return (
    <Link href={`/boxscore/${game.id}`} aria-label={describe(game)} className={cn(box, "hover:border-line-strong hover:bg-highlight")}>
      {body}
    </Link>
  );
}

// Two short tiles per row on a phone, with abbreviations; full names once there is room.
// Five fit across the widest page, which is how many games there are on Christmas.
const GRID = "grid gap-2.5 min-[22rem]:grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] sm:gap-3";

export function GameGrid({ games }: { games: GameView[] }) {
  return (
    <ul className={GRID}>
      {games.map((game) => (
        <li key={game.id}>
          <GameTile game={game} />
        </li>
      ))}
    </ul>
  );
}

// One line per game, in as many columns as there is room for.
export function TipOffList({ games }: { games: GameView[] }) {
  return (
    <ul className="panel grid gap-x-8 px-4 py-1.5 sm:grid-cols-[repeat(auto-fill,minmax(16.5rem,1fr))]">
      {games.map((game) => (
        <li key={game.id} className="flex items-center gap-2 py-2 text-sm">
          <TeamLogo team={game.away.franchise} abbreviation={game.away.abbreviation} size={22} />
          <span className="w-9 font-medium">{game.away.abbreviation}</span>
          <span className="text-muted">at</span>
          <TeamLogo team={game.home.franchise} abbreviation={game.home.abbreviation} size={22} />
          <span className="font-medium">{game.home.abbreviation}</span>
          <span className="num ml-auto whitespace-nowrap text-muted">
            {game.phase === "scheduled" ? (
              <GameTime start={game.startTime} date={game.date} />
            ) : game.hasScore ? (
              <Link href={`/boxscore/${game.id}`} className="link tap" aria-label={describe(game)}>
                {game.away.score}-{game.home.score} {game.statusText}
              </Link>
            ) : (
              game.statusText
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function GameGridSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className={GRID} aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="skeleton h-[7.625rem] rounded-xl" />
      ))}
    </div>
  );
}
