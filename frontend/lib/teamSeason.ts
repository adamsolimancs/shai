import type { GameSide, GameView } from "@/lib/games";
import type { TeamSeason } from "@/lib/types";

export type TeamGame = { game: GameView; isHome: boolean; own: GameSide; opponent: GameSide };

export function fromTeamSide(game: GameView, teamId: number): TeamGame {
  const isHome = game.home.id === teamId;
  return { game, isHome, own: isHome ? game.home : game.away, opponent: isHome ? game.away : game.home };
}

// "Champions", "Lost in Finals", the playoff record, or empty when the team missed out.
export function playoffResult(row: Pick<TeamSeason, "finals_result" | "playoff_wins" | "playoff_losses">): string {
  const result = row.finals_result ?? "";
  if (/champion/i.test(result)) return "Champions";
  if (/finals/i.test(result)) return "Lost in Finals";
  const [wins, losses] = [row.playoff_wins ?? 0, row.playoff_losses ?? 0];
  return wins + losses > 0 ? `${wins}-${losses}` : "";
}
