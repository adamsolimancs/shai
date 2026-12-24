import { toGameView, type GameView } from "@/lib/games";
import type { AdvancedPlayer, BoxLine, BoxPlayer, BoxScore, BoxTeam } from "@/lib/types";

export type BoxSide = {
  team: BoxTeam;
  starters: BoxPlayer[];
  bench: BoxPlayer[];
  // Dressed but never on the floor.
  unused: BoxPlayer[];
  totals: BoxLine | null;
  benchPoints: number | null;
};

const seconds = (minutes: string | null | undefined): number => {
  if (!minutes) return 0;
  const iso = minutes.match(/^PT(\d+)M(?:(\d+)(?:\.\d+)?S)?$/);
  if (iso) return Number(iso[1]) * 60 + Number(iso[2] ?? 0);
  const [whole, rest = "0"] = minutes.split(":");
  const value = Number(whole) * 60 + Number(rest);
  return Number.isFinite(value) ? value : 0;
};

export function boxGame(box: BoxScore, today?: string): GameView {
  return toGameView(
    {
      game_id: box.game_id,
      date: box.game_date ?? "",
      start_time: box.start_time,
      status: box.status,
      home_team_id: box.home_team.team_id,
      home_team_name: box.home_team.team_name,
      home_team_abbreviation: box.home_team.team_abbreviation,
      home_team_score: box.home_team.score,
      away_team_id: box.away_team.team_id,
      away_team_name: box.away_team.team_name,
      away_team_abbreviation: box.away_team.team_abbreviation,
      away_team_score: box.away_team.score,
    },
    today,
  );
}

export function boxSide(box: BoxScore, team: BoxTeam): BoxSide {
  const players = (box.traditional_players ?? []).filter((player) => player.team_id === team.team_id);
  const played = players.filter((player) => seconds(player.minutes) > 0);
  return {
    team,
    starters: played.filter((player) => player.start_position),
    bench: played
      .filter((player) => !player.start_position)
      .sort((a, b) => seconds(b.minutes) - seconds(a.minutes)),
    unused: players.filter((player) => seconds(player.minutes) === 0),
    totals: box.team_totals?.find((line) => line.team_id === team.team_id) ?? null,
    benchPoints: box.starter_bench?.find((line) => line.team_id === team.team_id && /bench/i.test(line.label))?.points ?? null,
  };
}

export type Period = { label: string; away: number; home: number };

// Points by period, only when they add up to the final score. Some games arrive with every
// period set to zero, which is worse than no line score at all.
export function periods(box: BoxScore): Period[] {
  const rows = (box.line_score ?? []).filter(
    (row): row is Period => typeof row.home === "number" && typeof row.away === "number",
  );
  if (!rows.length || rows.length !== box.line_score?.length) return [];
  const sum = (key: "home" | "away") => rows.reduce((total, row) => total + row[key], 0);
  return sum("home") === box.home_team.score && sum("away") === box.away_team.score ? rows : [];
}

export const advancedById = (box: BoxScore): Map<number, AdvancedPlayer> =>
  new Map((box.advanced_players ?? []).map((player) => [player.player_id, player]));

// "Shai Gilgeous-Alexander" -> "S. Gilgeous-Alexander", for the phone's narrow name column.
// First names that are already initials, like LJ and P.J., stay.
export function shortName(name: string): string {
  const [first, ...rest] = name.trim().split(/\s+/);
  if (!rest.length || /^(\p{Lu}\.?){2,3}$/u.test(first)) return name.trim();
  return `${first[0]}. ${rest.join(" ")}`;
}
