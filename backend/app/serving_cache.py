"""Serving cache keys and TTLs for Redis."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date
from typing import Any
from urllib.parse import quote

from .config import Settings
from .franchises import nba_today, season_for_date
from .utils import fold_name

HOUR = 60 * 60
DAY = 24 * HOUR


@dataclass(frozen=True)
class CacheTTLs:
    """Data changes once a day, so a cached copy may lag the daily refresh by its TTL.

    Workers also delete the current season's keys after a refresh. Keys without a season
    (career, info, history) are not deleted, hence one hour rather than a day.
    """

    scoreboard_live: int = 5
    scoreboard_recent: int = 60
    scoreboard_final: int = HOUR
    boxscore_live: int = 5
    boxscore_final: int = 12 * HOUR
    standings: int = 15 * 60
    teams: int = DAY
    team_details: int = DAY
    player_gamelog: int = HOUR
    players: int = HOUR
    player_bio: int = DAY
    player_awards: int = 6 * HOUR
    player_stats: int = 15 * 60
    player_info: int = HOUR
    player_career: int = HOUR
    team_history: int = HOUR
    league_leaders: int = 15 * 60
    team_stats: int = 15 * 60
    player_shots: int = 6 * HOUR
    supported_seasons: int = HOUR
    stat_queries: int = 15 * 60
    awards: int = 6 * HOUR
    past_season: int = DAY


TTLS = CacheTTLs()
LIVE_FRESHNESS_SECONDS = 15 * 60
DAILY_FRESHNESS_SECONDS = 36 * HOUR


def cache_prefix(settings: Settings) -> str:
    return settings.cache_key_prefix.rstrip(":")


def cache_key(settings: Settings, *parts: str) -> str:
    """Join the parts of a key, percent-encoding each one.

    No part can then contain the separator, so two lists of parts never give one key, and
    none can end in a suffix the cache reserves, such as ``:stale``.
    """
    return ":".join([cache_prefix(settings), *(quote(part, safe=" =") for part in parts)])


def _optional(value: str | None) -> str:
    """A caller's text as ``q=text``, so that it never equals ``all``, which means absent."""
    return f"q={value}" if value else "all"


def season_ttl(season: str, ttl: int) -> int:
    """Finished seasons no longer change, so keep them for at least a day."""
    return max(ttl, TTLS.past_season) if season < season_for_date(nba_today()) else ttl


def is_tipoff_time(status: str) -> bool:
    """Before tipoff the league publishes the start time as the status: "7:30 pm ET"."""
    return bool(re.search(r"\d\s*[ap]\.?m\b", status, re.IGNORECASE))


def game_freshness(data: Any) -> int | None:
    """Seconds a game observation stays current, given its games or one box score.

    A final score does not age. A game in progress does within minutes. Anything else
    follows the daily refresh, with half a day of slack.
    """
    rows = data if isinstance(data, list) else [data] if isinstance(data, dict) else []
    statuses = [str(row.get("status") or "") for row in rows]
    unfinished = [status for status in statuses if "final" not in status.lower()]
    if not unfinished:
        return None
    waiting = all(status in ("", "Scheduled") or is_tipoff_time(status) for status in unfinished)
    return DAILY_FRESHNESS_SECONDS if waiting else LIVE_FRESHNESS_SECONDS


def supported_seasons_key(settings: Settings) -> str:
    return cache_key(settings, "supported_seasons")


def scoreboard_key(settings: Settings, game_date: date | str) -> str:
    date_str = game_date if isinstance(game_date, str) else game_date.isoformat()
    return cache_key(settings, "scoreboard", date_str)


def recent_slates_key(settings: Settings) -> str:
    return cache_key(settings, "scoreboard", "recent-slates")


def boxscore_key(settings: Settings, game_id: str) -> str:
    return cache_key(settings, "boxscore", "v2", game_id)


def standings_key(settings: Settings, season: str, league_id: str, season_type: str) -> str:
    return cache_key(settings, "standings", season, league_id, season_type)


def teams_key(settings: Settings, season: str) -> str:
    return cache_key(settings, "teams", season)


def team_details_key(settings: Settings, team_id: int) -> str:
    return cache_key(settings, "team_details", str(team_id))


def player_gamelog_key(settings: Settings, player_id: int, season: str, season_type: str) -> str:
    season_type = (season_type or "Regular Season").strip()
    return cache_key(settings, "player_gamelog", str(player_id), season, season_type)


def players_key(
    settings: Settings,
    season: str,
    active: bool | None,
    search: str | None,
    page: int,
    page_size: int,
) -> str:
    # The workers clear "players:{season}:*", so the version comes after the season.
    active_part = "all" if active is None else ("active" if active else "inactive")
    search_part = _optional(fold_name(search or ""))
    return cache_key(
        settings, "players", season, "v2", active_part, search_part, f"{page}x{page_size}"
    )


def player_bio_key(settings: Settings, player_id: int, season: str) -> str:
    return cache_key(settings, "player_bio", str(player_id), season)


def player_awards_key(settings: Settings, player_id: int) -> str:
    return cache_key(settings, "player_awards", str(player_id))


def player_info_key(settings: Settings, player_id: int) -> str:
    return cache_key(settings, "player_info", str(player_id))


def player_career_key(settings: Settings, player_id: int, season_type: str) -> str:
    # v2 holds season totals; earlier payloads under this name held per-game averages.
    season_type = season_type or "Regular Season"
    return cache_key(settings, "player_career", "v2", str(player_id), season_type)


def player_shots_key(
    settings: Settings,
    player_id: int,
    season: str,
    team_id: int | None,
    date_from: str | None,
    date_to: str | None,
) -> str:
    team_part = "all" if team_id is None else str(team_id)
    return cache_key(
        settings,
        "player_shots",
        "v2",
        str(player_id),
        season,
        team_part,
        _optional(date_from),
        _optional(date_to),
    )


def team_history_key(settings: Settings, team_id: int, season_type: str, per_mode: str) -> str:
    return cache_key(settings, "team_history", str(team_id), season_type, per_mode)


def league_leaders_key(
    settings: Settings,
    season: str,
    season_type: str,
    per_mode: str,
    stat_category: str,
    limit: int,
) -> str:
    return cache_key(
        settings,
        "league_leaders",
        "v2",
        season,
        season_type,
        per_mode,
        stat_category,
        str(limit),
    )


def stat_query_key(settings: Settings, name: str, **options: object) -> str:
    """Key for a question with many optional parts, each written as name=value."""
    parts = (f"{option}={value}" for option, value in options.items() if value is not None)
    return cache_key(settings, name, *parts)


def team_stats_key(season: str, measure: str, per_mode: str) -> str:
    """The stored snapshot's key, shared with the ingestion workers."""
    return f"team_stats:{season}:{measure}:{per_mode}"


def derived_team_stats_key(settings: Settings, season: str, measure: str, per_mode: str) -> str:
    return cache_key(settings, "team_stats", season, measure, per_mode)


def player_stats_key(
    settings: Settings,
    season: str,
    season_type: str,
    measure: str,
    per_mode: str,
    team_id: int | None,
    page: str | None = None,
) -> str:
    parts = ["player_stats", season, season_type, measure, per_mode]
    parts.append("all" if team_id is None else str(team_id))
    if page:
        parts.append(page)
    return cache_key(settings, *parts)
