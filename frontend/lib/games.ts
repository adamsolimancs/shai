import { addDays, easternDate, easternHour, tipOff } from "@/lib/dates";
import { isCurrentIdentity, teamByAbbreviation, teamById, type Franchise } from "@/lib/teams";
import type { Game } from "@/lib/types";

// "awaiting" has started, and its score is not in yet. Results come once a day, so that is
// every game from its tip-off until the next morning.
export type GamePhase = "final" | "live" | "scheduled" | "awaiting" | "off";

export type GameSide = {
  id: number | null;
  name: string;
  abbreviation: string;
  score: number | null;
  won: boolean;
  // Today's identity. Absent for the Seattle SuperSonics and other names a team no longer uses.
  franchise?: Franchise;
};

export type GameView = {
  id: string;
  date: string;
  startTime: string | null;
  phase: GamePhase;
  // "Final", "Final/OT", "Q3 04:12", "Awaiting score", "Postponed". Empty for a scheduled game.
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

type Timed = Pick<Game, "status" | "date" | "start_time" | "home_team_score" | "away_team_score">;

export function gamePhase(game: Timed, now = new Date()): GamePhase {
  const status = game.status?.trim() ?? "";
  if (FINAL.test(status)) return "final";
  if (OFF.test(status)) return "off";
  const isScheduled = SCHEDULED.test(status);
  if (!isScheduled && LIVE.test(status)) return "live";
  const date = game.date.slice(0, 10);
  const isPast = date < easternDate(now);
  // No usable status: a past game with a score is over, anything else has no result.
  const hasPoints = (game.home_team_score ?? 0) + (game.away_team_score ?? 0) > 0;
  if (!isScheduled && hasPoints && isPast) return "final";
  const start = tipOff(game.start_time, date);
  return (start ? start <= now : date && isPast) ? "awaiting" : "scheduled";
}

function statusText(game: Game, phase: GamePhase): string {
  const status = game.status?.trim() ?? "";
  if (phase === "final") {
    const overtime = status.match(/(\d*)\s*OT\s*(\d*)/i);
    if (!overtime) return "Final";
    const count = overtime[1] || overtime[2];
    return count && count !== "1" ? `Final/${count}OT` : "Final/OT";
  }
  if (phase === "awaiting") return "Awaiting score";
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
  const franchise = isCurrentIdentity(id, name, abbreviation) ? teamById(id) : id == null ? teamByAbbreviation(abbreviation) : undefined;
  return {
    id: id ?? franchise?.id ?? null,
    name: name?.trim() || franchise?.name || fallback,
    abbreviation: abbreviation?.trim() || franchise?.abbreviation || (name?.trim().slice(0, 3).toUpperCase() ?? ""),
    score: typeof score === "number" && Number.isFinite(score) ? score : null,
    franchise,
  };
};

export function toGameView(game: Game, now = new Date()): GameView {
  const phase = gamePhase(game, now);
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
export function groupByDate(games: Game[], now = new Date()): Slate[] {
  const days = new Map<string, Map<string, GameView>>();
  for (const game of games) {
    if (!game?.game_id || !game.date) continue;
    const view = toGameView(game, now);
    const day = days.get(view.date) ?? new Map<string, GameView>();
    day.set(view.id, view);
    days.set(view.date, day);
  }
  return [...days.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, entries]) => ({ date, games: [...entries.values()].sort(byTipOff) }));
}

// It is on or over, whether or not its score is in.
export const hasTippedOff = (game: GameView) => game.phase !== "scheduled" && game.phase !== "off";

const isCalledOff = (slate: Slate) => slate.games.every((game) => game.phase === "off");

// The newest day with a result, also when others of that day are still missing.
export function latestResults(slates: Slate[]): Slate | null {
  return slates.findLast((slate) => slate.games.some((game) => game.phase === "final")) ?? null;
}

// A day of games stays up until this long before the first tip-off of the next one, so it
// does not vanish at midnight while people are still looking for its scores.
const TAKEOVER_HOURS = 6;
// When no tip-off time is known, the day takes over at this hour in New York.
const MORNING_HOUR = 6;

// Of the games that go ahead.
export function firstAndLastTipOff(slate: Slate): [Date, Date] | null {
  const times = slate.games
    .flatMap((game) => (game.phase === "off" ? [] : (tipOff(game.startTime, game.date) ?? [])))
    .sort((a, b) => a.getTime() - b.getTime());
  return times.length ? [times[0], times.at(-1)!] : null;
}

function hasTakenOver(slate: Slate, now: Date): boolean {
  if (isCalledOff(slate)) return false;
  const [first] = firstAndLastTipOff(slate) ?? [];
  if (first) return now.getTime() >= first.getTime() - TAKEOVER_HOURS * 3_600_000;
  const today = easternDate(now);
  return slate.date < today || (slate.date === today && easternHour(now) >= MORNING_HOUR);
}

// The day of games to show right now, with or without its scores. It goes by tip-off times
// and not by the calendar, so it is the same one wherever the visitor is.
export function currentSlate(slates: Slate[], now = new Date()): Slate | null {
  return slates.findLast((slate) => hasTakenOver(slate, now)) ?? null;
}

export const hasScores = (slate: Slate) => slate.games.some((game) => game.hasScore);

// With or without its scores: a day can be taken over before its results are in, and people
// are looking for exactly those games.
export function previousSlate(slates: Slate[], before: string): Slate | null {
  return slates.findLast((slate) => slate.date < before && !isCalledOff(slate)) ?? null;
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
    .reduce((count, slate) => count + slate.games.filter((game) => game.phase === "awaiting").length, 0);
}
