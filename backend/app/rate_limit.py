"""Simple rate limiting utilities."""

from __future__ import annotations

import asyncio
import hashlib
import math
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from datetime import time as clock_time

from fastapi import HTTPException, status

from .cache import RedisClientProtocol
from .config import Settings
from .franchises import NBA_TIMEZONE

WINDOW_SCRIPT = """
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('TTL', KEYS[1])
if ttl < 0 then
  ttl = tonumber(ARGV[1])
  redis.call('EXPIRE', KEYS[1], ttl)
end
return {count, ttl}
"""


class RateLimitExceeded(HTTPException):
    """HTTP exception representing a rate limit breach."""

    def __init__(
        self,
        retry_after: int,
        code: str = "RATE_LIMIT_EXCEEDED",
        message: str = "Too many requests.",
    ) -> None:
        self.retry_after = retry_after
        super().__init__(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail={"code": code, "message": message, "retryable": True},
            headers={"Retry-After": str(retry_after)},
        )


class AssistantLimitsUnavailable(HTTPException):
    """Questions cannot be counted, so none may be asked."""

    def __init__(self) -> None:
        super().__init__(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "code": "ASSISTANT_LIMITS_UNAVAILABLE",
                "message": "The assistant is unavailable right now.",
                "retryable": True,
            },
        )


def seconds_until_midnight(now: datetime) -> int:
    """Seconds left in the day in New York, which is 23 or 25 hours long twice a year."""
    local = now.astimezone(NBA_TIMEZONE)
    midnight = datetime.combine(local.date() + timedelta(days=1), clock_time(), NBA_TIMEZONE)
    # Subtracting in UTC counts real hours; two New York times would ignore the clock change.
    return max(math.ceil((midnight.astimezone(UTC) - now.astimezone(UTC)).total_seconds()), 1)


class RateLimiter:
    """Fixed-window budgets with atomic Redis updates and a local outage fallback.

    A window is a minute from the first request, or with ``daily`` a calendar day in New York.
    With ``strict`` a Redis outage raises instead: a local count would start again from zero.
    """

    def __init__(
        self,
        limit: int,
        redis_client: RedisClientProtocol | None = None,
        *,
        namespace: str = "nba:rl",
        daily: bool = False,
        strict: bool = False,
    ):
        self.limit = limit
        self.redis = redis_client
        self._hits: dict[str, tuple[int, float]] = {}
        self._lock = asyncio.Lock()
        self.namespace = namespace
        self.daily = daily
        self.strict = strict
        self._last_cleanup = 0.0

    def _key(self, identifier: str) -> str:
        return f"{self.namespace}:{hashlib.sha256(identifier.encode()).hexdigest()}"

    def _window(self, identifier: str) -> tuple[str, int]:
        """The counter's key and how many seconds a new one lasts."""
        if not self.daily:
            return self._key(identifier), 60
        now = datetime.now(UTC)
        # The date in the key starts a new count at midnight even if the old one lingers.
        day = now.astimezone(NBA_TIMEZONE).date()
        return f"{self._key(identifier)}:{day}", seconds_until_midnight(now)

    async def check(self, identifier: str) -> int:
        """Count one request and return how many are left; raise when it is over the limit."""
        key, seconds = self._window(identifier)
        if self.redis:
            try:
                count, ttl = await self.redis.eval(WINDOW_SCRIPT, 1, key, str(seconds))
                count, retry_after = int(count), max(int(ttl), 1)
            except Exception as exc:
                if self.strict:
                    raise AssistantLimitsUnavailable() from exc
                # fallback to in-memory tracking if redis hiccups
                count, retry_after = await self._count_in_memory(key, seconds)
        else:
            count, retry_after = await self._count_in_memory(key, seconds)
        if count > self.limit:
            raise RateLimitExceeded(retry_after)
        return self.limit - count

    async def _count_in_memory(self, key: str, seconds: int) -> tuple[int, int]:
        async with self._lock:
            now = time.monotonic()
            if now - self._last_cleanup >= 60:
                self._hits = {key: hit for key, hit in self._hits.items() if hit[1] > now}
                self._last_cleanup = now
            count, reset_at = self._hits.get(key, (0, now + seconds))
            if now >= reset_at:
                count = 0
                reset_at = now + seconds
            count += 1
            self._hits[key] = (count, reset_at)
            return count, max(math.ceil(reset_at - now), 1)


@dataclass(frozen=True)
class AssistantLimits:
    """How many assistant questions one visitor and the whole site may ask.

    These bound a bill, so when a configured Redis cannot count, no question is allowed.
    """

    visitor_minute: RateLimiter
    visitor_day: RateLimiter
    site_day: RateLimiter

    @classmethod
    def create(
        cls, settings: Settings, redis_client: RedisClientProtocol | None
    ) -> AssistantLimits:
        prefix = f"{settings.cache_key_prefix}:rl:assistant"
        return cls(
            RateLimiter(
                settings.assistant_visitor_questions_per_minute,
                redis_client,
                namespace=f"{prefix}:visitor-minute",
                strict=True,
            ),
            RateLimiter(
                settings.assistant_visitor_questions_per_day,
                redis_client,
                namespace=f"{prefix}:visitor-day",
                daily=True,
                strict=True,
            ),
            RateLimiter(
                settings.assistant_questions_per_day,
                redis_client,
                namespace=f"{prefix}:site-day",
                daily=True,
                strict=True,
            ),
        )

    async def take_question(self, visitor: str) -> int:
        """Count one question and return how many this visitor has left today.

        The site is counted last, so a question a visitor limit refuses never reaches it.
        """
        try:
            await self.visitor_minute.check(visitor)
        except RateLimitExceeded as exc:
            raise RateLimitExceeded(
                exc.retry_after,
                "ASSISTANT_VISITOR_LIMIT",
                "You are asking questions quickly. Wait a moment and try again.",
            ) from None
        try:
            visitor_left = await self.visitor_day.check(visitor)
        except RateLimitExceeded as exc:
            raise RateLimitExceeded(
                exc.retry_after,
                "ASSISTANT_VISITOR_LIMIT",
                "You have asked all your questions for today.",
            ) from None
        try:
            site_left = await self.site_day.check("site")
        except RateLimitExceeded as exc:
            raise RateLimitExceeded(
                exc.retry_after,
                "ASSISTANT_DAILY_LIMIT",
                "The assistant has answered all it can today.",
            ) from None
        return min(visitor_left, site_left)
