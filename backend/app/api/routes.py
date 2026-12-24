"""Versioned API routes."""

from __future__ import annotations

import logging
import re
from datetime import date
from typing import Annotated, Any, Literal, cast

import asyncpg
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status

from ..auth import require_api_key
from ..cache import CacheBackend
from ..cache_helpers import (
    ObservedData,
    get_or_set_cache,
    observation_is_stale,
    source_observed_at,
)
from ..config import Settings
from ..database import DatabaseClient as SupabaseClient
from ..dependencies import (
    get_cache_backend,
    get_database_client,
    get_nba_client,
    get_news_client,
    get_rate_limiter,
    get_resolver,
    get_service_rate_limiter,
    get_settings_dependency,
    get_shared_rate_limiter,
)
from ..rate_limit import RateLimiter
from ..resolvers import NameResolver
from ..schemas import (
    BoxScoreGame,
    CacheMeta,
    Envelope,
    Game,
    LeagueLeaderRow,
    LeagueStanding,
    MetaResponse,
    NewsArticle,
    PaginationMeta,
    Player,
    PlayerAward,
    PlayerBio,
    PlayerCareerStatsRow,
    PlayerGameLog,
    PlayerInfo,
    PlayerStatsRow,
    ResolveResult,
    SearchSuggestion,
    ShotLocation,
    Team,
    TeamDetail,
    TeamGameRow,
    TeamSeasonHistoryRow,
    TeamStatsRow,
    UserAccount,
    UserAccountProfileUpdate,
    UserAccountSyncRequest,
)
from ..services.nba import NBAStatsClient
from ..services.news import NewsService
from ..services.search import fetch_search_suggestions, search_resolver_catalog
from ..services.store import (
    fetch_boxscore,
    fetch_games,
    fetch_league_leaders,
    fetch_league_standings,
    fetch_observed_api_snapshot,
    fetch_player_awards,
    fetch_player_bio,
    fetch_player_career,
    fetch_player_gamelog_from_boxscores,
    fetch_player_info,
    fetch_player_stats,
    fetch_players,
    fetch_team_details,
    fetch_team_history,
    fetch_teams,
    fetch_user_account_by_auth_user_id,
    fetch_user_account_by_username,
    store_api_snapshot,
    update_user_account_profile,
    upsert_user_account,
)
from ..serving_cache import (
    TTLS,
    boxscore_key,
    league_leaders_key,
    player_awards_key,
    player_bio_key,
    player_career_key,
    player_gamelog_key,
    player_info_key,
    player_shots_key,
    player_stats_key,
    players_key,
    scoreboard_key,
    standings_key,
    team_details_key,
    team_history_key,
    team_stats_key,
    teams_key,
)
from ..utils import paginate, parse_date, validate_date_range, validate_season
from .responses import success

RateLimiterDep = Annotated[RateLimiter, Depends(get_rate_limiter)]
SharedRateLimiterDep = Annotated[RateLimiter, Depends(get_shared_rate_limiter)]
ServiceRateLimiterDep = Annotated[RateLimiter, Depends(get_service_rate_limiter)]
ApiKeyDep = Annotated[str, Depends(require_api_key)]
NBAClientDep = Annotated[NBAStatsClient, Depends(get_nba_client)]
NewsClientDep = Annotated[NewsService, Depends(get_news_client)]
SettingsDep = Annotated[Settings, Depends(get_settings_dependency)]
CacheDep = Annotated[CacheBackend, Depends(get_cache_backend)]
SupabaseDep = Annotated[SupabaseClient | None, Depends(get_database_client)]
ResolverDep = Annotated[NameResolver, Depends(get_resolver)]


async def authenticate_and_rate_limit(
    request: Request,
    api_key: ApiKeyDep,
    rate_limiter: RateLimiterDep,
    shared_rate_limiter: SharedRateLimiterDep,
    service_rate_limiter: ServiceRateLimiterDep,
) -> None:
    # The api_key dependency rejects a bad key before this body runs, so only the
    # authenticated service reaches a limiter or has its headers honored. The frontend
    # replaces client input with an HMAC of a trusted ingress IP.
    visitor = request.headers.get("x-shai-visitor-id", "")
    if re.fullmatch(r"[0-9a-f]{64}", visitor):
        # A visitor identity always wins, so the shared header cannot escape its budget.
        await rate_limiter.check(f"visitor:{visitor}")
    elif request.headers.get("x-shai-shared-read") == "1":
        await shared_rate_limiter.check(api_key)
    else:
        peer = request.client.host if request.client else "unknown"
        await rate_limiter.check(f"peer:{peer}")
    await service_rate_limiter.check(api_key)


router = APIRouter(prefix="/v1", dependencies=[Depends(authenticate_and_rate_limit)])
logger = logging.getLogger("data_source")
PLAYER_NAME_PLACEHOLDER_RE = re.compile(r"^Player\s+\d+$")


def _source_from_cache(cache_meta: CacheMeta | None, miss_source: str) -> str:
    if cache_meta and cache_meta.hit:
        return "redis"
    return miss_source


def _log_data_source(
    request: Request,
    source: str,
    cache_meta: CacheMeta | None = None,
) -> None:
    request.state.data_source = source
    request.state.data_as_of = cache_meta.as_of if cache_meta else None
    if cache_meta:
        request.state.cache_hit = cache_meta.hit
        request.state.cache_stale = cache_meta.stale
    payload: dict[str, Any] = {"source": source}
    if cache_meta:
        payload["cache_hit"] = cache_meta.hit
        payload["cache_stale"] = cache_meta.stale
    logger.info(
        f"{request.method} {request.url.path} SOURCE={source}",
        extra={
            "request_id": getattr(request.state, "request_id", None),
            "path": request.url.path,
            "method": request.method,
            "extra": payload,
        },
    )


def _apply_pagination_links(
    request: Request, pagination: dict[str, Any] | None
) -> PaginationMeta | None:
    if not pagination:
        return None
    pagination_data = dict(pagination)
    if pagination_data.get("next"):
        pagination_data["next_url"] = str(
            request.url.include_query_params(page=pagination_data["next"])
        )
    if pagination_data.get("prev"):
        pagination_data["prev_url"] = str(
            request.url.include_query_params(page=pagination_data["prev"])
        )
    return PaginationMeta(**pagination_data)


def _parse_game_date(value: Any) -> date | None:
    if isinstance(value, date):
        return value
    if isinstance(value, str):
        cleaned = value.split("T", 1)[0]
        try:
            return date.fromisoformat(cleaned)
        except ValueError:
            return None
    return None


def _season_for_date(value: date) -> str:
    start_year = value.year if value.month >= 10 else value.year - 1
    return f"{start_year}-{str((start_year + 1) % 100).zfill(2)}"


def _sort_games_desc(data: list[Any]) -> list[Any]:
    if len(data) < 2:
        return data

    def key(item: Any) -> date:
        raw = getattr(item, "date", None)
        if raw is None and isinstance(item, dict):
            raw = item.get("date")
        parsed = _parse_game_date(raw)
        return parsed or date.min

    return sorted(data, key=key, reverse=True)


def _latest_game_date(data: list[Any]) -> date | None:
    latest: date | None = None
    for item in data:
        raw = getattr(item, "date", None)
        if raw is None and isinstance(item, dict):
            raw = item.get("date")
        parsed = _parse_game_date(raw)
        if parsed and (latest is None or parsed > latest):
            latest = parsed
    return latest


def _allow_nocache(request: Request, settings: Settings, nocache: bool) -> bool:
    if not nocache:
        return False
    admin_key = request.headers.get("x-admin-key")
    return bool(settings.admin_api_key and admin_key == settings.admin_api_key)


def _require_supabase_client(supabase: SupabaseClient | None) -> SupabaseClient:
    if supabase is not None:
        return supabase
    raise HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail={
            "code": "DB_UNAVAILABLE",
            "message": "Account storage is unavailable right now.",
            "retryable": True,
        },
    )


def _first_non_empty_text(value: Any) -> str | None:
    if isinstance(value, str):
        trimmed = value.strip()
        return trimmed or None
    return None


def _normalize_email(value: Any) -> str | None:
    text = _first_non_empty_text(value)
    return text.lower() if text else None


async def _resolve_user_account_auth_user_id(
    supabase: SupabaseClient,
    payload: UserAccountSyncRequest,
) -> str:
    del supabase
    auth_user_id = _first_non_empty_text(payload.auth_user_id)
    if not auth_user_id:
        raise ValueError("auth_user_id is required")
    return auth_user_id


async def _read_snapshot_cache(
    *,
    request: Request,
    cache: CacheBackend,
    supabase: SupabaseClient | None,
    key: str,
    ttl: int,
    nocache: bool = False,
) -> tuple[Any | None, CacheMeta]:
    if not supabase:
        return None, CacheMeta()
    data, cache_meta = await get_or_set_cache(
        cache=cache,
        redis_client=request.app.state.redis,
        key=key,
        ttl=ttl,
        fetcher=lambda: fetch_observed_api_snapshot(supabase, key),
        nocache=nocache,
    )
    return data, cache_meta


async def _store_snapshot(
    supabase: SupabaseClient | None,
    key: str,
    payload: Any,
) -> None:
    if not supabase:
        return
    try:
        await store_api_snapshot(supabase, key, payload)
    except Exception:
        logger.exception("snapshot upsert failed", extra={"cache_key": key})


def _row_value(row: Any, key: str) -> Any:
    if isinstance(row, dict):
        return row.get(key)
    return getattr(row, key, None)


def _row_to_dict(row: Any) -> dict[str, Any]:
    if isinstance(row, dict):
        return dict(row)
    if hasattr(row, "model_dump"):
        return dict(row.model_dump())
    return dict(row)


def _normalize_player_stats_names(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    normalized: list[dict[str, Any]] = []
    for row in rows:
        player_name = str(row.get("player_name") or "").strip()
        if player_name:
            normalized.append(row)
            continue
        player_id = row.get("player_id")
        fallback_name = f"Player {player_id}" if player_id not in (None, "") else "Unknown player"
        normalized.append({**row, "player_name": fallback_name})
    return normalized


def _is_placeholder_player_name(value: Any) -> bool:
    if value is None:
        return False
    text = str(value).strip()
    return bool(PLAYER_NAME_PLACEHOLDER_RE.match(text))


def _needs_shooting(data: list[Any]) -> bool:
    for row in data:
        if (
            _row_value(row, "field_goals_made") is None
            or _row_value(row, "field_goals_attempted") is None
            or _row_value(row, "three_point_made") is None
            or _row_value(row, "three_point_attempted") is None
            or _row_value(row, "field_goal_pct") is None
            or _row_value(row, "three_point_pct") is None
        ):
            return True
    return False


def _filter_player_gamelog_rows(
    data: list[Any],
    *,
    date_from: date | None,
    date_to: date | None,
) -> list[Any]:
    if date_from is None and date_to is None:
        return data
    filtered: list[Any] = []
    for row in data:
        parsed = _parse_game_date(_row_value(row, "game_date"))
        if parsed is None:
            continue
        if date_from and parsed < date_from:
            continue
        if date_to and parsed > date_to:
            continue
        filtered.append(row)
    return filtered


ADVANCED_BOX_SCORE_FIELDS = (
    "offensive_rating",
    "defensive_rating",
    "net_rating",
    "usage_pct",
    "true_shooting_pct",
    "effective_fg_pct",
    "assist_pct",
    "assist_to_turnover",
    "rebound_pct",
    "offensive_rebound_pct",
    "defensive_rebound_pct",
    "pace",
    "pace_per40",
    "possessions",
    "pie",
)


def _has_advanced_boxscore_metrics(rows: list[Any]) -> bool:
    for row in rows:
        if any(_row_value(row, field) is not None for field in ADVANCED_BOX_SCORE_FIELDS):
            return True
    return False


def _needs_boxscore_advanced(data: Any) -> bool:
    rows = _row_value(data, "advanced_players")
    if not isinstance(rows, list) or not rows:
        return True
    return not _has_advanced_boxscore_metrics(rows)


BOXSCORE_UPSTREAM_LIST_FIELDS = (
    "team_totals",
    "starter_bench",
    "traditional_players",
    "advanced_players",
)


def _boxscore_rows(data: Any, field: str) -> list[Any]:
    rows = _row_value(data, field)
    return rows if isinstance(rows, list) else []


def _needs_boxscore_enrichment(data: Any) -> bool:
    return (
        not _boxscore_rows(data, "traditional_players")
        or not _boxscore_rows(data, "team_totals")
        or not _boxscore_rows(data, "starter_bench")
        or _needs_boxscore_advanced(data)
    )


def _merge_boxscore_payload(database_data: Any, upstream_data: Any) -> dict[str, Any]:
    database_payload = _row_to_dict(database_data)
    upstream_payload = _row_to_dict(upstream_data)
    merged = {**upstream_payload, **database_payload}

    for field in BOXSCORE_UPSTREAM_LIST_FIELDS:
        upstream_rows = _boxscore_rows(upstream_payload, field)
        if upstream_rows:
            merged[field] = [_row_to_dict(row) for row in upstream_rows]

    for field in ("officials", "line_score"):
        if not _boxscore_rows(database_payload, field) and _boxscore_rows(upstream_payload, field):
            merged[field] = upstream_payload[field]

    for field in ("summary", "arena", "attendance", "game_date", "start_time"):
        if merged.get(field) in (None, "") and upstream_payload.get(field) not in (None, ""):
            merged[field] = upstream_payload[field]

    for field in ("home_team", "away_team"):
        team = merged.get(field)
        if not isinstance(team, dict) or not team.get("team_id"):
            merged[field] = upstream_payload.get(field, team)

    return merged


def _boxscore_cache_ttl(data: Any) -> int:
    status_text = str(_row_value(data, "status") or "").strip().lower()
    return TTLS.boxscore_final if "final" in status_text else TTLS.boxscore_live


def _boxscore_not_found() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail={
            "code": "BOX_SCORE_NOT_FOUND",
            "message": "Boxscore unavailable in cache or database.",
            "retryable": False,
        },
    )


@router.get("/poc/last-night", response_model=Envelope[dict[str, Any] | None])
async def last_night_snapshot(
    request: Request, supabase: SupabaseDep
) -> Envelope[dict[str, Any] | None]:
    client = _require_supabase_client(supabase)
    snapshot = await fetch_observed_api_snapshot(client, "hoopr:last-night")
    _log_data_source(request, "database")
    request.state.data_as_of = snapshot.observed_at
    return success(request, snapshot.data if isinstance(snapshot.data, dict) else None)


@router.get("/meta", response_model=Envelope[MetaResponse])
async def meta(request: Request, client: NBAClientDep) -> Envelope[MetaResponse]:
    payload = await client.get_meta()
    _log_data_source(request, "api")
    return success(request, payload)


@router.get("/user-accounts/by-auth-user/{auth_user_id}", response_model=Envelope[UserAccount])
async def user_account_by_auth_user(
    request: Request,
    auth_user_id: str,
    supabase: SupabaseDep,
) -> Envelope[UserAccount]:
    client = _require_supabase_client(supabase)
    account = await fetch_user_account_by_auth_user_id(client, auth_user_id=auth_user_id)
    if account is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={
                "code": "NOT_FOUND",
                "message": "Account not found.",
                "retryable": False,
            },
        )
    return success(request, UserAccount(**account))


@router.patch("/user-accounts/by-auth-user/{auth_user_id}", response_model=Envelope[UserAccount])
async def update_user_account(
    request: Request,
    auth_user_id: str,
    payload: UserAccountProfileUpdate,
    supabase: SupabaseDep,
) -> Envelope[UserAccount]:
    client = _require_supabase_client(supabase)
    try:
        account = await update_user_account_profile(
            client,
            auth_user_id=auth_user_id,
            name=payload.name,
            username=payload.username,
        )
    except asyncpg.UniqueViolationError as error:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "CONFLICT",
                "message": "That username is already in use.",
                "retryable": False,
            },
        ) from error
    if account is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={
                "code": "NOT_FOUND",
                "message": "Account not found.",
                "retryable": False,
            },
        )
    return success(request, UserAccount(**account))


@router.get("/user-accounts/lookup", response_model=Envelope[UserAccount])
async def user_account_lookup(
    request: Request,
    username: Annotated[str, Query(min_length=1)],
    supabase: SupabaseDep,
) -> Envelope[UserAccount]:
    client = _require_supabase_client(supabase)
    account = await fetch_user_account_by_username(client, username=username)
    if account is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={
                "code": "NOT_FOUND",
                "message": "Account not found.",
                "retryable": False,
            },
        )
    return success(request, UserAccount(**account))


@router.post("/user-accounts/sync", response_model=Envelope[UserAccount])
async def sync_user_account(
    request: Request,
    payload: UserAccountSyncRequest,
    supabase: SupabaseDep,
) -> Envelope[UserAccount]:
    client = _require_supabase_client(supabase)
    try:
        auth_user_id = await _resolve_user_account_auth_user_id(client, payload)
        account = await upsert_user_account(
            client,
            auth_user_id=auth_user_id,
            email=payload.email,
            email_verified=payload.email_verified,
            name=payload.name,
            username=payload.username,
        )
    except ValueError as error:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={
                "code": "INVALID_REQUEST",
                "message": str(error),
                "retryable": False,
            },
        ) from error
    except asyncpg.UniqueViolationError as error:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": "CONFLICT",
                "message": "That username or email is already in use.",
                "retryable": False,
            },
        ) from error
    return success(request, UserAccount(**account))


@router.get("/news", response_model=Envelope[list[NewsArticle]])
async def news(
    request: Request,
    client: NewsClientDep,
    settings: SettingsDep,
) -> Envelope[list[NewsArticle]]:
    articles, cache_meta = await client.get_latest()
    default_source = "api" if settings.nba_api_calls_allowed else "db"
    _log_data_source(request, _source_from_cache(cache_meta, default_source), cache_meta)
    return success(request, articles, cache=cache_meta)


@router.get("/teams", response_model=Envelope[list[Team]])
async def teams(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
    season: str = Query(..., description="Season like 2024-25"),
    nocache: bool = Query(False, description="Bypass cache (admin only)."),
) -> Envelope[list[Team]]:
    validate_season(season)
    if supabase:
        nocache_allowed = _allow_nocache(request, settings, nocache)
        key = teams_key(settings, season)
        try:
            data, cache_meta = await get_or_set_cache(
                cache=cache,
                redis_client=request.app.state.redis,
                key=key,
                ttl=TTLS.teams,
                fetcher=lambda: fetch_teams(supabase),
                nocache=nocache_allowed,
            )
            if data or not settings.nba_api_calls_allowed:
                _log_data_source(request, _source_from_cache(cache_meta, "db"), cache_meta)
                return success(request, data or [], cache=cache_meta)
        except Exception:
            logger.exception("supabase teams fetch failed; falling back to nba api")
    if not settings.nba_api_calls_allowed:
        _log_data_source(request, "db", CacheMeta(hit=False, stale=False))
        return success(request, [], cache=CacheMeta(hit=False, stale=False))
    result = await client.get_teams(season)
    _log_data_source(request, _source_from_cache(result.cache, "api"), result.cache)
    return success(request, result.data, cache=result.cache)


@router.get("/search/suggestions", response_model=Envelope[list[SearchSuggestion]])
async def search_suggestions(
    request: Request,
    supabase: SupabaseDep,
    resolver: ResolverDep,
    q: str = Query(..., min_length=2, max_length=80),
    limit: int = Query(8, ge=1, le=20),
) -> Envelope[list[SearchSuggestion]]:
    query = q.strip()
    if len(query) < 2:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail={
                "code": "QUERY_TOO_SHORT",
                "message": "Search queries must contain at least two characters.",
                "retryable": False,
            },
        )

    if supabase:
        try:
            suggestions = await fetch_search_suggestions(supabase, query=query, limit=limit)
            _log_data_source(request, "db")
            return success(request, suggestions)
        except Exception:
            logger.exception("indexed search failed; falling back to resolver catalog")

    suggestions = search_resolver_catalog(resolver, query=query, limit=limit)
    _log_data_source(request, "memory")
    return success(request, suggestions)


@router.get("/league_standings", response_model=Envelope[list[LeagueStanding]])
async def league_standings(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
    season: str = Query(..., description="Season like 2024-25"),
    league_id: str = Query("00"),
    season_type: str = Query("Regular Season"),
    nocache: bool = Query(False, description="Bypass cache (admin only)."),
) -> Envelope[list[LeagueStanding]]:
    validate_season(season)
    use_table_fallback = (
        supabase and league_id == "00" and season_type.strip().lower() == "regular season"
    )
    if use_table_fallback:
        nocache_allowed = _allow_nocache(request, settings, nocache)
        key = standings_key(settings, season, league_id, season_type)
        try:
            data, cache_meta = await get_or_set_cache(
                cache=cache,
                redis_client=request.app.state.redis,
                key=key,
                ttl=TTLS.standings,
                fetcher=lambda: fetch_league_standings(cast(SupabaseClient, supabase), season),
                nocache=nocache_allowed,
            )
            if data or not settings.nba_api_calls_allowed:
                _log_data_source(request, _source_from_cache(cache_meta, "db"), cache_meta)
                return success(request, data or [], cache=cache_meta)
        except Exception:
            logger.exception("supabase league standings fetch failed; falling back to nba api")
    elif supabase:
        nocache_allowed = _allow_nocache(request, settings, nocache)
        key = standings_key(settings, season, league_id, season_type)
        try:
            data, cache_meta = await _read_snapshot_cache(
                request=request,
                cache=cache,
                supabase=supabase,
                key=key,
                ttl=TTLS.standings,
                nocache=nocache_allowed,
            )
            if data or not settings.nba_api_calls_allowed:
                _log_data_source(request, _source_from_cache(cache_meta, "db"), cache_meta)
                return success(request, data or [], cache=cache_meta)
        except Exception:
            logger.exception("standings snapshot fetch failed; falling back to nba api")
    if not settings.nba_api_calls_allowed:
        _log_data_source(request, "db", CacheMeta(hit=False, stale=False))
        return success(request, [], cache=CacheMeta(hit=False, stale=False))
    result = await client.get_league_standings(league_id, season, season_type)
    await _store_snapshot(
        supabase,
        standings_key(settings, season, league_id, season_type),
        [_row_to_dict(item) for item in result.data],
    )
    _log_data_source(request, _source_from_cache(result.cache, "api"), result.cache)
    return success(request, result.data, cache=result.cache)


@router.get("/players", response_model=Envelope[list[Player]])
async def players(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
    season: str = Query(...),
    search: str | None = Query(None, description="Case-insensitive substring filter"),
    active: bool | None = Query(None),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
) -> Envelope[list[Player]]:
    page_size = min(page_size, settings.pagination_max_page_size)
    if supabase:
        key = players_key(settings, season, active, search)
        try:
            data, cache_meta = await get_or_set_cache(
                cache=cache,
                redis_client=request.app.state.redis,
                key=key,
                ttl=TTLS.players,
                fetcher=lambda: fetch_players(
                    supabase,
                    active=active,
                    search=search,
                ),
            )
            if data or not settings.nba_api_calls_allowed:
                paged, pagination = paginate(data, page, page_size)
                pagination_meta = _apply_pagination_links(request, pagination.model_dump())
                _log_data_source(request, _source_from_cache(cache_meta, "db"), cache_meta)
                return success(request, paged, cache=cache_meta, pagination=pagination_meta)
        except Exception:
            logger.exception("supabase players fetch failed; falling back to nba api")
    if not settings.nba_api_calls_allowed:
        paged, pagination = paginate([], page, page_size)
        pagination_meta = _apply_pagination_links(request, pagination.model_dump())
        _log_data_source(request, "db", CacheMeta(hit=False, stale=False))
        return success(
            request,
            paged,
            cache=CacheMeta(hit=False, stale=False),
            pagination=pagination_meta,
        )
    players, cache_meta, api_pagination = await client.get_players(
        season, active, search, page, page_size
    )
    pagination_meta = _apply_pagination_links(request, api_pagination)
    _log_data_source(request, _source_from_cache(cache_meta, "api"), cache_meta)
    return success(request, players, cache=cache_meta, pagination=pagination_meta)


@router.get("/games", response_model=Envelope[list[Game | TeamGameRow]])
async def games(
    request: Request,
    settings: SettingsDep,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    season: str = Query(...),
    team_id: int | None = Query(None),
    team_abbr: str | None = Query(None),
    date_from: str | None = Query(None),
    date_to: str | None = Query(None),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
    per_team: bool = Query(False),
    nocache: bool = Query(False, description="Bypass cache (admin only)."),
) -> Envelope[list[Game | TeamGameRow]]:
    page_size = min(page_size, settings.pagination_max_page_size)
    start = parse_date(date_from, "date_from")
    end = parse_date(date_to, "date_to")
    validate_date_range(start, end)
    data: list[Any] = []
    cache_meta = CacheMeta(hit=False, stale=False)
    db_result_available = False
    source: str | None = None
    if supabase and not per_team:
        try:
            nocache_allowed = _allow_nocache(request, settings, nocache)
            use_scoreboard_cache = (
                not per_team
                and team_id is None
                and team_abbr is None
                and start is not None
                and end is not None
                and start == end
            )
            if use_scoreboard_cache and start is not None:
                key = scoreboard_key(settings, start)
                ttl = TTLS.scoreboard_live if start == date.today() else TTLS.scoreboard_final
                data, cache_meta = await get_or_set_cache(
                    cache=cache,
                    redis_client=request.app.state.redis,
                    key=key,
                    ttl=ttl,
                    fetcher=lambda: fetch_games(
                        supabase,
                        season=season,
                        date_from=start,
                        date_to=end,
                        team_id=team_id,
                        team_abbr=team_abbr,
                        per_team=per_team,
                    ),
                    nocache=nocache_allowed,
                )
                source = _source_from_cache(cache_meta, "db")
                db_result_available = True
            else:
                data = await fetch_games(
                    supabase,
                    season=season,
                    date_from=start,
                    date_to=end,
                    team_id=team_id,
                    team_abbr=team_abbr,
                    per_team=per_team,
                )
                as_of = source_observed_at(data)
                cache_meta = CacheMeta(
                    hit=False,
                    stale=observation_is_stale(as_of, TTLS.scoreboard_final),
                    as_of=as_of,
                )
                source = "db"
                db_result_available = True
        except Exception:
            logger.exception("supabase games fetch failed; falling back to nba api")
            data = []
            cache_meta = CacheMeta(hit=False, stale=False)
            db_result_available = False
            source = None
    if not data:
        if db_result_available:
            data = []
            source = source or "db"
        elif not settings.nba_api_calls_allowed:
            raise HTTPException(status_code=503, detail="Game data is unavailable")
        else:
            result = await client.get_games(
                season=season,
                team_id=team_id,
                team_abbr=team_abbr,
                date_from=start,
                date_to=end,
                per_team=per_team,
            )
            data = result.data
            cache_meta = result.cache
            source = _source_from_cache(cache_meta, "api")
    data = _sort_games_desc(data)
    if not per_team:
        paged, pagination = paginate(data, page, page_size)
        pagination_meta = _apply_pagination_links(request, pagination.model_dump())
        _log_data_source(request, source or "api", cache_meta)
        return success(request, paged, cache=cache_meta, pagination=pagination_meta)
    paged, pagination = paginate(data, page, page_size)
    pagination_meta = _apply_pagination_links(request, pagination.model_dump())
    _log_data_source(request, source or "api", cache_meta)
    return success(request, paged, cache=cache_meta, pagination=pagination_meta)


@router.get("/players/{player_id}/gamelog", response_model=Envelope[list[PlayerGameLog]])
async def player_gamelog(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
    player_id: int,
    season: str = Query(...),
    season_type: str = Query("Regular Season"),
    date_from: str | None = Query(None),
    date_to: str | None = Query(None),
    nocache: bool = Query(False, description="Bypass cache (admin only)."),
) -> Envelope[list[PlayerGameLog]]:
    start = parse_date(date_from, "date_from")
    end = parse_date(date_to, "date_to")
    validate_date_range(start, end)
    normalized_season_type = (season_type or "Regular Season").strip()
    snapshot_key = player_gamelog_key(settings, player_id, season, normalized_season_type)
    if normalized_season_type.lower() != "regular season":
        if supabase:
            try:
                data, cache_meta = await _read_snapshot_cache(
                    request=request,
                    cache=cache,
                    supabase=supabase,
                    key=snapshot_key,
                    ttl=TTLS.player_gamelog,
                    nocache=_allow_nocache(request, settings, nocache),
                )
                if data or not settings.nba_api_calls_allowed:
                    filtered = _filter_player_gamelog_rows(
                        data or [],
                        date_from=start,
                        date_to=end,
                    )
                    _log_data_source(request, _source_from_cache(cache_meta, "db"), cache_meta)
                    return success(request, filtered, cache=cache_meta)
            except Exception:
                logger.exception("player gamelog snapshot fetch failed; falling back to nba api")
        if not settings.nba_api_calls_allowed:
            _log_data_source(request, "db")
            return success(request, [], cache=CacheMeta(hit=False, stale=False))
        result = await client.get_player_gamelog(
            player_id,
            season,
            normalized_season_type,
            None,
            None,
        )
        filtered = _filter_player_gamelog_rows(result.data, date_from=start, date_to=end)
        await _store_snapshot(
            supabase,
            snapshot_key,
            [_row_to_dict(item) for item in result.data],
        )
        _log_data_source(request, _source_from_cache(result.cache, "api"), result.cache)
        return success(request, filtered, cache=result.cache)
    if supabase:
        try:
            data = await fetch_player_gamelog_from_boxscores(
                supabase,
                player_id=player_id,
                season=season,
                date_from=start,
                date_to=end,
            )
            if data:
                _log_data_source(request, "db")
                return success(
                    request,
                    [PlayerGameLog.model_validate(row) for row in data],
                    cache=CacheMeta(hit=False, stale=False),
                )
        except Exception:
            logger.exception("supabase player gamelog fetch failed; falling back to nba api")
    if not settings.nba_api_calls_allowed:
        _log_data_source(request, "db")
        return success(request, [], cache=CacheMeta(hit=False, stale=False))
    nocache_allowed = _allow_nocache(request, settings, nocache)
    key = snapshot_key

    async def fetcher() -> ObservedData:
        result = await client.get_player_gamelog(
            player_id,
            season,
            normalized_season_type,
            None,
            None,
        )
        return ObservedData(result.data, result.cache.as_of, result.cache.stale)

    data, cache_meta = await get_or_set_cache(
        cache=cache,
        redis_client=request.app.state.redis,
        key=key,
        ttl=TTLS.player_gamelog,
        fetcher=fetcher,
        nocache=nocache_allowed,
    )
    await _store_snapshot(supabase, key, [_row_to_dict(item) for item in data])
    filtered_data = _filter_player_gamelog_rows(data, date_from=start, date_to=end)
    if supabase and data:
        try:
            if _needs_shooting(filtered_data):
                fallback = await fetch_player_gamelog_from_boxscores(
                    supabase,
                    player_id=player_id,
                    season=season,
                    date_from=start,
                    date_to=end,
                )
                if fallback:
                    fallback_by_game = {
                        row.get("game_id"): row for row in fallback if row.get("game_id")
                    }
                    enriched: list[dict[str, Any]] = []
                    for row in filtered_data:
                        base = _row_to_dict(row)
                        fallback_row = fallback_by_game.get(base.get("game_id"))
                        if fallback_row:
                            if base.get("field_goals_made") is None:
                                base["field_goals_made"] = fallback_row.get("field_goals_made")
                            if base.get("field_goals_attempted") is None:
                                base["field_goals_attempted"] = fallback_row.get(
                                    "field_goals_attempted"
                                )
                            if base.get("three_point_made") is None:
                                base["three_point_made"] = fallback_row.get("three_point_made")
                            if base.get("three_point_attempted") is None:
                                base["three_point_attempted"] = fallback_row.get(
                                    "three_point_attempted"
                                )
                            if base.get("field_goal_pct") is None:
                                base["field_goal_pct"] = fallback_row.get("field_goal_pct")
                            if base.get("three_point_pct") is None:
                                base["three_point_pct"] = fallback_row.get("three_point_pct")
                        enriched.append(base)
                    _log_data_source(request, "db_enrich", cache_meta)
                    return success(
                        request,
                        [PlayerGameLog.model_validate(row) for row in enriched],
                        cache=cache_meta,
                    )
        except Exception:
            logger.exception("supabase player gamelog enrich failed; returning api result")
    if not data and supabase:
        try:
            fallback = await fetch_player_gamelog_from_boxscores(
                supabase,
                player_id=player_id,
                season=season,
                date_from=start,
                date_to=end,
            )
            if fallback:
                _log_data_source(request, "db_fallback")
                return success(
                    request,
                    [PlayerGameLog.model_validate(row) for row in fallback],
                    cache=CacheMeta(hit=False, stale=False),
                )
        except Exception:
            logger.exception("supabase player gamelog fallback failed; returning api result")
    _log_data_source(request, _source_from_cache(cache_meta, "api"), cache_meta)
    return success(request, filtered_data, cache=cache_meta)


@router.get("/players/{player_id}/career", response_model=Envelope[list[PlayerCareerStatsRow]])
async def player_career(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
    player_id: int,
    season_type: str = Query("Regular Season"),
) -> Envelope[list[PlayerCareerStatsRow]]:
    normalized_season_type = (season_type or "Regular Season").strip()
    key = player_career_key(settings, player_id, normalized_season_type)
    if supabase:
        try:
            data, cache_meta = await get_or_set_cache(
                cache=cache,
                redis_client=request.app.state.redis,
                key=key,
                ttl=TTLS.player_career,
                fetcher=lambda: fetch_player_career(
                    supabase,
                    player_id=player_id,
                    season_type=normalized_season_type,
                ),
            )
            if data or not settings.nba_api_calls_allowed:
                _log_data_source(request, _source_from_cache(cache_meta, "db"), cache_meta)
                return success(request, data or [], cache=cache_meta)
        except Exception:
            logger.exception("player career db fetch failed; falling back to nba api")
    if not settings.nba_api_calls_allowed:
        _log_data_source(request, "db")
        return success(request, [], cache=CacheMeta(hit=False, stale=False))
    result = await client.get_player_career_stats(player_id, normalized_season_type)
    await _store_snapshot(
        supabase,
        key,
        [_row_to_dict(item) for item in result.data],
    )
    _log_data_source(request, _source_from_cache(result.cache, "api"), result.cache)
    return success(request, result.data, cache=result.cache)


@router.get("/players/{player_id}/awards", response_model=Envelope[list[PlayerAward]])
async def player_awards(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
    player_id: int,
) -> Envelope[list[PlayerAward]]:
    if supabase:
        key = player_awards_key(settings, player_id)
        try:
            data, cache_meta = await get_or_set_cache(
                cache=cache,
                redis_client=request.app.state.redis,
                key=key,
                ttl=TTLS.player_awards,
                fetcher=lambda: fetch_player_awards(supabase, player_id=player_id),
            )
            if data or not settings.nba_api_calls_allowed:
                _log_data_source(request, _source_from_cache(cache_meta, "db"), cache_meta)
                return success(request, data or [], cache=cache_meta)
        except Exception:
            logger.exception("supabase player awards fetch failed; falling back to nba api")
    if not settings.nba_api_calls_allowed:
        _log_data_source(request, "db")
        return success(request, [], cache=CacheMeta(hit=False, stale=False))
    result = await client.get_player_awards(player_id)
    _log_data_source(request, _source_from_cache(result.cache, "api"), result.cache)
    return success(request, result.data, cache=result.cache)


@router.get("/players/{player_id}/bio", response_model=Envelope[PlayerBio | None])
async def player_bio(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
    player_id: int,
    season: str = Query(_season_for_date(date.today()), description="Season like 2024-25"),
) -> Envelope[PlayerBio | None]:
    validate_season(season)
    if supabase:
        key = player_bio_key(settings, player_id, season)
        try:
            data, cache_meta = await get_or_set_cache(
                cache=cache,
                redis_client=request.app.state.redis,
                key=key,
                ttl=TTLS.player_bio,
                fetcher=lambda: fetch_player_bio(supabase, player_id=player_id),
            )
            if data is not None or not settings.nba_api_calls_allowed:
                _log_data_source(request, _source_from_cache(cache_meta, "db"), cache_meta)
                return success(request, data, cache=cache_meta)
        except Exception:
            logger.exception("supabase player bio fetch failed; falling back to nba api")
    if not settings.nba_api_calls_allowed:
        _log_data_source(request, "db")
        return success(request, None, cache=CacheMeta(hit=False, stale=False))
    result = await client.get_player_bio(player_id, season)
    _log_data_source(request, _source_from_cache(result.cache, "api"), result.cache)
    return success(request, result.data, cache=result.cache)


@router.get("/players/{player_id}/info", response_model=Envelope[PlayerInfo | None])
async def player_info(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
    player_id: int,
) -> Envelope[PlayerInfo | None]:
    key = player_info_key(settings, player_id)
    if supabase:
        try:
            data, cache_meta = await get_or_set_cache(
                cache=cache,
                redis_client=request.app.state.redis,
                key=key,
                ttl=TTLS.player_info,
                fetcher=lambda: fetch_player_info(supabase, player_id=player_id),
            )
            if data is not None or not settings.nba_api_calls_allowed:
                _log_data_source(request, _source_from_cache(cache_meta, "db"), cache_meta)
                return success(request, data, cache=cache_meta)
        except Exception:
            logger.exception("player info db fetch failed; falling back to nba api")
    if not settings.nba_api_calls_allowed:
        _log_data_source(request, "db")
        return success(request, None, cache=CacheMeta(hit=False, stale=False))
    result = await client.get_player_info(player_id)
    await _store_snapshot(
        supabase,
        key,
        _row_to_dict(result.data) if result.data is not None else None,
    )
    _log_data_source(request, _source_from_cache(result.cache, "api"), result.cache)
    return success(request, result.data, cache=result.cache)


@router.get("/boxscores/{game_id}", response_model=Envelope[BoxScoreGame])
async def full_boxscore(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
    game_id: str,
    nocache: bool = Query(False, description="Bypass cache (admin only)."),
) -> Envelope[BoxScoreGame]:
    nocache_allowed = _allow_nocache(request, settings, nocache)
    key = boxscore_key(settings, game_id)
    miss_source = "database"

    async def resolve_boxscore() -> dict[str, Any] | ObservedData:
        nonlocal miss_source
        database_data: Any | None = None
        database_available = False
        if supabase:
            try:
                database_data = await fetch_boxscore(supabase, game_id)
                database_available = True
            except Exception:
                logger.exception("supabase boxscore fetch failed; falling back to nba api")

        if database_data is not None:
            if settings.nba_api_calls_allowed and _needs_boxscore_enrichment(database_data):
                try:
                    result = await client.get_boxscore_details(game_id)
                    upstream_source = "redis" if result.cache.hit else "nba_api"
                    miss_source = f"database+{upstream_source}"
                    observed = source_observed_at(database_data)
                    upstream_observed = result.cache.as_of
                    return ObservedData(
                        _merge_boxscore_payload(database_data, result.data),
                        (
                            min(observed, upstream_observed)
                            if observed and upstream_observed
                            else None
                        ),
                        stale=result.cache.stale,
                    )
                except Exception:
                    logger.exception("boxscore enrichment failed; returning database payload")
            miss_source = "database"
            return _row_to_dict(database_data)

        if not settings.nba_api_calls_allowed:
            if not database_available:
                raise HTTPException(status_code=503, detail="Box score data is unavailable")
            raise _boxscore_not_found()

        result = await client.get_boxscore_details(game_id)
        miss_source = "redis" if result.cache.hit else "nba_api"
        return ObservedData(_row_to_dict(result.data), result.cache.as_of, result.cache.stale)

    try:
        data, cache_meta = await get_or_set_cache(
            cache=cache,
            redis_client=request.app.state.redis,
            key=key,
            ttl=_boxscore_cache_ttl,
            fetcher=resolve_boxscore,
            nocache=nocache_allowed,
        )
    except HTTPException:
        raise
    except Exception:
        logger.exception("boxscore resolution failed")
        raise HTTPException(status_code=503, detail="Box score data is unavailable") from None

    source = "redis" if cache_meta.hit else miss_source
    _log_data_source(request, source, cache_meta)
    return success(request, data, cache=cache_meta)


@router.get("/players/{player_id}/shots", response_model=Envelope[list[ShotLocation]])
async def player_shots(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
    player_id: int,
    season: str = Query(...),
    team_id: int | None = Query(None),
    date_from: str | None = Query(None),
    date_to: str | None = Query(None),
) -> Envelope[list[ShotLocation]]:
    start = parse_date(date_from, "date_from")
    end = parse_date(date_to, "date_to")
    validate_date_range(start, end)
    key = player_shots_key(
        settings,
        player_id,
        season,
        team_id,
        start.isoformat() if start else None,
        end.isoformat() if end else None,
    )
    if supabase:
        try:
            data, cache_meta = await _read_snapshot_cache(
                request=request,
                cache=cache,
                supabase=supabase,
                key=key,
                ttl=TTLS.player_shots,
            )
            if data or not settings.nba_api_calls_allowed:
                _log_data_source(request, _source_from_cache(cache_meta, "db"), cache_meta)
                return success(request, data or [], cache=cache_meta)
        except Exception:
            logger.exception("player shots snapshot fetch failed; falling back to nba api")
    if not settings.nba_api_calls_allowed:
        _log_data_source(request, "db")
        return success(request, [], cache=CacheMeta(hit=False, stale=False))
    result = await client.get_shots(player_id, season, team_id, start, end)
    await _store_snapshot(
        supabase,
        key,
        [_row_to_dict(item) for item in result.data],
    )
    _log_data_source(request, _source_from_cache(result.cache, "api"), result.cache)
    return success(request, result.data, cache=result.cache)


@router.get("/teams/{team_id}/details", response_model=Envelope[TeamDetail])
async def team_details(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
    team_id: int,
    nocache: bool = Query(False, description="Bypass cache (admin only)."),
) -> Envelope[TeamDetail]:
    if supabase:
        nocache_allowed = _allow_nocache(request, settings, nocache)
        key = team_details_key(settings, team_id)
        try:
            data, cache_meta = await get_or_set_cache(
                cache=cache,
                redis_client=request.app.state.redis,
                key=key,
                ttl=TTLS.team_details,
                fetcher=lambda: fetch_team_details(supabase, team_id),
                nocache=nocache_allowed,
            )
            if data is not None:
                _log_data_source(request, _source_from_cache(cache_meta, "db"), cache_meta)
                return success(request, data, cache=cache_meta)
        except Exception:
            logger.exception("supabase team details fetch failed; falling back to nba api")
    if not settings.nba_api_calls_allowed:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={
                "code": "TEAM_DETAILS_NOT_FOUND",
                "message": "Team details unavailable in cache or database.",
                "retryable": False,
            },
        )
    result = await client.get_team_details(team_id)
    _log_data_source(request, _source_from_cache(result.cache, "api"), result.cache)
    return success(request, result.data, cache=result.cache)


@router.get("/teams/{team_id}/history", response_model=Envelope[list[TeamSeasonHistoryRow]])
async def team_history(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
    team_id: int,
    season_type: str = Query("Regular Season"),
    per_mode: Literal["PerGame", "Totals"] = Query("Totals"),
    limit: int = Query(10, ge=1, le=50),
) -> Envelope[list[TeamSeasonHistoryRow]]:
    normalized_season_type = (season_type or "Regular Season").strip()
    normalized_per_mode = (per_mode or "Totals").strip()
    key = team_history_key(settings, team_id, normalized_season_type, normalized_per_mode)
    if supabase:
        try:
            data, cache_meta = await get_or_set_cache(
                cache=cache,
                redis_client=request.app.state.redis,
                key=key,
                ttl=TTLS.team_history,
                fetcher=lambda: fetch_team_history(
                    supabase,
                    team_id=team_id,
                    season_type=normalized_season_type,
                    per_mode=normalized_per_mode,
                ),
            )
            if data or not settings.nba_api_calls_allowed:
                _log_data_source(request, _source_from_cache(cache_meta, "db"), cache_meta)
                return success(request, (data or [])[:limit], cache=cache_meta)
        except Exception:
            logger.exception("team history db fetch failed; falling back to nba api")
    if not settings.nba_api_calls_allowed:
        _log_data_source(request, "db")
        return success(request, [], cache=CacheMeta(hit=False, stale=False))
    result = await client.get_team_history(team_id, normalized_season_type, normalized_per_mode)
    await _store_snapshot(
        supabase,
        key,
        [_row_to_dict(item) for item in result.data],
    )
    _log_data_source(request, _source_from_cache(result.cache, "api"), result.cache)
    return success(request, result.data[:limit], cache=result.cache)


async def _build_team_stats_response(
    request: Request,
    *,
    cache: CacheBackend,
    supabase: SupabaseClient | None,
    client: NBAStatsClient,
    settings: Settings,
    season: str,
    measure: Literal["Base", "Advanced", "FourFactors"],
    per_mode: Literal["PerGame", "Totals"],
    team_filter: int | None,
) -> Envelope[list[TeamStatsRow]]:
    key = team_stats_key(season, measure, per_mode)
    if supabase:
        try:
            data, cache_meta = await _read_snapshot_cache(
                request=request,
                cache=cache,
                supabase=supabase,
                key=key,
                ttl=TTLS.team_stats,
            )
            if data or not settings.nba_api_calls_allowed:
                filtered = (
                    data
                    if team_filter is None
                    else [row for row in (data or []) if _row_value(row, "team_id") == team_filter]
                )
                _log_data_source(request, _source_from_cache(cache_meta, "db"), cache_meta)
                return success(
                    request,
                    [TeamStatsRow.model_validate(row) for row in (filtered or [])],
                    cache=cache_meta,
                )
        except Exception:
            logger.exception("team stats snapshot fetch failed; falling back to nba api")
    if not settings.nba_api_calls_allowed:
        _log_data_source(request, "db", CacheMeta(hit=False, stale=False))
        return success(request, [], cache=CacheMeta(hit=False, stale=False))
    result = await client.get_team_stats(season, measure, per_mode)
    await _store_snapshot(
        supabase,
        key,
        [_row_to_dict(item) for item in result.data],
    )
    data = (
        result.data
        if team_filter is None
        else [row for row in result.data if row.team_id == team_filter]
    )
    _log_data_source(request, _source_from_cache(result.cache, "api"), result.cache)
    return success(request, data, cache=result.cache)


@router.get("/teams/stats", response_model=Envelope[list[TeamStatsRow]])
async def teams_stats(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
    season: str = Query(...),
    measure: Literal["Base", "Advanced", "FourFactors"] = Query("Base"),
    per_mode: Literal["PerGame", "Totals"] = Query("PerGame"),
    team_id: int | None = Query(None),
) -> Envelope[list[TeamStatsRow]]:
    return await _build_team_stats_response(
        request,
        cache=cache,
        supabase=supabase,
        client=client,
        settings=settings,
        season=season,
        measure=measure,
        per_mode=per_mode,
        team_filter=team_id,
    )


@router.get("/teams/{team_id}/stats", response_model=Envelope[list[TeamStatsRow]])
async def team_stats(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
    team_id: int,
    season: str = Query(...),
    measure: Literal["Base", "Advanced", "FourFactors"] = Query("Base"),
    per_mode: Literal["PerGame", "Totals"] = Query("PerGame"),
) -> Envelope[list[TeamStatsRow]]:
    return await _build_team_stats_response(
        request,
        cache=cache,
        supabase=supabase,
        client=client,
        settings=settings,
        season=season,
        measure=measure,
        per_mode=per_mode,
        team_filter=team_id,
    )


@router.get("/players/stats", response_model=Envelope[list[PlayerStatsRow]])
async def player_stats(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
    season: str = Query(...),
    season_type: str = Query("Regular Season"),
    measure: Literal["Base", "Advanced", "Misc", "Scoring", "Usage"] = Query("Base"),
    per_mode: Literal["PerGame", "Totals"] = Query("PerGame"),
    team_id: int | None = Query(None),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
) -> Envelope[list[PlayerStatsRow]]:
    page_size = min(page_size, settings.pagination_max_page_size)
    normalized_season_type = (season_type or "Regular Season").strip()
    key = player_stats_key(settings, season, normalized_season_type, measure, per_mode, team_id)
    snapshot_key = player_stats_key(
        settings,
        season,
        normalized_season_type,
        measure,
        per_mode,
        None,
    )
    use_db = supabase is not None and measure == "Base" and per_mode == "PerGame"
    if use_db and supabase is not None:
        try:
            data, cache_meta = await get_or_set_cache(
                cache=cache,
                redis_client=request.app.state.redis,
                key=key,
                ttl=TTLS.player_stats,
                fetcher=lambda: fetch_player_stats(
                    supabase,
                    season=season,
                    season_type=normalized_season_type,
                    team_id=team_id,
                ),
            )
            if data or not settings.nba_api_calls_allowed:
                rows = _normalize_player_stats_names(data or [])
                has_placeholder_names = any(
                    _is_placeholder_player_name(row.get("player_name")) for row in rows
                )
                if cache_meta.hit and has_placeholder_names:
                    refreshed = await fetch_player_stats(
                        supabase,
                        season=season,
                        season_type=normalized_season_type,
                        team_id=team_id,
                    )
                    rows = _normalize_player_stats_names(refreshed)
                    await cache.set(key, rows, TTLS.player_stats)
                    cache_meta = CacheMeta(hit=False, stale=False)
                paged, pagination = paginate(rows, page, page_size)
                pagination_meta = _apply_pagination_links(request, pagination.model_dump())
                _log_data_source(request, _source_from_cache(cache_meta, "db"), cache_meta)
                return success(
                    request,
                    [PlayerStatsRow.model_validate(row) for row in paged],
                    cache=cache_meta,
                    pagination=pagination_meta,
                )
        except Exception:
            logger.exception("supabase player stats fetch failed; falling back to nba api")
    elif supabase:
        try:
            data, cache_meta = await _read_snapshot_cache(
                request=request,
                cache=cache,
                supabase=supabase,
                key=snapshot_key,
                ttl=TTLS.player_stats,
            )
            if data or not settings.nba_api_calls_allowed:
                filtered = (
                    data
                    if team_id is None
                    else [row for row in (data or []) if _row_value(row, "team_id") == team_id]
                )
                paged, pagination = paginate(filtered or [], page, page_size)
                pagination_meta = _apply_pagination_links(request, pagination.model_dump())
                _log_data_source(request, _source_from_cache(cache_meta, "db"), cache_meta)
                return success(
                    request,
                    [PlayerStatsRow.model_validate(row) for row in paged],
                    cache=cache_meta,
                    pagination=pagination_meta,
                )
        except Exception:
            logger.exception("player stats snapshot fetch failed; falling back to nba api")
    if not settings.nba_api_calls_allowed:
        paged, pagination = paginate([], page, page_size)
        pagination_meta = _apply_pagination_links(request, pagination.model_dump())
        _log_data_source(request, "db")
        return success(
            request,
            [PlayerStatsRow.model_validate(row) for row in paged],
            cache=CacheMeta(hit=False, stale=False),
            pagination=pagination_meta,
        )
    stats, cache_meta, api_pagination = await client.get_player_stats(
        season, measure, per_mode, season_type, team_id, page, page_size
    )
    pagination_meta = _apply_pagination_links(request, api_pagination)
    _log_data_source(request, _source_from_cache(cache_meta, "api"), cache_meta)
    return success(request, stats, cache=cache_meta, pagination=pagination_meta)


@router.get("/league/leaders", response_model=Envelope[list[LeagueLeaderRow]])
async def league_leaders(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
    season: str = Query(...),
    season_type: str = Query("Regular Season"),
    per_mode: Literal["PerGame", "Totals"] = Query("PerGame"),
    stat_category: Literal[
        "PTS", "REB", "AST", "STL", "BLK", "TOV", "EFF", "MIN", "FG_PCT", "FG3_PCT", "FT_PCT"
    ] = Query("PTS"),
    limit: int = Query(10, ge=1, le=50),
) -> Envelope[list[LeagueLeaderRow]]:
    normalized_season_type = (season_type or "Regular Season").strip()
    normalized_per_mode = (per_mode or "PerGame").strip()
    key = league_leaders_key(
        settings,
        season,
        normalized_season_type,
        normalized_per_mode,
        stat_category,
        limit,
    )
    if supabase:
        try:
            data, cache_meta = await get_or_set_cache(
                cache=cache,
                redis_client=request.app.state.redis,
                key=key,
                ttl=TTLS.league_leaders,
                fetcher=lambda: fetch_league_leaders(
                    supabase,
                    season=season,
                    season_type=normalized_season_type,
                    per_mode=normalized_per_mode,
                    stat_category=stat_category,
                ),
            )
            if data or not settings.nba_api_calls_allowed:
                _log_data_source(request, _source_from_cache(cache_meta, "db"), cache_meta)
                return success(request, (data or [])[:limit], cache=cache_meta)
        except Exception:
            logger.exception("league leaders db fetch failed; falling back to nba api")
    if not settings.nba_api_calls_allowed:
        _log_data_source(request, "db")
        return success(request, [], cache=CacheMeta(hit=False, stale=False))
    result = await client.get_league_leaders(
        season=season,
        season_type=normalized_season_type,
        per_mode=normalized_per_mode,
        stat_category=stat_category,
        limit=limit,
    )
    await _store_snapshot(
        supabase,
        key,
        [_row_to_dict(item) for item in result.data],
    )
    _log_data_source(request, _source_from_cache(result.cache, "api"), result.cache)
    return success(request, result.data, cache=result.cache)


@router.get("/resolve", response_model=Envelope[ResolveResult])
async def resolve(
    request: Request,
    client: NBAClientDep,
    player: str | None = Query(None),
    team: str | None = Query(None),
) -> Envelope[ResolveResult]:
    result = await client.resolve(player, team)
    _log_data_source(request, "api")
    return success(request, result)
