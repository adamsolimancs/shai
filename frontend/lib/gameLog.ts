import type { GameLogRow } from "@/lib/types";

export type LogOpponent = { abbreviation: string; isHome: boolean };

// Newer rows name the opponent. Older ones only carry "LAL vs. IND" or "LAL @ MIN".
export function logOpponent(row: Pick<GameLogRow, "matchup" | "opponent_abbreviation" | "is_home">): LogOpponent | null {
  const match = row.matchup?.trim().match(/^(\S+)\s+(vs\.?|@)\s+(\S+)$/i);
  const abbreviation = row.opponent_abbreviation?.trim() || match?.[3];
  if (!abbreviation) return null;
  return { abbreviation, isHome: row.is_home ?? (match ? match[2] !== "@" : true) };
}

export function logResult(row: Pick<GameLogRow, "result" | "team_score" | "opponent_score">): { won: boolean; score: string } | null {
  const { team_score: own, opponent_score: other } = row;
  const hasScore = typeof own === "number" && typeof other === "number" && own !== other;
  const letter = row.result?.trim().charAt(0).toUpperCase();
  if (!hasScore && letter !== "W" && letter !== "L") return null;
  return { won: hasScore ? own > other : letter === "W", score: hasScore ? `${own}-${other}` : "" };
}

// Newest first, whatever order the source used.
export const newestFirst = (rows: GameLogRow[]) => rows.toSorted((a, b) => b.game_date.localeCompare(a.game_date));
