import asyncio
from datetime import datetime

import pytest

from app.config import Settings
from app.rate_limit import (
    WINDOW_SCRIPT,
    AssistantLimits,
    AssistantLimitsUnavailable,
    RateLimiter,
    RateLimitExceeded,
    seconds_until_midnight,
)


@pytest.mark.asyncio
async def test_rate_limiter_memory():
    limiter = RateLimiter(limit=2)
    await limiter.check("key")
    await limiter.check("key")
    with pytest.raises(RateLimitExceeded):
        await limiter.check("key")
    await limiter.check("other")


@pytest.mark.asyncio
async def test_rate_limiter_redis_uses_atomic_window():
    class FakeRedisClient:
        def __init__(self):
            self.count = 0
            self.calls = []

        async def eval(self, script, numkeys, key, seconds):
            self.calls.append((script, numkeys, key, seconds))
            self.count += 1
            return [self.count, 42]

    redis = FakeRedisClient()
    limiter = RateLimiter(limit=2, redis_client=redis)
    await limiter.check("secret-key")
    await limiter.check("secret-key")
    with pytest.raises(RateLimitExceeded) as error:
        await limiter.check("secret-key")
    assert error.value.headers == {"Retry-After": "42"}
    assert redis.calls == [(WINDOW_SCRIPT, 1, limiter._key("secret-key"), "60")] * 3
    assert "secret-key" not in redis.calls[0][2]


@pytest.mark.asyncio
async def test_redis_outage_falls_back_to_enforced_local_budget():
    class BrokenRedis:
        async def eval(self, *_args):
            raise RuntimeError("unavailable")

    limiter = RateLimiter(limit=1, redis_client=BrokenRedis())
    await limiter.check("one")
    with pytest.raises(RateLimitExceeded):
        await limiter.check("one")
    await limiter.check("two")


@pytest.mark.asyncio
async def test_concurrent_memory_requests_share_budget():
    limiter = RateLimiter(limit=5)
    results = await asyncio.gather(
        *(limiter.check("one") for _ in range(20)), return_exceptions=True
    )
    assert sorted(result for result in results if isinstance(result, int)) == [0, 1, 2, 3, 4]
    assert sum(isinstance(result, RateLimitExceeded) for result in results) == 15


@pytest.mark.asyncio
async def test_local_windows_expire_and_old_visitors_are_cleaned(monkeypatch):
    now = [1000.0]
    monkeypatch.setattr("app.rate_limit.time.monotonic", lambda: now[0])
    limiter = RateLimiter(limit=1)
    await limiter.check("old")
    now[0] += 60
    await limiter.check("new")
    assert len(limiter._hits) == 1
    await limiter.check("old")


@pytest.mark.parametrize(
    ("now", "hours"),
    [
        ("2026-12-25T23:00:00-05:00", 1),
        ("2026-12-26T04:00:00+00:00", 1),  # The same moment, told in UTC.
        ("2026-07-01T00:00:00-04:00", 24),
        ("2026-03-08T00:00:00-05:00", 23),  # Clocks go forward.
        ("2026-11-01T00:00:00-04:00", 25),  # Clocks go back.
    ],
)
def test_a_day_ends_at_midnight_in_new_york(now, hours):
    assert seconds_until_midnight(datetime.fromisoformat(now)) == hours * 3600


@pytest.mark.asyncio
async def test_a_daily_count_starts_again_at_midnight_in_new_york(monkeypatch):
    clock = ["2026-12-26T04:59:00+00:00"]

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime.fromisoformat(clock[0]).astimezone(tz)

    monkeypatch.setattr("app.rate_limit.datetime", Clock)
    limiter = RateLimiter(1, daily=True)
    assert await limiter.check("one") == 0
    with pytest.raises(RateLimitExceeded) as error:
        await limiter.check("one")
    assert error.value.retry_after == 60
    clock[0] = "2026-12-26T05:00:00+00:00"
    assert await limiter.check("one") == 0


def _limits(minute=6, day=30, site=200, redis=None):
    settings = Settings(
        _env_file=None,
        assistant_visitor_questions_per_minute=minute,
        assistant_visitor_questions_per_day=day,
        assistant_questions_per_day=site,
    )
    return AssistantLimits.create(settings, redis)


async def _refusal(limits, visitor):
    with pytest.raises(RateLimitExceeded) as error:
        await limits.take_question(visitor)
    return error.value.detail["code"], error.value.retry_after


@pytest.mark.asyncio
async def test_a_refused_question_leaves_the_sites_count_alone():
    for options in ({"minute": 1}, {"day": 1}):
        limits = _limits(site=3, **options)
        assert await limits.take_question("one") >= 0
        for _ in range(5):
            code, retry_after = await _refusal(limits, "one")
            assert code == "ASSISTANT_VISITOR_LIMIT"
            assert retry_after <= 60 or "day" in options
        # Two of the site's three questions are still there for others, and then none.
        await limits.take_question("two")
        assert await limits.take_question("three") == 0
        assert (await _refusal(limits, "four"))[0] == "ASSISTANT_DAILY_LIMIT"


@pytest.mark.asyncio
async def test_the_answer_says_how_many_questions_are_left():
    assert [await _limits(day=2, site=9).take_question("one")] == [1]
    assert [await _limits(day=9, site=2).take_question("one")] == [1]
    # Zero turns the assistant off.
    assert (await _refusal(_limits(site=0), "one"))[0] == "ASSISTANT_DAILY_LIMIT"


@pytest.mark.asyncio
async def test_no_question_is_allowed_while_redis_cannot_count_it():
    class BrokenRedis:
        async def eval(self, *_args):
            raise RuntimeError("unavailable")

    # Counting in memory instead would let every outage and restart begin the day again.
    limits = _limits(redis=BrokenRedis())
    with pytest.raises(AssistantLimitsUnavailable) as error:
        await limits.take_question("one")
    assert error.value.status_code == 503
    assert error.value.detail["code"] == "ASSISTANT_LIMITS_UNAVAILABLE"
    # Reading pages goes on.
    assert await RateLimiter(2, BrokenRedis()).check("one") == 1
