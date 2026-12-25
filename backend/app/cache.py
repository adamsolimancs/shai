"""Caching utilities with Redis + in-memory fallback."""

from __future__ import annotations

import json
import logging
import time
from collections import OrderedDict
from dataclasses import dataclass
from typing import Any, Protocol

import httpx
from fastapi.encoders import jsonable_encoder

from .config import Settings

logger = logging.getLogger(__name__)


class CacheBackend(Protocol):
    """Protocol describing cache operations."""

    async def get(self, key: str) -> Any | None: ...

    async def set(self, key: str, value: Any, ttl: int) -> None: ...

    async def get_stale(self, key: str) -> Any | None: ...

    async def delete(self, key: str) -> None: ...

    async def close(self) -> None: ...


class RedisClientProtocol(Protocol):
    """Subset of Redis operations used by the backend."""

    async def ping(self) -> Any: ...

    async def get(self, key: str) -> str | None: ...

    async def set(
        self,
        key: str,
        value: str,
        *,
        ex: int | None = None,
        px: int | None = None,
        nx: bool = False,
    ) -> Any: ...

    async def delete(self, *keys: str) -> int | None: ...

    async def incr(self, key: str) -> int: ...

    async def expire(self, key: str, seconds: int) -> int: ...

    async def ttl(self, key: str) -> int: ...

    async def eval(self, script: str, numkeys: int, *args: str) -> Any: ...

    async def close(self) -> None: ...


@dataclass
class CacheResult:
    """Represents a cache lookup outcome."""

    hit: bool
    stale: bool


class UpstashRedisClient:
    """Minimal async Upstash REST client for Redis-compatible commands."""

    def __init__(
        self,
        *,
        url: str,
        token: str,
        timeout: float = 5.0,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self._request_url = f"{url.rstrip('/')}/"
        self._client = http_client or httpx.AsyncClient(timeout=timeout)
        self._client.headers["Authorization"] = f"Bearer {token}"

    @staticmethod
    def _operation_label(command_name: str) -> str:
        if command_name == "GET":
            return "cache download"
        if command_name == "SET":
            return "cache upload"
        if command_name == "PING":
            return "cache ping"
        return "cache operation"

    async def _execute(self, *command: str) -> Any:
        command_name = str(command[0]).upper() if command else "UNKNOWN"
        operation = self._operation_label(command_name)
        try:
            response = await self._client.post(self._request_url, json=list(command))
            response.raise_for_status()
            payload = response.json()
        except Exception as exc:
            raise RuntimeError(f"{operation} failed") from exc
        if not isinstance(payload, dict):
            raise RuntimeError(f"{operation} failed")
        if "error" in payload:
            raise RuntimeError(f"{operation} failed")
        return payload.get("result")

    async def ping(self) -> Any:
        return await self._execute("PING")

    async def get(self, key: str) -> str | None:
        result = await self._execute("GET", key)
        return str(result) if result is not None else None

    async def set(
        self,
        key: str,
        value: str,
        *,
        ex: int | None = None,
        px: int | None = None,
        nx: bool = False,
    ) -> Any:
        command = ["SET", key, value]
        if ex is not None:
            command.extend(["EX", str(ex)])
        if px is not None:
            command.extend(["PX", str(px)])
        if nx:
            command.append("NX")
        return await self._execute(*command)

    async def delete(self, *keys: str) -> int | None:
        if not keys:
            return 0
        result = await self._execute("DEL", *keys)
        return int(result) if result is not None else None

    async def incr(self, key: str) -> int:
        result = await self._execute("INCR", key)
        return int(result)

    async def expire(self, key: str, seconds: int) -> int:
        result = await self._execute("EXPIRE", key, str(seconds))
        return int(result)

    async def ttl(self, key: str) -> int:
        result = await self._execute("TTL", key)
        return int(result)

    async def eval(self, script: str, numkeys: int, *args: str) -> Any:
        return await self._execute("EVAL", script, str(numkeys), *args)

    async def close(self) -> None:
        await self._client.aclose()


class RedisCacheBackend:
    """Redis wrapper implementing the CacheBackend protocol."""

    def __init__(self, client: RedisClientProtocol, settings: Settings):
        self.client = client
        self.settings = settings

    async def get(self, key: str) -> Any | None:
        raw = await self.client.get(key)
        return json.loads(raw) if raw else None

    async def set(self, key: str, value: Any, ttl: int) -> None:
        payload = json.dumps(jsonable_encoder(value), default=str)
        await self.client.set(key, payload, ex=ttl)
        # keep a stale copy for graceful degradation
        stale_ttl = max(ttl, self.settings.cache_stale_ttl_seconds)
        await self.client.set(f"{key}:stale", payload, ex=stale_ttl)

    async def get_stale(self, key: str) -> Any | None:
        raw = await self.client.get(f"{key}:stale")
        return json.loads(raw) if raw else None

    async def delete(self, key: str) -> None:
        await self.client.delete(key, f"{key}:stale")

    async def close(self) -> None:
        await self.client.close()


class InMemoryCacheBackend:
    """Bounded in-process cache: least recently written entries leave first."""

    MAX_ENTRIES = 1000

    def __init__(self, settings: Settings):
        self.settings = settings
        # key -> (value, fresh until, usable as a stale copy until)
        self._data: OrderedDict[str, tuple[Any, float, float]] = OrderedDict()

    async def get(self, key: str) -> Any | None:
        value, fresh_until, _ = self._data.get(key, (None, 0.0, 0.0))
        return value if fresh_until > time.time() else None

    async def set(self, key: str, value: Any, ttl: int) -> None:
        now = time.time()
        stale_ttl = max(ttl, self.settings.cache_stale_ttl_seconds)
        self._data[key] = (jsonable_encoder(value), now + ttl, now + stale_ttl)
        self._data.move_to_end(key)
        while len(self._data) > self.MAX_ENTRIES:
            self._data.popitem(last=False)

    async def get_stale(self, key: str) -> Any | None:
        value, _, stale_until = self._data.get(key, (None, 0.0, 0.0))
        return value if stale_until > time.time() else None

    async def delete(self, key: str) -> None:
        self._data.pop(key, None)

    async def close(self) -> None:
        self._data.clear()


def create_redis_client(settings: Settings) -> UpstashRedisClient | None:
    """A client for the shared Redis, or None when none is configured. It does not connect yet."""
    if not (settings.upstash_redis_rest_url and settings.upstash_redis_rest_token):
        return None
    return UpstashRedisClient(
        url=settings.upstash_redis_rest_url,
        token=settings.upstash_redis_rest_token,
        timeout=settings.cache_redis_timeout_seconds,
    )


async def init_cache(settings: Settings) -> tuple[CacheBackend, Any | None]:
    """Instantiate the preferred cache backend."""

    if redis_client := create_redis_client(settings):
        try:
            await redis_client.ping()
            return RedisCacheBackend(redis_client, settings), redis_client
        except Exception:
            logger.warning("cache unavailable; using in-memory cache")
            await redis_client.close()
    return InMemoryCacheBackend(settings), None
