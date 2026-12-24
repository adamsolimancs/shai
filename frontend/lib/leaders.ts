import type { LeaderStat } from "@/lib/queries";

export const LEADER_LABELS: Record<LeaderStat, { title: string; unit: string }> = {
  PTS: { title: "Points", unit: "points per game" },
  REB: { title: "Rebounds", unit: "rebounds per game" },
  AST: { title: "Assists", unit: "assists per game" },
  STL: { title: "Steals", unit: "steals per game" },
  BLK: { title: "Blocks", unit: "blocks per game" },
};
