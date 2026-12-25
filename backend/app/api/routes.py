"""Versioned API routes."""

from __future__ import annotations

import logging
import re
from collections.abc import Awaitable, Callable, Collection
from dataclasses import asdict
from datetime import date
from typing import Annotated, Any, Literal

import asyncpg
from annotated_types import Interval
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status

from ..auth import require_api_key
from ..cache import CacheBackend
from ..cache_helpers import (
    CacheTTL,
    FreshFor,
    ObservedData,
    get_or_set_cache,
    is_empty,
    observation_is_stale,
    source_observed_at,
)
from ..config import Settings
from ..database import DatabaseClient as SupabaseClient
from ..dependencies import (
    get_assistant_limits,
    get_cache_backend,
    get_database_client,
    get_nba_client,
    get_news_client,
    get_rate_limiter,
    get_resolver,
    get_service_rate_limiter,
    get_settings_dependency,
    get_shared_rate_limiter,
    get_video_client,
)
from ..franchises import canonical_season_type, nba_today, season_for_date, season_label
from ..rate_limit import AssistantLimits, RateLimiter
from ..resolvers import NameResolver
from ..schemas import (
    AssistantTurn,
    AwardRow,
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
    PlayerGameRow,
    PlayerInfo,
    PlayerSeasonRow,
    PlayerStatsRow,
    ResolutionPayload,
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
    Video,
)
from ..services.nba import NBAStatsClient, ServiceResult
from ..services.news import NewsService
from ..services.search import (
    fetch_search_suggestions,
    resolve_player,
    resolve_team,
    search_resolver_catalog,
)
from ..services.season_stats import fetch_league_leaders, fetch_team_stats
from ..services.stat_queries import (
    AWARDS,
    FIRST_NBA_SEASON,
    GAME_STATS,
    SEASON_STATS,
    SEASON_TYPES,
    Condition,
    fetch_awards,
    fetch_player_games,
    fetch_player_seasons,
    parse_where,
)
from ..services.store import (
    fetch_boxscore,
    fetch_games,
    fetch_league_standings,
    fetch_observed_api_snapshot,
    fetch_player_awards,
    fetch_player_bio,
    fetch_player_career,
    fetch_player_gamelog,
    fetch_player_info,
    fetch_player_stats,
    fetch_players,
    fetch_recent_slates,
    fetch_supported_seasons,
    fetch_team_details,
    fetch_team_history,
    fetch_teams,
    fetch_user_account_by_auth_user_id,
    fetch_user_account_by_username,
    store_api_snapshot,
    update_user_account_profile,
    upsert_user_account,
)
from ..services.videos import VideoService
from ..serving_cache import (
    TTLS,
    boxscore_key,
    derived_team_stats_key,
    game_freshness,
    league_leaders_key,
    player_awards_key,
    player_bio_key,
    player_career_key,
    player_gamelog_key,
    player_info_key,
    player_shots_key,
    player_stats_key,
    players_key,
    recent_slates_key,
    scoreboard_key,
    season_ttl,
    standings_key,
    stat_query_key,
    supported_seasons_key,
    team_details_key,
    team_history_key,
    team_stats_key,
    teams_key,
)
from ..utils import (
    fold_name,
    paginate,
    pagination_meta,
    parse_date,
    validate_date_range,
    validate_season,
)
from .responses import success

RateLimiterDep = Annotated[RateLimiter, Depends(get_rate_limiter)]
SharedRateLimiterDep = Annotated[RateLimiter, Depends(get_shared_rate_limiter)]
ServiceRateLimiterDep = Annotated[RateLimiter, Depends(get_service_rate_limiter)]
ApiKeyDep = Annotated[str, Depends(require_api_key)]
NBAClientDep = Annotated[NBAStatsClient, Depends(get_nba_client)]
NewsClientDep = Annotated[NewsService, Depends(get_news_client)]
VideoClientDep = Annotated[VideoService, Depends(get_video_client)]
AssistantLimitsDep = Annotated[AssistantLimits, Depends(get_assistant_limits)]
SettingsDep = Annotated[Settings, Depends(get_settings_dependency)]
CacheDep = Annotated[CacheBackend, Depends(get_cache_backend)]
SupabaseDep = Annotated[SupabaseClient | None, Depends(get_database_client)]
ResolverDep = Annotated[NameResolver, Depends(get_resolver)]


def _visitor_id(request: Request) -> str | None:
    """The visitor the frontend vouches for, or None when it named nobody."""
    visitor = request.headers.get("x-shai-visitor-id", "")
    return visitor if re.fullmatch(r"[0-9a-f]{64}", visitor) else None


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
    visitor = _visitor_id(request)
    if visitor:
        # A visitor identity always wins, so the shared header cannot escape its budget.
        await rate_limiter.check(f"visitor:{visitor}")
    elif request.headers.get("x-shai-shared-read") == "1":
        await shared_rate_limiter.check(api_key)
    else:
        peer = request.client.host if request.client else "unknown"
        await rate_limiter.check(f"peer:{peer}")
    await service_rate_limiter.check(api_key)


# Limits on caller values, which end up in cache keys and queries.
EntityId = Annotated[int, Interval(ge=0, le=2**31 - 1)]
GAME_ID = re.compile(r"[0-9]{1,10}")
MAX_PAGE = 10_000
MAX_SEARCH_LENGTH = 80
MAX_WHERE_LENGTH = 300

router = APIRouter(prefix="/v1", dependencies=[Depends(authenticate_and_rate_limit)])
logger = logging.getLogger("data_source")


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
    request: Request, pagination: PaginationMeta | dict[str, Any] | None
) -> PaginationMeta | None:
    if not pagination:
        return None
    pagination_data = (
        pagination.model_dump() if isinstance(pagination, PaginationMeta) else dict(pagination)
    )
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


def _search_text(value: str | None) -> str | None:
    """Fold a search once and bound it, because folding can lengthen some characters."""
    text = fold_name(value or "")
    if len(text) > MAX_SEARCH_LENGTH:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={
                "code": "INVALID_SEARCH",
                "message": f"Search must be at most {MAX_SEARCH_LENGTH} characters.",
                "retryable": False,
            },
        )
    return text or None


def _season_type(value: str) -> str:
    """Return the stored season type name, or reject an unknown one."""
    canonical = canonical_season_type(value)
    if canonical is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={
                "code": "INVALID_SEASON_TYPE",
                "message": "Season type must be one such as Regular Season or Playoffs.",
                "retryable": False,
            },
        )
    return canonical


def _invalid(code: str, message: str) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        detail={"code": code, "message": message, "retryable": False},
    )


# The assistant reads these messages to correct its own request, so they list what is allowed.
def _one_of(value: str, allowed: Collection[str], name: str) -> str:
    choice = value.strip().lower()
    if choice not in allowed:
        raise _invalid(
            f"INVALID_{name.upper()}",
            f"'{value[:40]}' is not a known {name}. Use one of {', '.join(allowed)}.",
        )
    return choice


def _nba_season(value: str | None, name: str = "season") -> str | None:
    if value is None:
        return None
    current = season_for_date(nba_today())
    try:
        season = validate_season(value.strip())
    except HTTPException:
        season = ""
    if not FIRST_NBA_SEASON <= season <= current:
        raise _invalid(
            "INVALID_SEASON",
            f"{name} must look like 2015-16, from {FIRST_NBA_SEASON} to {current}. "
            "The season that ended in 2016 is 2015-16.",
        )
    return season


def _conditions(where: str | None, allowed: Collection[str]) -> list[Condition]:
    try:
        return parse_where(where, allowed)
    except ValueError as exc:
        raise _invalid("INVALID_WHERE", str(exc)) from None


def _allow_nocache(request: Request, settings: Settings, nocache: bool) -> bool:
    if not nocache:
        return False
    admin_key = request.headers.get("x-admin-key")
    return bool(settings.admin_api_key and admin_key == settings.admin_api_key)


def _database_unavailable(what: str) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail={
            "code": "DB_UNAVAILABLE",
            "message": f"{what} is unavailable right now.",
            "retryable": True,
        },
    )


def _require_supabase_client(supabase: SupabaseClient | None) -> SupabaseClient:
    if supabase is None:
        raise _database_unavailable("Account storage")
    return supabase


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


async def _read_database(
    request: Request,
    *,
    cache: CacheBackend,
    supabase: SupabaseClient | None,
    settings: Settings,
    key: str,
    ttl: CacheTTL,
    fetch: Callable[[SupabaseClient], Awaitable[Any]],
    nocache: bool = False,
    fresh_for: FreshFor | None = None,
    live_source: bool = True,
) -> tuple[Any, CacheMeta] | None:
    """Read cache, then database. None means the route may try the live NBA API.

    Routes that have no live equivalent pass ``live_source=False`` and never get None.

    With live access off, an empty result is the answer and a failed read is an error:
    reporting "no data" for an outage would hide it from callers.
    """
    live_allowed = live_source and settings.nba_api_calls_allowed
    if supabase is None:
        if live_allowed:
            return None
        raise _database_unavailable("NBA data")
    try:
        data, cache_meta = await get_or_set_cache(
            cache=cache,
            redis_client=request.app.state.redis,
            key=key,
            ttl=ttl,
            fetcher=lambda: fetch(supabase),
            nocache=nocache,
            fresh_for=fresh_for,
        )
    except Exception:
        logger.exception("database read failed", extra={"cache_key": key})
        if live_allowed:
            return None
        raise _database_unavailable("NBA data") from None
    if is_empty(data) and live_allowed:
        return None
    _log_data_source(request, _source_from_cache(cache_meta, "db"), cache_meta)
    return data, cache_meta


async def _read_stat_query(
    request: Request,
    *,
    cache: CacheBackend,
    supabase: SupabaseClient | None,
    settings: Settings,
    key: str,
    ttl: int,
    fetch: Callable[[SupabaseClient], Awaitable[Any]],
) -> Envelope[Any]:
    """Answer from cache or database, with the note that says what the rows cover."""
    stored = await _read_database(
        request,
        cache=cache,
        supabase=supabase,
        settings=settings,
        key=key,
        ttl=ttl,
        fetch=fetch,
        live_source=False,
    )
    if stored is None:
        raise _database_unavailable("NBA data")
    data, cache_meta = stored
    return success(request, data["rows"], cache=cache_meta, note=data["note"])


def _live(request: Request, result: ServiceResult) -> Envelope[Any]:
    _log_data_source(request, _source_from_cache(result.cache, "api"), result.cache)
    return success(request, result.data, cache=result.cache)


def _page(
    request: Request, data: dict[str, Any], cache_meta: CacheMeta, page: int, page_size: int
) -> Envelope[Any]:
    """Envelope for one page that the database already cut, as rows and total."""
    pagination = pagination_meta(data["total"], page, page_size)
    return success(
        request,
        data["rows"],
        cache=cache_meta,
        pagination=_apply_pagination_links(request, pagination),
    )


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


@router.get("/slates/recent", response_model=Envelope[dict[str, Any]])
async def recent_slates(
    request: Request, cache: CacheDep, supabase: SupabaseDep, settings: SettingsDep
) -> Envelope[dict[str, Any]]:
    """Box scores of the last three days with games, with each player's average before them."""
    stored = await _read_database(
        request,
        cache=cache,
        supabase=supabase,
        settings=settings,
        key=recent_slates_key(settings),
        ttl=TTLS.player_stats,
        fetch=fetch_recent_slates,
    )
    return (
        success(request, stored[0], cache=stored[1]) if stored else success(request, {"slates": []})
    )


@router.get("/meta", response_model=Envelope[MetaResponse])
async def meta(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
) -> Envelope[MetaResponse]:
    if supabase:
        try:
            years, cache_meta = await get_or_set_cache(
                cache=cache,
                redis_client=request.app.state.redis,
                key=supported_seasons_key(settings),
                ttl=TTLS.supported_seasons,
                fetcher=lambda: fetch_supported_seasons(supabase),
            )
            if years:
                _log_data_source(request, _source_from_cache(cache_meta, "db"), cache_meta)
                payload = MetaResponse(
                    service="nba-data-api",
                    version="v1",
                    supported_seasons=[season_label(year) for year in years],
                    last_cache_refresh={},
                    current_season=season_for_date(nba_today()),
                )
                return success(request, payload)
        except Exception:
            logger.exception("supported seasons read failed; using the configured range")
    payload = await client.get_meta()
    _log_data_source(request, "service")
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
) -> Envelope[list[NewsArticle]]:
    articles, cache_meta = await client.get_latest()
    # Only a feed fetch knows when its source was observed.
    default_source = "api" if cache_meta.as_of else "db"
    _log_data_source(request, _source_from_cache(cache_meta, default_source), cache_meta)
    return success(request, articles, cache=cache_meta)


@router.get("/videos", response_model=Envelope[list[Video]])
async def videos(
    request: Request, client: VideoClientDep, limit: int = Query(24, ge=1, le=50)
) -> Envelope[list[Video]]:
    """Recent videos from official NBA channels, newest first."""
    latest, cache_meta = await client.get_latest()
    _log_data_source(request, _source_from_cache(cache_meta, "api"), cache_meta)
    return success(request, latest[:limit], cache=cache_meta)


@router.post("/assistant/turns", response_model=Envelope[AssistantTurn])
async def assistant_turn(request: Request, limits: AssistantLimitsDep) -> Envelope[AssistantTurn]:
    """Count one question to the assistant, or refuse it with 429 when a limit is reached."""
    # Callers without an identity share one visitor's budget, or leaving it out would be free.
    remaining = await limits.take_question(_visitor_id(request) or "unidentified")
    return success(request, AssistantTurn(remaining_today=remaining))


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
    stored = await _read_database(
        request,
        cache=cache,
        supabase=supabase,
        settings=settings,
        key=teams_key(settings, season),
        ttl=TTLS.teams,
        fetch=fetch_teams,
        nocache=_allow_nocache(request, settings, nocache),
    )
    if stored:
        return success(request, stored[0], cache=stored[1])
    return _live(request, await client.get_teams(season))


@router.get("/search/suggestions", response_model=Envelope[list[SearchSuggestion]])
async def search_suggestions(
    request: Request,
    supabase: SupabaseDep,
    resolver: ResolverDep,
    q: str = Query(..., min_length=2, max_length=MAX_SEARCH_LENGTH),
    limit: int = Query(8, ge=1, le=20),
) -> Envelope[list[SearchSuggestion]]:
    query = q.strip()
    if len(query) < 2:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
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

    if not resolver.players:
        raise _database_unavailable("Search")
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
    league_id: str = Query("00", pattern="^[0-9]{2}$"),
    season_type: str = Query("Regular Season"),
    nocache: bool = Query(False, description="Bypass cache (admin only)."),
) -> Envelope[list[LeagueStanding]]:
    validate_season(season)
    canonical_type = _season_type(season_type)
    key = standings_key(settings, season, league_id, canonical_type)
    # The table holds NBA regular seasons; other leagues and season types are snapshots.
    in_table = league_id == "00" and canonical_type == "Regular Season"
    stored = await _read_database(
        request,
        cache=cache,
        supabase=supabase,
        settings=settings,
        key=key,
        ttl=season_ttl(season, TTLS.standings),
        fetch=lambda database: (
            fetch_league_standings(database, season)
            if in_table
            else fetch_observed_api_snapshot(database, key)
        ),
        nocache=_allow_nocache(request, settings, nocache),
    )
    if stored:
        return success(request, stored[0] or [], cache=stored[1])
    result = await client.get_league_standings(league_id, season, canonical_type)
    if not in_table:
        await _store_snapshot(supabase, key, [_row_to_dict(item) for item in result.data])
    return _live(request, result)


@router.get("/players", response_model=Envelope[list[Player]])
async def players(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
    season: str = Query(...),
    search: str | None = Query(
        None, max_length=MAX_SEARCH_LENGTH, description="Name contains, accents ignored"
    ),
    active: bool | None = Query(None),
    page: int = Query(1, ge=1, le=MAX_PAGE),
    page_size: int = Query(50, ge=1, le=200),
) -> Envelope[list[Player]]:
    validate_season(season)
    search_text = _search_text(search)
    page_size = min(page_size, settings.pagination_max_page_size)
    stored = await _read_database(
        request,
        cache=cache,
        supabase=supabase,
        settings=settings,
        key=players_key(settings, season, active, search_text, page, page_size),
        ttl=TTLS.players,
        fetch=lambda database: fetch_players(
            database, active=active, search=search_text, page=page, page_size=page_size
        ),
    )
    if stored:
        return _page(request, *stored, page, page_size)
    rows, cache_meta, pagination = await client.get_players(season, active, search, page, page_size)
    _log_data_source(request, _source_from_cache(cache_meta, "api"), cache_meta)
    links = _apply_pagination_links(request, pagination)
    return success(request, rows, cache=cache_meta, pagination=links)


def _scoreboard_ttl(day: date) -> int:
    age = (nba_today() - day).days
    if age == 0:
        return TTLS.scoreboard_live
    # Late games finish after midnight in New York.
    return TTLS.scoreboard_recent if age == 1 else TTLS.scoreboard_final


@router.get("/games", response_model=Envelope[list[Game | TeamGameRow]])
async def games(
    request: Request,
    settings: SettingsDep,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    season: str = Query(...),
    team_id: EntityId | None = None,
    team_abbr: str | None = Query(None, pattern="^[A-Za-z]{0,5}$"),
    date_from: str | None = Query(None),
    date_to: str | None = Query(None),
    game_status: Literal["final", "upcoming"] | None = Query(
        None, alias="status", description="Only finished games, or only games not played yet."
    ),
    order: Literal["asc", "desc"] | None = Query(
        None, description="By date. Newest first, or soonest first for upcoming games."
    ),
    page: int = Query(1, ge=1, le=MAX_PAGE),
    page_size: int = Query(50, ge=1, le=200),
    per_team: bool = Query(False),
    nocache: bool = Query(False, description="Bypass cache (admin only)."),
) -> Envelope[list[Game | TeamGameRow]]:
    validate_season(season)
    page_size = min(page_size, settings.pagination_max_page_size)
    start = parse_date(date_from, "date_from")
    end = parse_date(date_to, "date_to")
    validate_date_range(start, end)
    # Workers share the per-date key, so it may only hold a whole slate of its own season.
    slate = (
        start
        if start is not None
        and start == end
        and season == season_for_date(start)
        and team_id is None
        and not (team_abbr or game_status or order or per_team)
        else None
    )
    if slate:

        async def fetch_slate(database: SupabaseClient) -> Any:
            games = await fetch_games(database, season=season, date_from=slate, date_to=slate)
            return games["rows"]

        stored = await _read_database(
            request,
            cache=cache,
            supabase=supabase,
            settings=settings,
            key=scoreboard_key(settings, slate),
            ttl=_scoreboard_ttl(slate),
            fetch=fetch_slate,
            nocache=_allow_nocache(request, settings, nocache),
            fresh_for=game_freshness,
        )
        if stored:
            rows, pagination = paginate(stored[0], page, page_size)
            links = _apply_pagination_links(request, pagination)
            return success(request, rows, cache=stored[1], pagination=links)
    elif supabase:
        try:
            data = await fetch_games(
                supabase,
                season=season,
                date_from=start,
                date_to=end,
                team_id=team_id,
                team_abbr=team_abbr,
                per_team=per_team,
                status=game_status,
                ascending=order == "asc" or (order is None and game_status == "upcoming"),
                page=page,
                page_size=page_size,
            )
        except Exception:
            logger.exception("games read failed")
            if not settings.nba_api_calls_allowed:
                raise _database_unavailable("Game data") from None
        else:
            if data["total"] or not settings.nba_api_calls_allowed:
                as_of = source_observed_at(data["rows"])
                stale = observation_is_stale(as_of, game_freshness(data["rows"]))
                cache_meta = CacheMeta(hit=False, stale=stale, as_of=as_of)
                _log_data_source(request, "db", cache_meta)
                return _page(request, data, cache_meta, page, page_size)
    elif not settings.nba_api_calls_allowed:
        raise _database_unavailable("Game data")
    result = await client.get_games(
        season=season,
        team_id=team_id,
        team_abbr=team_abbr,
        date_from=start,
        date_to=end,
        per_team=per_team,
    )
    newest_first = sorted(
        result.data,
        key=lambda row: _parse_game_date(_row_value(row, "date")) or date.min,
        reverse=order != "asc",
    )
    rows, pagination = paginate(newest_first, page, page_size)
    _log_data_source(request, _source_from_cache(result.cache, "api"), result.cache)
    links = _apply_pagination_links(request, pagination)
    return success(request, rows, cache=result.cache, pagination=links)


@router.get("/players/{player_id}/gamelog", response_model=Envelope[list[PlayerGameLog]])
async def player_gamelog(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
    player_id: EntityId,
    season: str = Query(...),
    season_type: str = Query("Regular Season"),
    date_from: str | None = Query(None),
    date_to: str | None = Query(None),
    nocache: bool = Query(False, description="Bypass cache (admin only)."),
) -> Envelope[list[PlayerGameLog]]:
    validate_season(season)
    canonical_type = _season_type(season_type)
    start = parse_date(date_from, "date_from")
    end = parse_date(date_to, "date_to")
    validate_date_range(start, end)
    stored = await _read_database(
        request,
        cache=cache,
        supabase=supabase,
        settings=settings,
        key=player_gamelog_key(settings, player_id, season, canonical_type),
        ttl=season_ttl(season, TTLS.player_gamelog),
        fetch=lambda database: fetch_player_gamelog(
            database, player_id=player_id, season=season, season_type=canonical_type
        ),
        nocache=_allow_nocache(request, settings, nocache),
    )
    if stored:
        data, cache_meta = stored
    else:
        result = await client.get_player_gamelog(player_id, season, canonical_type, None, None)
        data, cache_meta = result.data, result.cache
        _log_data_source(request, _source_from_cache(cache_meta, "api"), cache_meta)
    rows = _filter_player_gamelog_rows(data, date_from=start, date_to=end)
    return success(request, rows, cache=cache_meta)


@router.get("/players/{player_id}/career", response_model=Envelope[list[PlayerCareerStatsRow]])
async def player_career(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
    player_id: EntityId,
    season_type: str = Query("Regular Season"),
) -> Envelope[list[PlayerCareerStatsRow]]:
    canonical_type = _season_type(season_type)
    stored = await _read_database(
        request,
        cache=cache,
        supabase=supabase,
        settings=settings,
        key=player_career_key(settings, player_id, canonical_type),
        ttl=TTLS.player_career,
        fetch=lambda database: fetch_player_career(
            database, player_id=player_id, season_type=canonical_type
        ),
    )
    if stored:
        return success(request, stored[0], cache=stored[1])
    return _live(request, await client.get_player_career_stats(player_id, canonical_type))


@router.get("/players/{player_id}/awards", response_model=Envelope[list[PlayerAward]])
async def player_awards(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
    player_id: EntityId,
) -> Envelope[list[PlayerAward]]:
    stored = await _read_database(
        request,
        cache=cache,
        supabase=supabase,
        settings=settings,
        key=player_awards_key(settings, player_id),
        ttl=TTLS.player_awards,
        fetch=lambda database: fetch_player_awards(database, player_id=player_id),
    )
    if stored:
        return success(request, stored[0], cache=stored[1])
    return _live(request, await client.get_player_awards(player_id))


@router.get("/players/{player_id}/bio", response_model=Envelope[PlayerBio | None])
async def player_bio(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
    player_id: EntityId,
    season: str | None = Query(None, description="Season like 2024-25"),
) -> Envelope[PlayerBio | None]:
    season = validate_season(season or season_for_date(nba_today()))
    stored = await _read_database(
        request,
        cache=cache,
        supabase=supabase,
        settings=settings,
        key=player_bio_key(settings, player_id, season),
        ttl=TTLS.player_bio,
        fetch=lambda database: fetch_player_bio(database, player_id=player_id),
    )
    if stored:
        return success(request, stored[0], cache=stored[1])
    return _live(request, await client.get_player_bio(player_id, season))


@router.get("/players/{player_id}/info", response_model=Envelope[PlayerInfo | None])
async def player_info(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
    player_id: EntityId,
) -> Envelope[PlayerInfo | None]:
    stored = await _read_database(
        request,
        cache=cache,
        supabase=supabase,
        settings=settings,
        key=player_info_key(settings, player_id),
        ttl=TTLS.player_info,
        fetch=lambda database: fetch_player_info(database, player_id=player_id),
    )
    if stored:
        return success(request, stored[0], cache=stored[1])
    return _live(request, await client.get_player_info(player_id))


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
    if not GAME_ID.fullmatch(game_id):
        raise _boxscore_not_found()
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
            fresh_for=game_freshness,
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
    player_id: EntityId,
    season: str = Query(...),
    team_id: EntityId | None = None,
    date_from: str | None = Query(None),
    date_to: str | None = Query(None),
) -> Envelope[list[ShotLocation]]:
    validate_season(season)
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
    stored = await _read_database(
        request,
        cache=cache,
        supabase=supabase,
        settings=settings,
        key=key,
        ttl=TTLS.player_shots,
        fetch=lambda database: fetch_observed_api_snapshot(database, key),
    )
    if stored:
        return success(request, stored[0] or [], cache=stored[1])
    result = await client.get_shots(player_id, season, team_id, start, end)
    await _store_snapshot(supabase, key, [_row_to_dict(item) for item in result.data])
    return _live(request, result)


@router.get("/teams/{team_id}/details", response_model=Envelope[TeamDetail])
async def team_details(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
    team_id: EntityId,
    nocache: bool = Query(False, description="Bypass cache (admin only)."),
) -> Envelope[TeamDetail]:
    stored = await _read_database(
        request,
        cache=cache,
        supabase=supabase,
        settings=settings,
        key=team_details_key(settings, team_id),
        ttl=TTLS.team_details,
        fetch=lambda database: fetch_team_details(database, team_id),
        nocache=_allow_nocache(request, settings, nocache),
    )
    if stored:
        if stored[0] is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail={
                    "code": "TEAM_DETAILS_NOT_FOUND",
                    "message": "Team details unavailable in cache or database.",
                    "retryable": False,
                },
            )
        return success(request, stored[0], cache=stored[1])
    return _live(request, await client.get_team_details(team_id))


@router.get("/teams/{team_id}/history", response_model=Envelope[list[TeamSeasonHistoryRow]])
async def team_history(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    client: NBAClientDep,
    settings: SettingsDep,
    team_id: EntityId,
    season_type: str = Query("Regular Season"),
    per_mode: Literal["PerGame", "Totals"] = Query("Totals"),
    limit: int = Query(10, ge=1, le=50),
) -> Envelope[list[TeamSeasonHistoryRow]]:
    canonical_type = _season_type(season_type)
    stored = await _read_database(
        request,
        cache=cache,
        supabase=supabase,
        settings=settings,
        key=team_history_key(settings, team_id, canonical_type, per_mode),
        ttl=TTLS.team_history,
        fetch=lambda database: fetch_team_history(
            database, team_id=team_id, season_type=canonical_type, per_mode=per_mode
        ),
    )
    if stored:
        return success(request, stored[0][:limit], cache=stored[1])
    result = await client.get_team_history(team_id, canonical_type, per_mode)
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
    validate_season(season)
    stored = await _read_database(
        request,
        cache=cache,
        supabase=supabase,
        settings=settings,
        key=derived_team_stats_key(settings, season, measure, per_mode),
        ttl=season_ttl(season, TTLS.team_stats),
        fetch=lambda database: fetch_team_stats(
            database, season=season, measure=measure, per_mode=per_mode
        ),
    )
    if stored:
        data, cache_meta = stored
    else:
        result = await client.get_team_stats(season, measure, per_mode)
        await _store_snapshot(
            supabase,
            team_stats_key(season, measure, per_mode),
            [_row_to_dict(item) for item in result.data],
        )
        data, cache_meta = result.data, result.cache
        _log_data_source(request, _source_from_cache(cache_meta, "api"), cache_meta)
    rows = [
        TeamStatsRow.model_validate(_row_to_dict(row))
        for row in data or []
        if team_filter is None or _row_value(row, "team_id") == team_filter
    ]
    return success(request, rows, cache=cache_meta)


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
    team_id: EntityId | None = None,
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
    team_id: EntityId,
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
    team_id: EntityId | None = None,
    page: int = Query(1, ge=1, le=MAX_PAGE),
    page_size: int = Query(50, ge=1, le=200),
) -> Envelope[list[PlayerStatsRow]]:
    validate_season(season)
    canonical_type = _season_type(season_type)
    page_size = min(page_size, settings.pagination_max_page_size)
    if measure == "Base":
        stored = await _read_database(
            request,
            cache=cache,
            supabase=supabase,
            settings=settings,
            key=player_stats_key(
                settings,
                season,
                canonical_type,
                measure,
                per_mode,
                team_id,
                f"{page}x{page_size}",
            ),
            ttl=season_ttl(season, TTLS.player_stats),
            fetch=lambda database: fetch_player_stats(
                database,
                season=season,
                season_type=canonical_type,
                team_id=team_id,
                per_mode=per_mode,
                page=page,
                page_size=page_size,
            ),
        )
        if stored:
            return _page(request, *stored, page, page_size)
    else:
        key = player_stats_key(settings, season, canonical_type, measure, per_mode, None)
        stored = await _read_database(
            request,
            cache=cache,
            supabase=supabase,
            settings=settings,
            key=key,
            ttl=season_ttl(season, TTLS.player_stats),
            fetch=lambda database: fetch_observed_api_snapshot(database, key),
        )
        if stored:
            snapshot = [
                row
                for row in stored[0] or []
                if team_id is None or _row_value(row, "team_id") == team_id
            ]
            rows, pagination = paginate(snapshot, page, page_size)
            links = _apply_pagination_links(request, pagination)
            return success(request, rows, cache=stored[1], pagination=links)
    stats, cache_meta, api_pagination = await client.get_player_stats(
        season, measure, per_mode, canonical_type, team_id, page, page_size
    )
    _log_data_source(request, _source_from_cache(cache_meta, "api"), cache_meta)
    links = _apply_pagination_links(request, api_pagination)
    return success(request, stats, cache=cache_meta, pagination=links)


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
    validate_season(season)
    canonical_type = _season_type(season_type)
    stored = await _read_database(
        request,
        cache=cache,
        supabase=supabase,
        settings=settings,
        key=league_leaders_key(settings, season, canonical_type, per_mode, stat_category, limit),
        ttl=season_ttl(season, TTLS.league_leaders),
        fetch=lambda database: fetch_league_leaders(
            database,
            season=season,
            season_type=canonical_type,
            per_mode=per_mode,
            stat_category=stat_category,
            limit=limit,
        ),
    )
    if stored:
        data, cache_meta = stored
        return success(request, data["rows"], cache=cache_meta, note=data["note"])
    return _live(
        request,
        await client.get_league_leaders(
            season=season,
            season_type=canonical_type,
            per_mode=per_mode,
            stat_category=stat_category,
            limit=limit,
        ),
    )


WhereQuery = Annotated[
    str | None,
    Query(
        max_length=MAX_WHERE_LENGTH,
        description="Comma-separated conditions, such as points>=25,rebounds>=10",
    ),
]


@router.get("/stats/player-seasons", response_model=Envelope[list[PlayerSeasonRow]])
async def player_seasons(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    settings: SettingsDep,
    stat: str = Query("points", description=f"One of {', '.join(SEASON_STATS)}"),
    order: Literal["desc", "asc"] = Query("desc"),
    season: str | None = Query(None, description="One season like 2024-25"),
    season_from: str | None = Query(None),
    season_to: str | None = Query(None),
    season_type: str = Query("Regular Season", description="Regular Season or Playoffs"),
    team_id: EntityId | None = None,
    player_id: EntityId | None = None,
    min_games: int | None = Query(None, ge=1, le=82),
    where: WhereQuery = None,
    limit: int = Query(10, ge=1, le=50),
) -> Envelope[list[PlayerSeasonRow]]:
    """Player seasons ranked by one stat. Averages are per game, percentages are fractions."""
    ranked = _one_of(stat, SEASON_STATS, "stat")
    canonical_type = canonical_season_type(season_type)
    if canonical_type not in SEASON_TYPES:
        raise _invalid("INVALID_SEASON_TYPE", f"season_type must be {' or '.join(SEASON_TYPES)}.")
    if season and (season_from or season_to):
        raise _invalid("INVALID_SEASON", "Use either season, or season_from and season_to.")
    first = _nba_season(season or season_from, "season" if season else "season_from")
    last = _nba_season(season or season_to, "season" if season else "season_to")
    if first and last and first > last:
        raise _invalid("INVALID_RANGE", "season_from must not be after season_to.")
    query: dict[str, Any] = {
        "stat": ranked,
        "ascending": order == "asc",
        "season_from": first,
        "season_to": last,
        "season_type": canonical_type,
        "team_id": team_id,
        "player_id": player_id,
        "min_games": min_games,
        "limit": limit,
    }
    conditions = _conditions(where, SEASON_STATS)
    return await _read_stat_query(
        request,
        cache=cache,
        supabase=supabase,
        settings=settings,
        key=stat_query_key(
            settings, "player_seasons", **query, where=",".join(map(str, conditions))
        ),
        ttl=season_ttl(last or season_for_date(nba_today()), TTLS.stat_queries),
        fetch=lambda database: fetch_player_seasons(database, **query, where=conditions),
    )


@router.get("/stats/player-games", response_model=Envelope[list[PlayerGameRow]])
async def player_games(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    settings: SettingsDep,
    stat: str = Query("points", description=f"One of {', '.join(GAME_STATS)}"),
    order: Literal["desc", "asc"] = Query("desc"),
    season: str | None = Query(None, description="Season like 2024-25"),
    season_type: str | None = Query(
        None, description="Regular Season, Playoffs, PlayIn or NBA Cup; all of them when absent"
    ),
    date_from: str | None = Query(None),
    date_to: str | None = Query(None),
    team_id: EntityId | None = None,
    opponent_id: EntityId | None = None,
    player_id: EntityId | None = None,
    where: WhereQuery = None,
    limit: int = Query(10, ge=1, le=50),
) -> Envelope[list[PlayerGameRow]]:
    """Single-game lines ranked by one stat."""
    ranked = _one_of(stat, GAME_STATS, "stat")
    one_season = _nba_season(season)
    start, end = parse_date(date_from, "date_from"), parse_date(date_to, "date_to")
    validate_date_range(start, end)
    query: dict[str, Any] = {
        "stat": ranked,
        "ascending": order == "asc",
        "season": one_season,
        "season_type": _season_type(season_type) if season_type else None,
        "date_from": start,
        "date_to": end,
        "team_id": team_id,
        "opponent_id": opponent_id,
        "player_id": player_id,
        "limit": limit,
    }
    conditions = _conditions(where, GAME_STATS)
    last = one_season or season_for_date(min(end or nba_today(), nba_today()))
    return await _read_stat_query(
        request,
        cache=cache,
        supabase=supabase,
        settings=settings,
        key=stat_query_key(settings, "player_games", **query, where=",".join(map(str, conditions))),
        ttl=season_ttl(last, TTLS.stat_queries),
        fetch=lambda database: fetch_player_games(database, **query, where=conditions),
    )


@router.get("/awards", response_model=Envelope[list[AwardRow]])
async def awards(
    request: Request,
    cache: CacheDep,
    supabase: SupabaseDep,
    settings: SettingsDep,
    award: str | None = Query(None, description=f"One of {', '.join(AWARDS)}"),
    season: str | None = Query(None, description="Season like 2015-16"),
    # A title goes to a whole roster, so 50 seasons of champions are about 750 rows.
    limit: int = Query(50, ge=1, le=1000),
) -> Envelope[list[AwardRow]]:
    """Award winners, newest season first. ``detail`` holds the team for all-league awards."""
    slug = _one_of(award, AWARDS, "award") if award else None
    one_season = _nba_season(season)
    return await _read_stat_query(
        request,
        cache=cache,
        supabase=supabase,
        settings=settings,
        key=stat_query_key(settings, "awards", award=slug, season=one_season, limit=limit),
        ttl=TTLS.awards,
        fetch=lambda database: fetch_awards(database, award=slug, season=one_season, limit=limit),
    )


@router.get("/resolve", response_model=Envelope[ResolveResult])
async def resolve(
    request: Request,
    supabase: SupabaseDep,
    resolver: ResolverDep,
    settings: SettingsDep,
    player: str | None = Query(None, max_length=120),
    team: str | None = Query(None, max_length=120),
) -> Envelope[ResolveResult]:
    """Match a name or ID to one player and one team; null means nobody has that name."""
    if supabase:
        try:
            result = ResolveResult(
                player=(
                    await resolve_player(supabase, player) if player and player.strip() else None
                ),
                team=await resolve_team(supabase, team) if team and team.strip() else None,
            )
            missing = (player and not result.player) or (team and not result.team)
            if not missing or not settings.nba_api_calls_allowed:
                _log_data_source(request, "db")
                return success(request, result)
        except Exception:
            logger.exception("name lookup failed; falling back to resolver catalog")
    # An empty catalog has not loaded, so it cannot say that a name does not exist.
    if not (resolver.players and resolver.teams):
        raise _database_unavailable("Name lookup")
    found_player = resolver.resolve_player(player) if player else None
    found_team = resolver.resolve_team(team) if team else None
    _log_data_source(request, "memory")
    return success(
        request,
        ResolveResult(
            player=ResolutionPayload(**asdict(found_player)) if found_player else None,
            team=ResolutionPayload(**asdict(found_team)) if found_team else None,
        ),
    )
