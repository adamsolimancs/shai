import type { TeamBrief } from "@/components/teams/MyTeam";
import { ordinal } from "@/lib/format";
import { hasTippedOff, type GameView, type Slate } from "@/lib/games";
import { TEAMS } from "@/lib/teams";
import type { Standing } from "@/lib/types";

const sideOf = (game: GameView, teamId: number) => {
  const isHome = game.home.id === teamId;
  return { isHome, own: isHome ? game.home : game.away, other: isHome ? game.away : game.home };
};

const opponentOf = (game: GameView, teamId: number) => {
  const { isHome, other } = sideOf(game, teamId);
  return `${isHome ? "vs" : "at"} ${other.name}`;
};

function streakText(value: string | null | undefined): string | undefined {
  const match = value?.match(/^([WL])\s*(\d+)$/);
  return match ? `${match[1] === "W" ? "Won" : "Lost"} ${match[2]}` : undefined;
}

// A few facts for each of the 30 teams, small enough to send to the browser, which is the
// only place that knows which team this visitor follows.
export function buildTeamBriefs(standings: Standing[], slates: Slate[], today: string): TeamBrief[] {
  const games = slates.flatMap((slate) => slate.games);
  return TEAMS.map((team) => {
    const row = standings.find((entry) => entry.team_id === team.id);
    const own = games.filter((game) => game.home.id === team.id || game.away.id === team.id);
    const last = own.findLast((game) => game.phase === "final" && game.hasScore);
    const latest = own.findLast(hasTippedOff);
    const next = own.find((game) => game.phase === "scheduled" && game.date >= today);
    const brief: TeamBrief = { id: team.id };
    if (row) {
      brief.record = `${row.wins}-${row.losses}`;
      if (row.conference_rank) brief.place = `${ordinal(row.conference_rank)} in the ${team.conference}`;
      brief.streak = streakText(row.streak);
    }
    if (last) {
      const { own: us, other } = sideOf(last, team.id);
      brief.last = {
        gameId: last.id,
        date: last.date,
        won: us.won,
        text: `${us.won ? "Beat" : "Lost to"} ${other.name} ${Math.max(us.score!, other.score!)}-${Math.min(us.score!, other.score!)}`,
      };
    }
    if (latest?.phase === "awaiting") brief.awaiting = { date: latest.date, text: opponentOf(latest, team.id) };
    if (next) brief.next = { date: next.date, start: next.startTime, text: opponentOf(next, team.id) };
    return brief;
  });
}
