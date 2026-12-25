import type { LeaderStat } from "@/lib/queries";
import type { Loaded } from "@/lib/statsCache";

export const LEADER_LABELS: Record<LeaderStat, { title: string; unit: string }> = {
  PTS: { title: "Points", unit: "points per game" },
  REB: { title: "Rebounds", unit: "rebounds per game" },
  AST: { title: "Assists", unit: "assists per game" },
  STL: { title: "Steals", unit: "steals per game" },
  BLK: { title: "Blocks", unit: "blocks per game" },
};

// The rule for who qualifies. Each stat has its own minimum, so lists shown side by side
// get a general line instead of one stat's numbers.
export function qualifierNote(results: Loaded<unknown>[]): string {
  const notes = new Set(results.map((result) => (result.state === "ok" ? result.meta.note?.trim() : "")).filter(Boolean));
  if (notes.size > 1) return "Players need a minimum number of games, or a season total, to qualify.";
  const [note = ""] = notes;
  return note && !/[.!?]$/.test(note) ? `${note}.` : (note as string);
}
