import type { GameSide, GameView } from "@/lib/games";

export type SeriesSide = Pick<GameSide, "id" | "name" | "abbreviation" | "franchise"> & { wins: number };
export type Series = { leader: SeriesSide; other: SeriesSide; games: GameView[]; decided: boolean };

const WINS_NEEDED = 4;

// Playoff ids end in round, series and game: 004 25 00 4 0 1 is Finals game 1.
export const isFinalsGame = (gameId: string) => gameId.startsWith("004") && gameId[7] === "4";

// Counts a series from its box scores, so it is only ever as complete as the results are.
export function summarizeSeries(games: GameView[]): Series | null {
  const played = games.filter((game) => game.phase === "final" && game.hasScore).sort((a, b) => a.date.localeCompare(b.date));
  if (!played.length) return null;
  const sides = new Map<number | string, SeriesSide>();
  for (const game of played) {
    for (const { id, name, abbreviation, franchise, won } of [game.home, game.away]) {
      const key = id ?? name;
      const entry = sides.get(key) ?? { id, name, abbreviation, franchise, wins: 0 };
      if (won) entry.wins += 1;
      sides.set(key, entry);
    }
  }
  if (sides.size !== 2) return null;
  const [leader, other] = [...sides.values()].sort((a, b) => b.wins - a.wins);
  return { leader, other, games: played, decided: leader.wins >= WINS_NEEDED };
}
