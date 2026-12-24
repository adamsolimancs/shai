import type { LeaderStat } from "@/lib/queries";
import type { Loaded } from "@/lib/statsCache";

export const LEADER_LABELS: Record<LeaderStat, { title: string; unit: string }> = {
  PTS: { title: "Points", unit: "points per game" },
  REB: { title: "Rebounds", unit: "rebounds per game" },
  AST: { title: "Assists", unit: "assists per game" },
  STL: { title: "Steals", unit: "steals per game" },
  BLK: { title: "Blocks", unit: "blocks per game" },
};

// The rule for who qualifies, from whichever board carries one.
export function qualifierNote(results: Loaded<unknown>[]): string {
  const note = results.map((result) => (result.state === "ok" ? result.meta.note?.trim() : "")).find(Boolean) ?? "";
  return note && !/[.!?]$/.test(note) ? `${note}.` : note;
}
