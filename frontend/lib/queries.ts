import "server-only";

import { cache } from "react";

import { addDays, easternDate, weekOf } from "@/lib/dates";
import { NbaApiError, nbaFetchEnvelope } from "@/lib/nbaApi";
import { seasonForDate, seasonForGameDate, seasonStartYear, type SeasonType } from "@/lib/seasons";
import { dataOr, hasContent, loadStats, readStats, remember, type Loaded } from "@/lib/statsCache";
import type {
  Award,
  BoxScore,
  CareerRow,
  Game,
  GameLogRow,
  Leader,
  NewsArticle,
  PlayerBio,
  PlayerInfo,
  PlayerStats,
  Standing,
  TeamDetail,
  TeamSeason,
  TeamStats,
} from "@/lib/types";
import { containsBannedTerm, slugifySegment, unslugifySegment } from "@/lib/utils";

const MAX_PAGE = 200;

export function currentSeason(): string {
  return process.env.NBA_DEFAULT_SEASON?.trim() || seasonForDate(new Date(`${easternDate()}T00:00:00Z`));
}

function query(path: string, params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(name, String(value));
  }
  return `${path}?${search}`;
}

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
    { tags: ["scores"], key: `rolling-slate:${season}` },
  );
});

// Newest results first. Covers breaks longer than the rolling slate.
export const getLatestGames = cache((season: string): Promise<Loaded<Game[]>> =>
  loadStats<Game[]>(query("/v1/games", { season, page_size: 40 }), { tags: ["scores"] }),
);

export const getWeekGames = cache((date: string): Promise<Loaded<Game[]>> => {
  const week = weekOf(date);
  return loadStats<Game[]>(gamesBetween(seasonForGameDate(date), week[0], week[6]), { tags: ["scores"] });
});

export const getBoxScore = cache((gameId: string): Promise<Loaded<BoxScore>> =>
  loadStats<BoxScore>(`/v1/boxscores/${encodeURIComponent(gameId)}`, { tags: ["scores"] }),
);

export const getStandings = cache((season: string): Promise<Loaded<Standing[]>> =>
  loadStats<Standing[]>(query("/v1/league_standings", { season }), { tags: ["standings"] }),
);

export const getTeamStats = cache((season: string): Promise<Loaded<TeamStats[]>> =>
  loadStats<TeamStats[]>(query("/v1/teams/stats", { season, per_mode: "PerGame" }), { tags: ["teams"] }),
);

export const getLeaders = cache(
  (stat: string, season: string, seasonType: SeasonType, limit: number): Promise<Loaded<Leader[]>> =>
    loadStats<Leader[]>(
      query("/v1/league/leaders", {
        season,
        season_type: seasonType,
        per_mode: "PerGame",
        stat_category: stat,
        limit,
      }),
      { tags: ["leaders"] },
    ),
);

export const getNews = cache((): Promise<Loaded<NewsArticle[]>> =>
  loadStats<NewsArticle[]>("/v1/news", { tags: ["news"], revalidate: 1800 }),
);

// Team pages

export function seasonDateRange(season: string): { from: string; to: string } {
  const start = seasonStartYear(season);
  // The bubble finished on October 11, 2020; every other season is over by July.
  if (season === "2019-20") return { from: "2019-09-30", to: "2020-10-15" };
  return { from: `${start}-09-30`, to: `${start + 1}-08-01` };
}

export const getTeamGames = cache((teamId: number, season: string): Promise<Loaded<Game[]>> => {
  const { from, to } = seasonDateRange(season);
  return loadStats<Game[]>(
    query("/v1/games", { season, team_id: teamId, date_from: from, date_to: to, page_size: MAX_PAGE }),
    { tags: ["scores"] },
  );
});

export const getRoster = cache((teamId: number, season: string): Promise<Loaded<PlayerStats[]>> =>
  loadStats<PlayerStats[]>(
    query("/v1/players/stats", { season, team_id: teamId, per_mode: "PerGame", page_size: 50 }),
    { tags: ["players"] },
  ),
);

export const getTeamHistory = cache((teamId: number): Promise<Loaded<TeamSeason[]>> =>
  loadStats<TeamSeason[]>(query(`/v1/teams/${teamId}/history`, { limit: 50 }), { tags: ["teams"] }),
);

export const getTeamDetails = cache((teamId: number): Promise<Loaded<TeamDetail>> =>
  loadStats<TeamDetail>(`/v1/teams/${teamId}/details`, { tags: ["teams"] }),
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
};

async function readPlayerCore(id: number): Promise<PlayerCore> {
  const base = `/v1/players/${id}`;
  const [info, career, playoffs, awards, bio, resolved] = await Promise.all([
    readStats<PlayerInfo | null>(`${base}/info`),
    readStats<CareerRow[]>(query(`${base}/career`, { season_type: "Regular Season" })),
    readStats<CareerRow[]>(query(`${base}/career`, { season_type: "Playoffs" })),
    readStats<Award[]>(`${base}/awards`),
    readStats<PlayerBio | null>(query(`${base}/bio`, { season: currentSeason() })),
    readStats<{ player?: { name?: string | null } | null }>(query("/v1/resolve", { player: String(id) })),
  ]);
  const infoData = dataOr(info, null);
  const name = infoData?.display_name || dataOr(resolved, {}).player?.name || null;
  const careerData = dataOr(career, []) ?? [];

  // Nothing identified the player. That is an answer only if both lookups were answered.
  if (!name && !careerData.length) {
    if (info.state === "down" || career.state === "down" || resolved.state === "down") {
      throw new Error(`player ${id}: stats service unavailable`);
    }
    throw new NbaApiError(`player ${id} not found`, 404);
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
  };
}

export const getPlayerCore = cache(async (id: number): Promise<Loaded<PlayerCore>> => {
  try {
    const data = await remember(`player:${id}`, () => readPlayerCore(id), {
      tags: ["players"],
      keep: (player) => player.career.length > 0 && player.unavailable.length === 0,
    });
    return { state: "ok", data, meta: { source: "", as_of: null, stale: false } };
  } catch (error) {
    if (error instanceof NbaApiError && error.status === 404) return { state: "missing" };
    console.warn(`[stats] player ${id}: ${error instanceof Error ? error.message : String(error)}`);
    return { state: "down" };
  }
});

export const getGameLog = cache((id: number, season: string, seasonType: SeasonType): Promise<Loaded<GameLogRow[]>> =>
  loadStats<GameLogRow[]>(query(`/v1/players/${id}/gamelog`, { season, season_type: seasonType }), {
    tags: ["players"],
  }),
);

type NameMatch = { id: number | null };

// "/players/lebron-james" -> 2544. Two lookups have to agree before we say there is no
// such player: the name resolver answers "no match" while it is still loading its list.
export const findPlayerId = cache(async (slug: string): Promise<Loaded<NameMatch>> => {
  const meta = { source: "", as_of: null, stale: false };
  if (/^\d{1,10}$/.test(slug)) return { state: "ok", data: { id: Number(slug) }, meta };
  const name = unslugifySegment(slug);
  if (!name || containsBannedTerm(name)) return { state: "missing" };
  try {
    const match = await remember<NameMatch>(
      `player-name:${slug.toLowerCase()}`,
      async () => {
        const resolved = await nbaFetchEnvelope<{ player?: { id?: number | null } | null }>(
          query("/v1/resolve", { player: name }),
          { anonymous: true, cache: "no-store" },
        );
        if (resolved.data?.player?.id) return { id: resolved.data.player.id };
        if (name.length < 2) return { id: null };
        const suggested = await nbaFetchEnvelope<{ type: string; id: number; name: string }[]>(
          query("/v1/search/suggestions", { q: name.slice(0, 80), limit: 8 }),
          { anonymous: true, cache: "no-store" },
        );
        const hit = suggested.data.find(
          (entry) => entry.type === "player" && slugifySegment(entry.name) === slugifySegment(name),
        );
        return { id: hit?.id ?? null };
      },
      { tags: ["players"], keep: (value) => value.id !== null, revalidate: 86_400 },
    );
    return match.id === null ? { state: "missing" } : { state: "ok", data: match, meta };
  } catch (error) {
    if (error instanceof NbaApiError && error.status === 404) return { state: "missing" };
    console.warn(`[stats] name lookup: ${error instanceof Error ? error.message : String(error)}`);
    return { state: "down" };
  }
});

export { hasContent };
