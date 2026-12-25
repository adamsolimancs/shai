"""FastAPI dependency helpers."""

from __future__ import annotations

from typing import Any, cast

from fastapi import Request

from .cache import CacheBackend
from .config import Settings, get_settings
from .database import DatabaseClient
from .rate_limit import AssistantLimits, RateLimiter
from .resolvers import NameResolver
from .services.nba import NBAStatsClient
from .services.news import NewsService
from .services.videos import VideoService


def get_app_state(request: Request) -> dict[str, Any]:
    return cast(dict[str, Any], request.app.state.__dict__)


def get_settings_dependency() -> Settings:
    return get_settings()


def get_nba_client(request: Request) -> NBAStatsClient:
    return cast(NBAStatsClient, request.app.state.nba_client)


def get_news_client(request: Request) -> NewsService:
    return cast(NewsService, request.app.state.news_client)


def get_video_client(request: Request) -> VideoService:
    return cast(VideoService, request.app.state.video_client)


def get_cache_backend(request: Request) -> CacheBackend:
    return cast(CacheBackend, request.app.state.cache)


def get_database_client(request: Request) -> DatabaseClient | None:
    return cast(DatabaseClient | None, request.app.state.database)


def get_resolver(request: Request) -> NameResolver:
    return cast(NameResolver, request.app.state.resolver)


def get_rate_limiter(request: Request) -> RateLimiter:
    return cast(RateLimiter, request.app.state.rate_limiter)


def get_shared_rate_limiter(request: Request) -> RateLimiter:
    return cast(RateLimiter, request.app.state.shared_rate_limiter)


def get_service_rate_limiter(request: Request) -> RateLimiter:
    return cast(RateLimiter, request.app.state.service_rate_limiter)


def get_assistant_limits(request: Request) -> AssistantLimits:
    return cast(AssistantLimits, request.app.state.assistant_limits)
