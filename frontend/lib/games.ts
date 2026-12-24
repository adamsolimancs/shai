import { addDays, easternDate } from "@/lib/dates";
import { teamByAbbreviation, teamById, type Franchise } from "@/lib/teams";
import type { Game } from "@/lib/types";

export type GamePhase = "final" | "live" | "scheduled" | "off";

export type GameSide = {
  id: number | null;
  name: string;
  abbreviation: string;
  score: number | null;
  won: boolean;
  franchise?: Franchise;
};

export type GameView = {
  id: string;
  date: string;
  startTime: string | null;
  phase: GamePhase;
  // "Final", "Final/OT", "Q3 04:12", "Postponed". Empty for a scheduled game.
  statusText: string;
  // "Preseason", "Playoffs, round 1, game 3", "NBA Cup final". Empty for a normal game.
  note: string;
  away: GameSide;
  home: GameSide;
  hasScore: boolean;
};

const FINAL = /final|game end|completed/i;
const OFF = /postponed|cancel|suspended/i;
const SCHEDULED = /^(scheduled|pre-?game|tbd|not started|upcoming)$|\b(am|pm)\b/i;
const LIVE = /^(q[1-4]|[1-4](st|nd|rd|th)\b|ot\d?|halftime|half|end\b|in progress|live)/i;

export function gamePhase(game: Pick<Game, "status" | "date" | "home_team_score" | "away_team_score">, today = easternDate()): GamePhase {
  const status = game.status?.trim() ?? "";
  if (FINAL.test(status)) return "final";
  if (OFF.test(status)) return "off";
  if (SCHEDULED.test(status)) return "scheduled";
  if (LIVE.test(status)) return "live";
  // No usable status: a past game with a score is over, anything else has not been played.
  const played = (game.home_team_score ?? 0) + (game.away_team_score ?? 0) > 0;
  return played && game.date < today ? "final" : "scheduled";
}

function statusText(game: Game, phase: GamePhase): string {
  const status = game.status?.trim() ?? "";
  if (phase === "final") {
    const overtime = status.match(/(\d*)\s*OT\s*(\d*)/i);
    if (!overtime) return "Final";
    const count = overtime[1] || overtime[2];
    return count && count !== "1" ? `Final/${count}OT` : "Final/OT";
  }
  return phase === "scheduled" ? "" : status;
}

const ROUND_NAMES = ["", "First round", "Conference semifinals", "Conference finals", "NBA Finals"];

// NBA game ids carry the competition in their first three digits, and playoff ids add
// round, series and game: 0042500401 is Finals game 1.
export function gameNote(gameId: string, seasonType?: string | null): string {
  const kind = gameId.slice(0, 3);
  if (kind === "001" || /pre.?season/i.test(seasonType ?? "")) return "Preseason";
  if (kind === "003") return "All-Star";
  if (kind === "005") return "Play-in";
  if (kind === "006") return "NBA Cup final";
  if (kind === "004") {
    const round = ROUND_NAMES[Number(gameId[7])];
    const number = Number(gameId[9]);
    return round && number ? `${round}, game ${number}` : "Playoffs";
  }
  return "";
}

const side = (
  id: number | null | undefined,
  name: string | null | undefined,
  abbreviation: string | null | undefined,
  score: number | null | undefined,
  fallback: string,
): Omit<GameSide, "won"> => {
  const byId = teamById(id);
  // Relocated or renamed franchises keep the id, so match the name before using today's identity.
  const franchise = byId && (!name || name.includes(byId.name)) ? byId : id == null ? teamByAbbreviation(abbreviation) : undefined;
  return {
    id: id ?? franchise?.id ?? null,
    name: name?.trim() || franchise?.name || fallback,
    abbreviation: abbreviation?.trim() || franchise?.abbreviation || (name?.trim().slice(0, 3).toUpperCase() ?? ""),
    score: typeof score === "number" && Number.isFinite(score) ? score : null,
    franchise,
  };
};

export function toGameView(game: Game, today = easternDate()): GameView {
  const phase = gamePhase(game, today);
  const away = side(game.away_team_id, game.away_team_name, game.away_team_abbreviation, game.away_team_score, "Away");
  const home = side(game.home_team_id, game.home_team_name, game.home_team_abbreviation, game.home_team_score, "Home");
  const hasScore = (phase === "final" || phase === "live") && away.score !== null && home.score !== null;
  const decided = phase === "final" && hasScore;
  return {
    id: game.game_id,
    date: game.date.slice(0, 10),
    startTime: game.start_time ?? null,
    phase,
    statusText: statusText(game, phase),
    note: gameNote(game.game_id, game.season_type),
    away: { ...away, won: decided && (away.score as number) > (home.score as number) },
    home: { ...home, won: decided && (home.score as number) > (away.score as number) },
    hasScore,
  };
}

export type Slate = { date: string; games: GameView[] };

const byTipOff = (a: GameView, b: GameView) =>
  (a.startTime ?? "").localeCompare(b.startTime ?? "") || a.id.localeCompare(b.id);

// One entry per calendar day, oldest first, games in tip-off order.
export function groupByDate(games: Game[], today = easternDate()): Slate[] {
  const days = new Map<string, Map<string, GameView>>();
  for (const game of games) {
    if (!game?.game_id || !game.date) continue;
    const view = toGameView(game, today);
    const day = days.get(view.date) ?? new Map<string, GameView>();
    day.set(view.id, view);
    days.set(view.date, day);
  }
  return [...days.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, entries]) => ({ date, games: [...entries.values()].sort(byTipOff) }));
}

const isDone = (game: GameView) => game.phase === "final" || game.phase === "off";

// The newest day that is completely finished. A day with one result in and others still
// missing is a half-loaded slate, not "last night"; it only counts if nothing better exists.
export function latestFinishedSlate(slates: Slate[], today = easternDate()): Slate | null {
  const withResults = slates.filter((slate) => slate.date <= today && slate.games.some((game) => game.phase === "final"));
  return withResults.findLast((slate) => slate.games.every(isDone)) ?? withResults.at(-1) ?? null;
}

export function nextSlate(slates: Slate[], after: string): Slate | null {
  return slates.find((slate) => slate.date > after && slate.games.some((game) => game.phase === "scheduled")) ?? null;
}

// Past games that should have a result by now. The daily job runs in the morning, so
// last night's games only count as late from the following noon.
export function overdueGames(slates: Slate[], today: string, hour: number): number {
  const cutoff = hour >= 12 ? today : addDays(today, -1);
  return slates
    .filter((slate) => slate.date < cutoff)
    .reduce((count, slate) => count + slate.games.filter((game) => game.phase === "scheduled" || game.phase === "live").length, 0);
}
