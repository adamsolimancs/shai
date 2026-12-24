import type { Metadata } from "next";
import Link from "next/link";
import DataFreshness from "@/components/DataFreshness";
import LocalGameTime from "@/components/LocalGameTime";
import ScoreCard from "@/components/ScoreCard";
import { buildTimeFallback, isFinalGame, parseGameDate, toDateKey } from "@/lib/gameUtils";
import { DEFAULT_SEASON, nbaFetchEnvelope } from "@/lib/nbaApi";
import { fetchRecentResults } from "@/lib/recentResults";

export const metadata: Metadata = {
  title: "NBA Scores and Results",
  description: "Follow the latest NBA scores, game status, schedules, and recent results.",
  alternates: { canonical: "/scores" },
  openGraph: { url: "/scores" },
};

type Game = {
  game_id: string;
  date: string;
  start_time?: string | null;
  home_team_name: string;
  home_team_score: number;
  away_team_name: string;
  away_team_score: number;
  status?: string | null;
  boxscore_href?: string;
};

type EnhancedGame = {
  id: string;
  rawDate: string;
  boxscoreHref: string;
  timeValue: string;
  dateKey: string;
  dateLabel: string;
  timeFallback: string;
  showTime: boolean;
  status?: string;
  isFinal: boolean;
  home: { name: string; score: number };
  away: { name: string; score: number };
  winner: "home" | "away" | "even";
  margin: number;
  totalPoints: number;
};

const DATE_FORMATTER = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "short", day: "numeric" });
const DATE_ONLY_FORMATTER = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const NBA_DATE_KEY_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function getNbaDateKey(value = new Date()): string {
  return NBA_DATE_KEY_FORMATTER.format(value);
}

function enhanceGame(game: Game): EnhancedGame {
  const date = parseGameDate(game.date);
  const homeScore = Number.isFinite(game.home_team_score) ? game.home_team_score : 0;
  const awayScore = Number.isFinite(game.away_team_score) ? game.away_team_score : 0;
  const margin = Math.abs(homeScore - awayScore);
  const totalPoints = homeScore + awayScore;
  let winner: "home" | "away" | "even" = "even";
  if (homeScore > awayScore) winner = "home";
  if (awayScore > homeScore) winner = "away";
  const status = game.status ?? undefined;
  const isFinal = isFinalGame(status, game.date, homeScore, awayScore);
  const showTime = !isFinal;
  const timeValue = isFinal ? game.date : game.start_time ?? game.date;

  return {
    id: game.game_id,
    rawDate: game.date,
    boxscoreHref: game.boxscore_href ?? `/boxscore/${game.game_id}`,
    timeValue,
    dateKey: toDateKey(date),
    dateLabel: DATE_FORMATTER.format(date),
    timeFallback: buildTimeFallback(game.date, showTime, DATE_ONLY_FORMATTER),
    showTime,
    status: status ?? (isFinal ? "Final" : undefined),
    isFinal,
    home: { name: game.home_team_name, score: homeScore },
    away: { name: game.away_team_name, score: awayScore },
    winner,
    margin,
    totalPoints,
  };
}

function groupGamesByDate(games: EnhancedGame[]): { date: string; label: string; games: EnhancedGame[] }[] {
  const map = new Map<string, { label: string; games: EnhancedGame[] }>();
  games.forEach((game) => {
    if (!map.has(game.dateKey)) {
      map.set(game.dateKey, { label: game.dateLabel, games: [] });
    }
    map.get(game.dateKey)!.games.push(game);
  });

  return [...map.entries()]
    .map(([date, value]) => ({ date, label: value.label, games: value.games }))
    .sort((a, b) => (a.date < b.date ? 1 : -1));
}

export default async function ScoresPage() {
  const nbaToday = getNbaDateKey();
  const hooprEnabled = process.env.HOOPR_POC_ENABLED === "true";
  const [gamesResult, tonightResult, hooprResult] = await Promise.allSettled([
    nbaFetchEnvelope<Game[]>(
      `/v1/games?season=${DEFAULT_SEASON}&page_size=36`,
      { cache: "no-store" },
    ),
    nbaFetchEnvelope<Game[]>(
      `/v1/games?season=${DEFAULT_SEASON}&date_from=${nbaToday}&date_to=${nbaToday}&page_size=24`,
      { cache: "no-store" },
    ),
    hooprEnabled ? fetchRecentResults() : null,
  ]);
  const hoopr = hooprResult.status === "fulfilled" ? hooprResult.value : null;
  const games = gamesResult.status === "fulfilled" ? gamesResult.value.data.map(enhanceGame) : [];
  const nbaFinalsByDate = new Map<string, number>();
  for (const game of games) {
    if (game.isFinal && game.home.score > 0 && game.away.score > 0) {
      nbaFinalsByDate.set(game.dateKey, (nbaFinalsByDate.get(game.dateKey) ?? 0) + 1);
    }
  }
  const slates = (hoopr?.data?.slates ?? []).filter(
    (slate) => (nbaFinalsByDate.get(slate.date) ?? 0) < slate.games.length,
  );
  const importedDates = new Set(slates.map(slate => slate.date));
  const importedGames = slates.flatMap(slate => slate.games.map((game): Game => ({
    game_id: `hoopr-${game.id}`,
    date: slate.date,
    home_team_name: game.home,
    home_team_score: game.homeScore,
    away_team_name: game.away,
    away_team_score: game.awayScore,
    status: "Final",
    boxscore_href: `/stats-search?date=${slate.date}#game-${game.id}`,
  })));
  const tonightGames = tonightResult.status === "fulfilled" ? tonightResult.value.data : [];
  const enhanced = [...games.filter(game => !importedDates.has(game.dateKey)),
    ...importedGames.map(enhanceGame)];
  const tonightSlate = tonightGames
    .map(enhanceGame)
    .filter((game) => game.dateKey === nbaToday && !game.isFinal)
    .sort((a, b) => parseGameDate(a.timeValue).getTime() - parseGameDate(b.timeValue).getTime());
  const grouped = groupGamesByDate(enhanced);

  return (
    <div className="space-y-12">
      <header className="space-y-2">
        <div>
          <p className="text-xs uppercase tracking-[0.5em] text-white/60">Season scoreboard</p>
          <h1 className="mt-3 text-4xl font-semibold text-white">Catch up on the latest NBA slate</h1>
        </div>
        {hooprEnabled && (
          <Link href="/stats-search" className="inline-block text-sm font-medium underline">
            Stats search
          </Link>
        )}
      </header>
      <section className="space-y-6">
        <div className="flex items-center justify-between">
          <h2 className="text-2xl font-semibold text-white">Tonight&apos;s slate</h2>
          {tonightSlate.length > 0 ? <span className="text-xs uppercase tracking-[0.3em] text-white/60">{tonightSlate.length} {tonightSlate.length === 1 ? "game" : "games"}</span> : null}
        </div>
        <DataFreshness meta={tonightResult.status === "fulfilled" ? tonightResult.value.meta : undefined} />
        {tonightResult.status === "rejected" ? (
          <p role="alert">Tonight’s game data is unavailable. Please try again later.</p>
        ) : tonightSlate.length === 0 ? (
          <div className="rounded-3xl border border-white/10 bg-slate-950/40 p-8 text-sm text-white/70">
            No upcoming or live games on tonight&apos;s slate.
          </div>
        ) : (
          <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3 xl:mx-auto xl:max-w-6xl xl:justify-items-center">
            {tonightSlate.map((game) => {
              const hasScore = game.home.score > 0 || game.away.score > 0;
              return (
                <ScoreCard
                  key={`tonight-${game.id}`}
                  href={game.boxscoreHref}
                  prefetch={false}
                  className="w-full max-w-[360px]"
                  timeLabel={<LocalGameTime value={game.timeValue} fallback={game.timeFallback} showTime={true} />}
                  status={game.status}
                  isFinal={game.isFinal}
                  home={{ name: game.home.name, score: hasScore ? game.home.score : undefined }}
                  away={{ name: game.away.name, score: hasScore ? game.away.score : undefined }}
                  winner={game.winner}
                />
              );
            })}
          </div>
        )}
      </section>
      <section className="space-y-6">
        <div>
          <h2 className="text-2xl font-semibold text-white">Latest results</h2>
        </div>
        <DataFreshness meta={importedGames.length > 0 ? hoopr?.meta
          : gamesResult.status === "fulfilled" ? gamesResult.value.meta : undefined} />
        {gamesResult.status === "rejected" && grouped.length === 0 ? (
          <p role="alert">Latest results are unavailable. Please try again later.</p>
        ) : grouped.length === 0 ? (
          <div className="rounded-3xl border border-white/10 bg-slate-950/40 p-10 text-center text-white/70">
            No games found for {DEFAULT_SEASON}.
          </div>
        ) : (
          <div className="space-y-8">
            {grouped.map((group) => (
              <div key={group.date} className="space-y-4">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-semibold tracking-[0.3em] text-white/60">{group.label}</p>
                  <span className="text-xs uppercase text-white/60">{group.games.length} {group.games.length === 1 ? "game" : "games"}</span>
                </div>
                <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3 xl:mx-auto xl:max-w-6xl xl:justify-items-center">
                  {group.games.map((game) => (
                    <ScoreCard
                      key={game.id}
                      href={game.boxscoreHref}
                      prefetch={false}
                      className="w-full max-w-[360px]"
                      timeLabel={<LocalGameTime value={game.timeValue} fallback={game.timeFallback} showTime={game.showTime} />}
                      status={game.status}
                      isFinal={game.isFinal}
                      home={{ name: game.home.name, score: game.home.score }}
                      away={{ name: game.away.name, score: game.away.score }}
                      winner={game.winner}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
