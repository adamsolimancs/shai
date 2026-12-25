import type { LinkBook } from "@/lib/assistant/links";
import { easternDate } from "@/lib/dates";
import { decimal, percent } from "@/lib/format";
import type { GameSide, GameView } from "@/lib/games";
import type { Loaded, Meta } from "@/lib/statsCache";
import { teamFullName, teamHref, type Franchise } from "@/lib/teams";

// Building blocks for tool results: plain numbers with their units, no empty fields, and a
// clear difference between "there is none" and "we could not look".

// A failure the model should read and act on.
export class ToolProblem extends Error {}

export const unavailable = (what: string) =>
  new ToolProblem(`${what} could not be loaded right now. Tell the user the data is unavailable. Do not say that there is none, and do not answer from memory.`);

export function need<T>(result: Loaded<T>, what: string): { data: T; meta: Meta } {
  // These requests were checked before they were sent, so a "no such thing" here is a fault
  // on our side and says nothing about the data.
  if (result.state !== "ok" || result.data == null) throw unavailable(what);
  return result;
}

// One decimal, the way the league prints it.
export function one(value: number | null | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Number(decimal(value)) : undefined;
}

export function pct(value: number | null | undefined): string | undefined {
  return typeof value === "number" && Number.isFinite(value) ? `${percent(value)}%` : undefined;
}

export function shots(made: number | null | undefined, attempted: number | null | undefined): string | undefined {
  return typeof made === "number" && typeof attempted === "number" ? `${Math.round(made)}-${Math.round(attempted)}` : undefined;
}

type Counting = Partial<Record<"minutes" | "points" | "rebounds" | "assists" | "steals" | "blocks" | "turnovers", number | null>>;

export const counting = (row: Counting) => ({
  minutes: one(row.minutes),
  points: one(row.points),
  rebounds: one(row.rebounds),
  assists: one(row.assists),
  steals: one(row.steals),
  blocks: one(row.blocks),
  turnovers: one(row.turnovers),
});

export function source(meta: Meta) {
  const date = meta.as_of ? new Date(meta.as_of) : null;
  return {
    as_of: date && !Number.isNaN(date.getTime()) ? easternDate(date) : undefined,
    late: meta.stale ? "This data is older than usual. Say so." : undefined,
    note: meta.note?.trim() || undefined,
  };
}

export function linkPlayer(links: LinkBook, id: number, name: string, detail?: string | null): string {
  return links.add({ type: "player", href: `/players/${id}`, playerId: id, name, ...(detail ? { detail } : {}) });
}

export function linkTeam(links: LinkBook, team: Franchise, detail?: string): string {
  return links.add({ type: "team", href: teamHref(team), teamId: team.id, name: teamFullName(team), ...(detail ? { detail } : {}) });
}

const tipOff = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});

function status(game: GameView, today: string): string {
  if (game.statusText) return game.statusText;
  return game.date < today ? "Played, but the result is not in yet" : "Not played yet";
}

export function describeGame(links: LinkBook, game: GameView, today = easternDate()) {
  const side = ({ id, name, abbreviation, score }: GameSide) => ({
    teamId: id, name, abbreviation, score: game.hasScore ? score : null,
  });
  // Only a game that has been played has a box score to open. Before that, its day has a page.
  const path = game.phase !== "final" && game.phase !== "live" ? links.addWithoutCard(`/scores?date=${game.date}`) : links.add({
    type: "game",
    href: `/boxscore/${game.id}`,
    gameId: game.id,
    date: game.date,
    status: game.statusText,
    startTime: game.startTime,
    away: side(game.away),
    home: side(game.home),
  });
  const start = game.startTime ? new Date(game.startTime) : null;
  const upcoming = game.phase === "scheduled" && game.date >= today;
  return {
    date: game.date,
    away: game.away.name,
    home: game.home.name,
    status: status(game, today),
    score: game.hasScore ? `${game.away.name} ${game.away.score}, ${game.home.name} ${game.home.score}` : undefined,
    winner: game.away.won ? game.away.name : game.home.won ? game.home.name : undefined,
    tip_off: upcoming && start && !Number.isNaN(start.getTime()) ? tipOff.format(start) : undefined,
    competition: game.note || undefined,
    path,
  };
}

// About 3,500 tokens. Every tool limits its rows, so this is only a backstop for the bill.
const MAX_CHARS = 12_000;

// JSON without empty fields. Too long a result loses rows from its longest list, and says so.
export function printResult(result: Record<string, unknown>): string {
  const print = (value: unknown) => JSON.stringify(value, (_, field) => field ?? undefined);
  let current = result;
  let text = print(current);
  while (text.length > MAX_CHARS) {
    const lists = Object.entries(current).filter((entry): entry is [string, unknown[]] => Array.isArray(entry[1]) && entry[1].length > 1);
    if (!lists.length) throw new ToolProblem("That is too much data for one lookup. Ask for less.");
    const [name, rows] = lists.toSorted((a, b) => print(b[1]).length - print(a[1]).length)[0];
    current = { ...current, [name]: rows.slice(0, Math.floor(rows.length * 0.7)), shortened: `The list "${name}" is longer than shown here.` };
    text = print(current);
  }
  return text;
}
