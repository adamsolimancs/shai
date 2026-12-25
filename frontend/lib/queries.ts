import "server-only";

import { cache } from "react";

import { addDays, easternDate, weekOf } from "@/lib/dates";
import { visitorReader, type Reader } from "@/lib/backendHeaders";
import type { CacheTag } from "@/lib/cacheTags";
import { NbaApiError, nbaFetchEnvelope } from "@/lib/nbaApi";
import { seasonForDate, seasonForGameDate, seasonStartYear, type SeasonType } from "@/lib/seasons";
import {
  dataOr,
  loadStats,
  longestWait,
  MISSING_RESULT,
  readStats,
  remember,
  rememberMissing,
  StatsUnavailable,
  toFailure,
  type Loaded,
} from "@/lib/statsCache";
import type { RecentSlates } from "@/lib/statsSearch";
import type {
  Award,
  BoxScore,
  CareerRow,
  Game,
  GameLogRow,
  Leader,
  LeagueAward,
  NameMatch,
  NewsArticle,
  PlayerBio,
  PlayerGameRow,
  PlayerInfo,
  PlayerSeasonRow,
  PlayerStats,
  Standing,
  TeamDetail,
  TeamSeason,
  TeamStats,
  Video,
} from "@/lib/types";
import { containsBannedTerm, slugifySegment, unslugifySegment } from "@/lib/utils";
import { isGameDate, isGameId, isNameSlug, isSupportedSeason } from "@/lib/validate";

const MAX_PAGE = 200;

export function currentSeason(): string {
  return seasonForDate(new Date(`${easternDate()}T00:00:00Z`));
}

function query(path: string, params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(name, String(value));
  }
  return `${path}?${search}`;
}

// The current season is the app's own choice; any other season came from the visitor's URL.
const seasonReader = async (season: string): Promise<Reader> =>
  season === currentSeason() ? "shared" : visitorReader();

const gamesBetween = (season: string, from: string, to: string) =>
  query("/v1/games", { season, date_from: from, date_to: to, page_size: MAX_PAGE });

// A rolling two-week slate around today. The cache key is fixed, so the copy loaded on
// Monday still knows Tuesday's schedule if the backend is asleep on Tuesday.
export const SLATE_DAYS = 7;

export const getRollingSlate = cache((): Promise<Loaded<Game[]>> => {
  const season = currentSeason();
  return loadStats<Game[]>(
    () => {
      const today = easternDate();
      return gamesBetween(season, addDays(today, -SLATE_DAYS), addDays(today, SLATE_DAYS));
    },
    { reader: "shared", tags: ["scores"], key: `rolling-slate:${season}` },
  );
});

// Newest results first. Covers breaks longer than the rolling slate.
export const getLatestGames = cache((): Promise<Loaded<Game[]>> =>
  loadStats<Game[]>(query("/v1/games", { season: currentSeason(), page_size: 40 }), {
    reader: "shared",
    tags: ["scores"],
  }),
);

// Every June game of the current season, for the summer recap.
export const getFinalsGames = cache((): Promise<Loaded<Game[]>> => {
  const season = currentSeason();
  const year = seasonStartYear(season) + 1;
  return loadStats<Game[]>(gamesBetween(season, `${year}-06-01`, `${year}-06-30`), { reader: "shared", tags: ["scores"] });
});

// Box scores of the last three days with games, for the stats search.
export const getRecentSlates = cache((): Promise<Loaded<RecentSlates>> =>
  loadStats<RecentSlates>("/v1/slates/recent", { reader: "shared", tags: ["scores"] }),
);

export const getWeekGames = cache(async (date: string): Promise<Loaded<Game[]>> => {
  if (!isGameDate(date, currentSeason())) return MISSING_RESULT;
  const week = weekOf(date);
  return loadStats<Game[]>(gamesBetween(seasonForGameDate(date), week[0], week[6]), {
    reader: await visitorReader(),
    tags: ["scores"],
  });
});

export const getBoxScore = cache(async (gameId: string): Promise<Loaded<BoxScore>> => {
  if (!isGameId(gameId, currentSeason())) return MISSING_RESULT;
  const reader = await visitorReader();
  return rememberMissing(`boxscore:${gameId}`, () =>
    loadStats<BoxScore>(`/v1/boxscores/${gameId}`, { reader, tags: ["scores"] }),
  );
});

export const getStandings = cache(async (season: string): Promise<Loaded<Standing[]>> => {
  if (!isSupportedSeason(season, currentSeason())) return MISSING_RESULT;
  return loadStats<Standing[]>(query("/v1/league_standings", { season }), {
    reader: await seasonReader(season),
    tags: ["standings"],
  });
});

export const getTeamStats = cache(async (season: string): Promise<Loaded<TeamStats[]>> => {
  if (!isSupportedSeason(season, currentSeason())) return MISSING_RESULT;
  return loadStats<TeamStats[]>(query("/v1/teams/stats", { season, per_mode: "PerGame" }), {
    reader: await seasonReader(season),
    tags: ["teams"],
  });
});

export const LEADER_STATS = ["PTS", "REB", "AST", "STL", "BLK"] as const;
export type LeaderStat = (typeof LEADER_STATS)[number];

export const getLeaders = cache(
  async (stat: LeaderStat, season: string, seasonType: SeasonType, limit: 10 | 50): Promise<Loaded<Leader[]>> => {
    if (!isSupportedSeason(season, currentSeason())) return MISSING_RESULT;
    // Playoff leaders are only ever asked for through the URL, and are empty until April.
    const reader = seasonType === "Playoffs" ? await visitorReader() : await seasonReader(season);
    return loadStats<Leader[]>(
      query("/v1/league/leaders", {
        season,
        season_type: seasonType,
        per_mode: "PerGame",
        stat_category: stat,
        limit,
      }),
      { reader, tags: ["leaders"] },
    );
  },
);

export const getNews = cache((): Promise<Loaded<NewsArticle[]>> =>
  loadStats<NewsArticle[]>("/v1/news", { reader: "shared", tags: ["news"], revalidate: 1800 }),
);

// Team pages

export function seasonDateRange(season: string): { from: string; to: string } {
  const start = seasonStartYear(season);
  // The bubble finished on October 11, 2020; every other season is over by July.
  if (season === "2019-20") return { from: "2019-09-30", to: "2020-10-15" };
  return { from: `${start}-09-30`, to: `${start + 1}-08-01` };
}

// Team ids come from the fixed list in lib/teams.ts, so only the season is the visitor's.
export const getTeamGames = cache(async (teamId: number, season: string): Promise<Loaded<Game[]>> => {
  if (!isSupportedSeason(season, currentSeason())) return MISSING_RESULT;
  const { from, to } = seasonDateRange(season);
  return loadStats<Game[]>(
    query("/v1/games", { season, team_id: teamId, date_from: from, date_to: to, page_size: MAX_PAGE }),
    { reader: await seasonReader(season), tags: ["scores"] },
  );
});

export const getRoster = cache(async (teamId: number, season: string): Promise<Loaded<PlayerStats[]>> => {
  if (!isSupportedSeason(season, currentSeason())) return MISSING_RESULT;
  return loadStats<PlayerStats[]>(
    query("/v1/players/stats", { season, team_id: teamId, per_mode: "PerGame", page_size: 50 }),
    { reader: await seasonReader(season), tags: ["players"] },
  );
});

export const getTeamHistory = cache((teamId: number): Promise<Loaded<TeamSeason[]>> =>
  loadStats<TeamSeason[]>(query(`/v1/teams/${teamId}/history`, { limit: 50 }), { reader: "shared", tags: ["teams"] }),
);

export const getTeamDetails = cache((teamId: number): Promise<Loaded<TeamDetail>> =>
  loadStats<TeamDetail>(`/v1/teams/${teamId}/details`, { reader: "shared", tags: ["teams"] }),
);

// Player pages

export type PlayerCore = {
  id: number;
  name: string | null;
  info: PlayerInfo | null;
  bio: PlayerBio | null;
  career: CareerRow[];
  playoffs: CareerRow[];
  awards: Award[];
  // Sections whose request failed. The page says so instead of showing them as empty.
  unavailable: ("career" | "playoffs" | "awards")[];
  // How long the backend asked to wait before trying those again.
  retryAfter?: number;
};

async function readPlayerCore(id: number, reader: Reader): Promise<PlayerCore> {
  const base = `/v1/players/${id}`;
  const requests = await Promise.all([
    readStats<PlayerInfo | null>(`${base}/info`, reader),
    readStats<CareerRow[]>(query(`${base}/career`, { season_type: "Regular Season" }), reader),
    readStats<CareerRow[]>(query(`${base}/career`, { season_type: "Playoffs" }), reader),
    readStats<Award[]>(`${base}/awards`, reader),
    readStats<PlayerBio | null>(query(`${base}/bio`, { season: currentSeason() }), reader),
    readStats<{ player?: { name?: string | null } | null }>(query("/v1/resolve", { player: String(id) }), reader),
  ]);
  const [info, career, playoffs, awards, bio, resolved] = requests;
  const infoData = dataOr(info, null);
  const name = infoData?.display_name || dataOr(resolved, {}).player?.name || null;
  const careerData = dataOr(career, []) ?? [];

  if (!name && !careerData.length) {
    // The backend answers 503 when its database is down, so empty answers are a real "no".
    // One failed lookup is enough to doubt it.
    if ([info, career, resolved].every((result) => result.state !== "down")) {
      throw new NbaApiError(`player ${id} not found`, 404);
    }
    throw new StatsUnavailable("stats service unavailable", longestWait(requests));
  }
  const sections = { career, playoffs, awards };
  return {
    id,
    name,
    info: infoData,
    bio: dataOr(bio, null),
    career: careerData,
    playoffs: dataOr(playoffs, []) ?? [],
    awards: dataOr(awards, []) ?? [],
    unavailable: (Object.keys(sections) as (keyof typeof sections)[]).filter(
      (section) => sections[section].state === "down",
    ),
    retryAfter: longestWait(Object.values(sections)),
  };
}

const NO_META = { source: "", as_of: null, stale: false };

// `id` must come from parsePlayerId.
export const getPlayerCore = cache(async (id: number): Promise<Loaded<PlayerCore>> => {
  const reader = await visitorReader();
  return rememberMissing(`player:${id}`, async () => {
    try {
      const data = await remember(`player:${id}`, () => readPlayerCore(id, reader), {
        tags: ["players"],
        keep: (player) => player.career.length > 0 && player.unavailable.length === 0,
      });
      return { state: "ok", data, meta: NO_META };
    } catch (error) {
      return toFailure(error, `player ${id}`);
    }
  });
});

export const getGameLog = cache(
  async (id: number, season: string, seasonType: SeasonType): Promise<Loaded<GameLogRow[]>> => {
    if (!isSupportedSeason(season, currentSeason())) return MISSING_RESULT;
    return loadStats<GameLogRow[]>(query(`/v1/players/${id}/gamelog`, { season, season_type: seasonType }), {
      reader: await visitorReader(),
      tags: ["players"],
    });
  },
);

// "/players/lebron-james" -> 2544
export const findPlayerId = cache(async (rawName: string): Promise<Loaded<number>> => {
  const slug = slugifySegment(rawName);
  const name = unslugifySegment(slug);
  if (!isNameSlug(slug) || containsBannedTerm(name)) return MISSING_RESULT;
  const reader = await visitorReader();
  return rememberMissing(`player-name:${slug}`, async () => {
    try {
      const id = await remember<number>(
        `player-name:${slug}`,
        async () => {
          const resolved = await nbaFetchEnvelope<{ player?: { id?: number | null } | null }>(
            query("/v1/resolve", { player: name }),
            { reader, cache: "no-store" },
          );
          if (resolved.data?.player?.id) return resolved.data.player.id;
          throw new NbaApiError(`no player named ${slug}`, 404);
        },
        { tags: ["players"], keep: () => true, revalidate: 86_400 },
      );
      return { state: "ok", data: id, meta: NO_META };
    } catch (error) {
      return toFailure(error, "name lookup");
    }
  });
});

// League-wide lookups, for the assistant. The caller checks every value first, and the
// visitor chose them, so they use that visitor's budget.

type Filters = Record<string, string | number | undefined>;

const lookup = async <T>(path: string, params: Filters, tag: CacheTag): Promise<Loaded<T>> =>
  loadStats<T>(query(path, params), { reader: await visitorReader(), tags: [tag] });

export const findNames = (name: string) => lookup<NameMatch[]>("/v1/search/suggestions", { q: name, limit: 8 }, "players");

export const getPlayerSeasons = (filters: Filters) => lookup<PlayerSeasonRow[]>("/v1/stats/player-seasons", filters, "players");

export const getPlayerGames = (filters: Filters) => lookup<PlayerGameRow[]>("/v1/stats/player-games", filters, "scores");

export const getLeagueAwards = (filters: Filters) => lookup<LeagueAward[]>("/v1/awards", filters, "players");

export const getVideos = cache((): Promise<Loaded<Video[]>> =>
  loadStats<Video[]>("/v1/videos?limit=50", { reader: "shared", tags: ["news"], revalidate: 1800 }),
);
