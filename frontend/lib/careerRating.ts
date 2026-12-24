import type { SeasonLine } from "@/lib/career";

// ShAI's own 58-98 career score. It rewards current production, long peaks, All-Star
// seasons and titles. It is an opinion, not an official statistic, and the page says so.
const PRIME_GAMES = 50;

export function careerRating(lines: SeasonLine[], honors: { allStars: number; titles: number }): number | null {
  const current = lines[0]?.perGame;
  if (!current) return null;
  const { points, rebounds, assists, steals, blocks, minutes } = current;
  // Stats the league did not record yet would count as zeros and rate Wilt as a role player.
  if (points === null || rebounds === null || assists === null || steals === null || blocks === null || minutes === null) return null;
  const impact = points * 1.25 + assists * 1.4 + rebounds * 0.95 + (steals + blocks) * 2.4 + Math.max(0, minutes - 26) * 0.7;

  const primeSeasons = lines.filter(({ perGame }) => {
    if (perGame.games < PRIME_GAMES) return false;
    const [pts, reb, ast] = [perGame.points ?? 0, perGame.rebounds ?? 0, perGame.assists ?? 0];
    return pts >= 24 || (pts >= 20 && ast >= 8) || (pts >= 18 && (reb >= 10 || ast >= 10));
  }).length;
  const peakScoring = Math.max(...lines.map(({ perGame }) => perGame.points ?? 0));

  const score =
    59 +
    Math.min(36, impact * 0.5) +
    Math.min(9, honors.allStars * 1.4) +
    (honors.titles ? Math.min(12, 6 + (honors.titles - 1) * 2.5) : -3) +
    Math.min(14, lines.length * 0.4 + primeSeasons) +
    Math.min(7, Math.max(0, peakScoring - 23) * 0.35) +
    Math.max(0, minutes - 34) * 0.2;
  return Math.max(63, Math.round(Math.min(honors.titles ? 98 : 95, score)));
}

export function careerTitle(rating: number): string | null {
  if (rating >= 98) return "GOAT status";
  if (rating >= 94) return "All-time great";
  if (rating >= 90) return "NBA legend";
  if (rating >= 84) return "Solid career";
  if (rating >= 75) return "Streets won't forget";
  return null;
}
