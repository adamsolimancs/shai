"""A disposable PostgreSQL cluster built from the tracked schema, for real SQL tests."""

from __future__ import annotations

import glob
import os
import shutil
import subprocess
import sys
import tempfile
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
import pytest_asyncio

from app.auth import require_api_key
from app.cache import InMemoryCacheBackend
from app.config import Settings
from app.database import DatabaseClient
from app.dependencies import (
    get_assistant_limits,
    get_cache_backend,
    get_database_client,
    get_nba_client,
    get_rate_limiter,
    get_resolver,
    get_service_rate_limiter,
    get_settings_dependency,
    get_shared_rate_limiter,
)
from app.main import app
from app.rate_limit import AssistantLimits, RateLimiter
from app.resolvers import NameResolver
from app.schemas import CacheMeta
from app.services.nba import ServiceResult

API_KEY = "k" * 32
DATABASE_DIR = Path(__file__).resolve().parents[2] / "database"


def _postgres_bin() -> Path | None:
    found = shutil.which("initdb")
    if found:
        return Path(found).parent
    installed = sorted(glob.glob("/usr/lib/postgresql/*/bin/initdb"))
    return Path(installed[-1]).parent if installed else None


@pytest.fixture(scope="session")
def postgres_url() -> Iterator[str]:
    """Socket-only cluster; never touches a configured database."""
    binaries = _postgres_bin()
    if binaries is None:
        message = "PostgreSQL server binaries are required for the read-route tests"
        if os.environ.get("CI"):
            pytest.fail(message)
        pytest.skip(message)
    env = {key: value for key, value in os.environ.items() if not key.startswith("PG")}

    def run(*command: str, **kwargs: str) -> None:
        result = subprocess.run(
            [str(binaries / command[0]), *command[1:]],
            env=env,
            text=True,
            capture_output=True,
            **kwargs,
        )
        if result.returncode:
            raise RuntimeError(f"{command[0]} failed: {result.stderr}")

    baseline = subprocess.run(
        [sys.executable, str(DATABASE_DIR / "build_baseline.py")],
        text=True,
        capture_output=True,
        check=True,
    ).stdout
    # Unix socket paths have a short length limit, so avoid the default macOS temp folder.
    with tempfile.TemporaryDirectory(prefix="shai-api-", dir="/tmp") as folder:
        data = f"{folder}/data"
        run("initdb", "-D", data, "-A", "trust", "-U", "postgres", "--no-locale", "-E", "UTF8")
        options = f"-h '' -k {folder} -c fsync=off"
        run("pg_ctl", "-D", data, "-l", f"{folder}/log", "-o", options, "-w", "start")
        try:
            psql = ["psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-h", folder, "-U", "postgres"]
            run(*psql, input=baseline)
            seed = (Path(__file__).parent / "read_routes_seed.sql").read_text()
            run(*psql, input=seed)
            yield f"postgresql://postgres@/postgres?host={folder}"
        finally:
            run("pg_ctl", "-D", data, "-m", "immediate", "-w", "stop")


class ForbiddenClient:
    """Stands in for the NBA client in production, where no route may need it."""

    def __getattr__(self, name: str) -> Any:
        raise AssertionError(f"route needed the live NBA client: {name}")


class LiveClient:
    """Answers NBA client calls with `answers` and records them, without a network."""

    def __init__(self) -> None:
        self.answers: dict[str, Any] = {}
        self.calls: list[tuple[str, tuple[Any, ...], dict[str, Any]]] = []

    def __getattr__(self, name: str) -> Any:
        async def call(*args: Any, **kwargs: Any) -> Any:
            self.calls.append((name, args, kwargs))
            answer = self.answers[name]
            if isinstance(answer, tuple):  # Pages come back as rows, cache details, pagination.
                return answer
            return ServiceResult(answer, CacheMeta(hit=False))

        return call


def _provide(value: Any) -> Any:
    # FastAPI would read a lambda's default argument as a query parameter.
    return lambda: value


@asynccontextmanager
async def _serve(
    settings: Settings, nba_client: Any, monkeypatch: pytest.MonkeyPatch, *, database: bool = True
) -> AsyncIterator[SimpleNamespace]:
    """The whole API over HTTP with its own cache, and PostgreSQL unless told otherwise."""
    client_database = DatabaseClient(settings) if database else None
    cache = InMemoryCacheBackend(settings)
    resolver = NameResolver(cache, client_database, allow_upstream=False)
    await resolver.initialize()
    limiter = RateLimiter(limit=10_000)
    monkeypatch.setattr(app.state, "redis", None, raising=False)
    provided = {
        get_settings_dependency: settings,
        get_cache_backend: cache,
        get_database_client: client_database,
        get_nba_client: nba_client,
        get_resolver: resolver,
        get_rate_limiter: limiter,
        get_shared_rate_limiter: limiter,
        get_service_rate_limiter: limiter,
        get_assistant_limits: AssistantLimits.create(settings, None),
        require_api_key: API_KEY,
    }
    for dependency, value in provided.items():
        monkeypatch.setitem(app.dependency_overrides, dependency, _provide(value))

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:

        async def request(
            method: str, path: str, expect: int = 200, headers: Any = None, **options: Any
        ) -> Any:
            response = await client.request(method, f"/v1/{path}", headers=headers, **options)
            assert response.status_code == expect, response.text
            return response.json()

        async def get(path: str, expect: int = 200, headers: Any = None, **params: Any) -> Any:
            return await request("GET", path, expect, headers, params=params or None)

        yield SimpleNamespace(
            get=get,
            request=request,
            cache=cache,
            database=client_database,
            settings=settings,
            resolver=resolver,
            live=nba_client,
        )
    if client_database:
        await client_database.close()


@pytest_asyncio.fixture
async def api(postgres_url: str, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[Any]:
    """Production: stored data only."""
    settings = Settings(
        _env_file=None,
        environment="production",
        api_key=API_KEY,
        admin_api_key="admin",
        database_url=postgres_url,
    )
    async with _serve(settings, ForbiddenClient(), monkeypatch) as served:
        yield served


@pytest_asyncio.fixture(params=["empty database", "broken database", "no database"])
async def dev_api(
    request: pytest.FixtureRequest, postgres_url: str, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[Any]:
    """Development with live NBA calls switched on, for data the database cannot give."""
    settings = Settings(
        _env_file=None,
        environment="development",
        api_key=API_KEY,
        allow_nba_api_in_development=True,
        database_url=postgres_url,
    )
    with_database = request.param != "no database"
    async with _serve(settings, LiveClient(), monkeypatch, database=with_database) as served:
        if request.param == "broken database":

            async def broken(*_args: Any, **_kwargs: Any) -> Any:
                raise OSError("connection refused")

            served.database.fetch = broken
        yield served
