"""The server as it starts in production, with its real cache, database pool and limits."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import httpx
import pytest

from app import cache, dependencies, main
from app.cache import InMemoryCacheBackend
from app.config import Settings, get_settings
from app.franchises import nba_today, season_for_date
from app.main import app, lifespan


@pytest.fixture
def production(postgres_url, monkeypatch):
    settings = Settings(
        _env_file=None,
        environment="production",
        api_key="k" * 32,
        database_url=postgres_url,
        news_fetch_enabled=False,
    )
    monkeypatch.setattr(main, "get_settings", lambda: settings)
    monkeypatch.setattr(dependencies, "get_settings", lambda: settings)
    monkeypatch.setitem(app.dependency_overrides, get_settings, lambda: settings)
    return settings


def _client(**options):
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    return httpx.AsyncClient(transport=transport, base_url="http://test", **options)


@pytest.mark.asyncio
async def test_a_started_server_answers_from_the_database_and_shuts_down(production):
    async with lifespan(app):
        assert isinstance(app.state.cache, InMemoryCacheBackend)
        # Live refreshes are off, so the only background task loads the name list.
        (names,) = app.state.background_tasks
        await names
        async with _client(headers={"x-api-key": production.api_key}) as client:
            ready = await client.get("/readiness")
            assert (ready.status_code, ready.json()["status"]) == (200, "ok")
            teams = await client.get("/v1/teams", params={"season": "2003-04"})
            assert "OKC" in {team["abbreviation"] for team in teams.json()["data"]}
            found = await client.get("/v1/resolve", params={"player": "Kobe Bryant"})
            assert found.json()["data"]["player"]["id"] == 977
            news = await client.get("/v1/news")
            assert (news.status_code, news.json()["error"]["retryable"]) == (502, True)
        assert app.state.resolver.players["kobe bryant"]["id"] == 977
        pool = app.state.database._pool
    assert pool.is_closing()
    assert app.state.news_client._client.is_closed


@pytest.mark.asyncio
async def test_stored_news_reaches_visitors_newest_first(production):
    production.news_max_articles = 5
    now = datetime.now(UTC)
    rows = [
        {
            "id": f"stored-{hours}",
            "source": "ESPN",
            "title": f"{hours} hours old",
            "summary": "",
            "url": f"https://example.com/{hours}",
            "published_at": (now - timedelta(hours=hours)).isoformat(),
        }
        for hours in (3, 1, 7, 5, 2, 6, 4)
    ]
    async with lifespan(app), _client(headers={"x-api-key": production.api_key}) as client:
        database = app.state.database
        await database.upsert("news_articles", rows, on_conflict="id")
        try:
            answer = await client.get("/v1/news")
        finally:
            pool = await database._get_pool()
            await pool.execute("DELETE FROM news_articles WHERE id LIKE 'stored-%'")
    titles = [article["title"] for article in answer.json()["data"]]
    assert titles == [f"{hours} hours old" for hours in (1, 2, 3, 4, 5)]


@pytest.mark.asyncio
async def test_seasons_are_still_listed_when_the_database_fails(production, monkeypatch):
    async def broken(*_args, **_kwargs):
        raise OSError("connection refused")

    async with lifespan(app), _client(headers={"x-api-key": production.api_key}) as client:
        monkeypatch.setattr(app.state.database, "fetch", broken)
        answer = await client.get("/v1/meta")
    assert answer.status_code == 200
    seasons = answer.json()["data"]["supported_seasons"]
    assert "1996-97" in seasons and season_for_date(nba_today()) in seasons


@pytest.mark.asyncio
@pytest.mark.parametrize("headers", [{}, {"x-api-key": "wrong"}])
async def test_a_started_server_refuses_a_missing_or_wrong_key(production, headers):
    async with lifespan(app), _client(headers=headers) as client:
        answer = await client.get("/v1/teams", params={"season": "2003-04"})
    assert answer.status_code in (401, 403)
    assert answer.json()["ok"] is False


@pytest.mark.asyncio
async def test_an_unexpected_error_hides_its_details(production, monkeypatch):
    async def broken(*_args, **_kwargs):
        raise RuntimeError("postgresql://user:hunter2@db")

    async with lifespan(app), _client(headers={"x-api-key": production.api_key}) as client:
        monkeypatch.setattr(app.state.news_client, "get_latest", broken)
        answer = await client.get("/v1/news")
    assert answer.status_code == 500
    assert answer.json()["error"]["code"] == "INTERNAL_ERROR"
    assert "hunter2" not in answer.text


@pytest.mark.asyncio
async def test_a_redis_that_is_down_at_startup_stops_questions_but_not_pages(
    production, monkeypatch
):
    calls = []

    class DownRedis:
        def __init__(self, **_options):
            pass

        async def ping(self):
            raise OSError("connection refused")

        async def eval(self, *_args):
            calls.append("eval")
            if len(calls) == 1:
                raise OSError("connection refused")
            return [1, 60]

        async def close(self):
            calls.append("close")

    monkeypatch.setattr(cache, "UpstashRedisClient", DownRedis)
    production.upstash_redis_rest_url = "https://redis.example"
    production.upstash_redis_rest_token = "token"
    async with lifespan(app), _client(headers={"x-api-key": production.api_key}) as client:
        assert isinstance(app.state.cache, InMemoryCacheBackend)
        calls.clear()
        assert (await client.get("/v1/teams", params={"season": "2003-04"})).status_code == 200
        refused = await client.post("/v1/assistant/turns")
        assert (refused.status_code, refused.json()["error"]["code"]) == (
            503,
            "ASSISTANT_LIMITS_UNAVAILABLE",
        )
        # It asks again each time, so questions come back with Redis and need no restart.
        assert (await client.post("/v1/assistant/turns")).status_code == 200
    assert calls[-1] == "close"
