import asyncio
from datetime import UTC, datetime, timedelta

import httpx
import pytest

from app.cache import InMemoryCacheBackend
from app.config import Settings
from app.schemas import NewsArticle
from app.services.news import NewsService, NewsUpstreamError, ScrapedArticle


class DummySupabase:
    def __init__(self, rows=None):
        self.rows = rows or []

    async def fetch(self, query, *_args):
        assert "news_articles" in query
        return list(self.rows)


def _service(settings: Settings | None = None, supabase: DummySupabase | None = None):
    settings = settings or Settings(_env_file=None)
    cache = InMemoryCacheBackend(settings)
    return NewsService(settings, cache, supabase), cache


def test_parse_rss_feed_drops_promotions_and_other_sports():
    service, _ = _service()
    xml = """
    <rss><channel>
      <item>
        <title>NBA news</title>
        <link>https://example.com/nba/news/1</link>
        <description><![CDATA[<p>Great game</p>]]></description>
        <pubDate>Tue, 10 Oct 2024 10:00:00 GMT</pubDate>
        <enclosure url="https://example.com/image.jpg" type="image/jpeg" />
      </item>
      <item>
        <title>Use this bonus code for NFL games</title>
        <link>https://example.com/betting/news/promo</link>
        <pubDate>Tue, 10 Oct 2024 11:00:00 GMT</pubDate>
      </item>
    </channel></rss>
    """
    articles = service._parse_rss_feed(xml, source="ESPN")
    assert [article.title for article in articles] == ["NBA news"]
    assert articles[0].summary == "Great game"
    assert articles[0].image_url == "https://example.com/image.jpg"


def test_dedupe_articles_prefers_latest():
    service, _ = _service()
    older = ScrapedArticle(
        id="1",
        source="ESPN",
        title="Older",
        summary="",
        url="https://example.com/story",
        published_at=datetime(2024, 1, 1, tzinfo=UTC),
    )
    newer = ScrapedArticle(
        id="2",
        source="ESPN",
        title="Newer",
        summary="",
        url="https://example.com/story",
        published_at=datetime(2024, 2, 1, tzinfo=UTC),
    )
    deduped = service._dedupe_articles([older, newer])
    assert len(deduped) == 1
    assert deduped[0].title == "Newer"


def test_parse_datetime_handles_iso_and_rfc():
    service, _ = _service()
    iso = service._parse_datetime("2024-10-10T10:00:00Z")
    assert iso.tzinfo == UTC
    rfc = service._parse_datetime("Tue, 10 Oct 2024 10:00:00 GMT")
    assert rfc.tzinfo == UTC


@pytest.mark.asyncio
async def test_get_latest_uses_cache():
    settings = Settings(_env_file=None)
    service, cache = _service(settings)
    payload = [
        NewsArticle(
            id="1",
            source="ESPN",
            title="Cached",
            summary="",
            url="https://example.com/story",
            published_at=datetime(2024, 1, 1, tzinfo=UTC),
        ).model_dump()
    ]
    await cache.set("news:latest", payload, ttl=60)

    articles, meta = await service.get_latest()
    assert meta.hit is True
    assert meta.stale is False
    assert articles[0].title == "Cached"


@pytest.mark.asyncio
async def test_get_latest_returns_stale_on_failure(monkeypatch: pytest.MonkeyPatch):
    settings = Settings(_env_file=None)
    service, cache = _service(settings)
    payload = [
        NewsArticle(
            id="1",
            source="ESPN",
            title="Stale",
            summary="",
            url="https://example.com/story",
            published_at=datetime(2024, 1, 1, tzinfo=UTC),
        ).model_dump()
    ]
    await cache.set("news:latest", payload, ttl=0)

    async def fail_scrape():
        raise RuntimeError("down")

    monkeypatch.setattr(service, "_scrape_sources", fail_scrape)

    articles, meta = await service.get_latest()
    assert meta.hit is True
    assert meta.stale is True
    assert articles[0].title == "Stale"


def _row(title: str, age: timedelta) -> dict:
    return {
        "id": title,
        "source": "CBS Sports",
        "title": title,
        "summary": "Stored summary",
        "url": f"https://example.com/{title}",
        "published_at": (datetime.now(UTC) - age).isoformat(),
        "image_url": None,
    }


PRODUCTION = {
    "_env_file": None,
    "environment": "production",
    "api_key": "a" * 32,
    "database_url": "postgresql://localhost/test",
}
RSS = """<rss><channel><item>
<title>NBA trade</title><link>https://example.com/nba/{name}</link>
<description>{summary}</description><pubDate>Tue, 22 Dec 2026 10:00:00 GMT</pubDate>
</item></channel></rss>"""


def _serve(service: NewsService, handler) -> None:
    service._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))


@pytest.mark.asyncio
async def test_recent_stored_news_is_used_before_the_feeds(monkeypatch: pytest.MonkeyPatch):
    database = DummySupabase([_row("stored", timedelta(hours=1))])
    service, cache = _service(supabase=database)

    async def fail_scrape():
        raise AssertionError("feeds should not be read when stored news is recent")

    monkeypatch.setattr(service, "_scrape_sources", fail_scrape)

    articles, meta = await service.get_latest()

    assert (meta.hit, meta.stale) == (False, False)
    assert meta.as_of is None  # A database read is not a new source observation.
    _, cached_meta = await service.get_latest()
    assert cached_meta.as_of is None
    assert articles[0].title == "stored"
    assert (await cache.get("news:latest"))[0]["title"] == "stored"


@pytest.mark.asyncio
async def test_production_reads_publisher_feeds_with_nba_access_off():
    service, _ = _service(Settings(**PRODUCTION), DummySupabase([_row("old", timedelta(days=9))]))
    requests = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request.url.host)
        if "espn" in request.url.host:
            return httpx.Response(403)
        return httpx.Response(200, text=RSS.format(name="cbs", summary="word " * 200))

    _serve(service, handler)
    articles, meta = await service.get_latest()
    # One feed failing does not lose the other.
    assert [article.url for article in articles] == ["https://example.com/nba/cbs"]
    assert all(len(article.summary) <= 300 for article in articles)
    assert articles[0].summary.endswith("word…")
    assert meta.as_of is not None
    _, second = await service.get_latest()
    assert second.hit is True
    assert len(requests) == 2


@pytest.mark.asyncio
async def test_slow_feeds_are_bounded_and_not_retried_on_every_request():
    settings = Settings(**PRODUCTION, news_http_timeout_seconds=0.5)
    service, _ = _service(settings, DummySupabase([_row("old", timedelta(days=9))]))
    calls = []

    async def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.host)
        await asyncio.sleep(30)
        return httpx.Response(200)

    _serve(service, handler)
    started = asyncio.get_running_loop().time()
    # Concurrent visitors share one attempt.
    results = await asyncio.gather(*(service.get_latest() for _ in range(5)))
    assert asyncio.get_running_loop().time() - started < 2
    assert all(articles[0].title == "old" and meta.stale for articles, meta in results)
    articles, _ = await service.get_latest()
    assert articles[0].title == "old"
    assert len(calls) == 2


@pytest.mark.asyncio
async def test_no_feed_and_no_stored_news_is_an_error():
    service, _ = _service(Settings(**PRODUCTION), DummySupabase())
    _serve(service, lambda _request: httpx.Response(503))
    with pytest.raises(NewsUpstreamError):
        await service.get_latest()


@pytest.mark.asyncio
async def test_disabled_feeds_leave_stored_news():
    settings = Settings(**PRODUCTION, news_fetch_enabled=False)
    service, _ = _service(settings, DummySupabase([_row("old", timedelta(days=9))]))
    _serve(service, lambda _request: pytest.fail("feeds are disabled"))
    articles, meta = await service.get_latest()
    assert (articles[0].title, meta.stale) == ("old", True)


def test_articles_keep_stable_ids_and_need_a_real_date_and_link():
    service, _ = _service()
    first = service._parse_rss_feed(RSS.format(name="a", summary=""), source="CBS Sports")[0]
    again = service._parse_rss_feed(RSS.format(name="a", summary=""), source="CBS Sports")[0]
    assert first.id == again.id == "cbs-sports-67b3ba0a948ca2d0"
    undated = RSS.format(name="a", summary="").replace("Tue, 22 Dec 2026 10:00:00 GMT", "")
    assert service._parse_rss_feed(undated, source="CBS Sports") == []
    unsafe = RSS.format(name="a", summary="").replace("https://example.com/", "javascript:/")
    assert service._parse_rss_feed(unsafe, source="CBS Sports") == []


@pytest.mark.asyncio
async def test_feeds_are_merged_newest_first_and_limited():
    service, _ = _service(Settings(_env_file=None, news_max_articles=5))

    def handler(request: httpx.Request) -> httpx.Response:
        days = (1, 3, 5) if "espn" in request.url.host else (2, 4, 6)
        items = "".join(
            f"<item><title>{day}</title><link>https://example.com/nba/{day}</link>"
            f"<pubDate>{day:02d} Dec 2026 10:00:00 GMT</pubDate></item>"
            for day in days
        )
        return httpx.Response(200, text=f"<rss><channel>{items}</channel></rss>")

    _serve(service, handler)
    articles, _ = await service.get_latest()
    assert [article.title for article in articles] == ["6", "5", "4", "3", "2"]
    assert {article.source for article in articles} == {"ESPN", "CBS Sports"}


@pytest.mark.asyncio
async def test_one_failing_feed_leaves_the_other():
    service, _ = _service()

    def handler(request: httpx.Request) -> httpx.Response:
        if "espn" in request.url.host:
            return httpx.Response(200, text="<rss><unfinished")
        return httpx.Response(200, text=RSS.format(name="a", summary=""))

    _serve(service, handler)
    articles, meta = await service.get_latest()
    assert [article.source for article in articles] == ["CBS Sports"]
    assert meta.stale is False


@pytest.mark.asyncio
async def test_news_survives_a_broken_cache_and_a_broken_database():
    class Down:
        async def fetch(self, *_args):
            raise OSError("connection refused")

    service, cache = _service(Settings(**PRODUCTION), Down())

    async def broken(*_args, **_kwargs):
        raise OSError("cache unavailable")

    cache.get = cache.get_stale = cache.set = broken
    _serve(service, lambda _request: httpx.Response(200, text=RSS.format(name="a", summary="")))
    articles, _ = await service.get_latest()
    assert articles[0].title == "NBA trade"
    # With the feeds gone too there is nothing left to show, and that is a clear error.
    _serve(service, lambda _request: httpx.Response(503))
    with pytest.raises(NewsUpstreamError):
        await service.get_latest()


@pytest.mark.asyncio
async def test_unreadable_stored_articles_are_skipped_and_times_become_utc():
    good = _row("good", timedelta(hours=1))
    local = datetime.fromisoformat(good["published_at"]).replace(tzinfo=None)
    rows = [{**good, "published_at": local.isoformat()}, {**good, "published_at": "soon"}]
    service, _ = _service(Settings(**PRODUCTION), DummySupabase(rows))
    _serve(service, lambda _request: pytest.fail("stored news is recent enough"))
    articles, _ = await service.get_latest()
    assert [article.published_at for article in articles] == [local.replace(tzinfo=UTC)]


def test_feed_items_without_the_basics_are_skipped():
    service, _ = _service()
    item = RSS.format(name="a", summary="")
    for broken in (
        item.replace("NBA trade", " "),
        item.replace("https://example.com/nba/a", ""),
        item.replace("Tue, 22 Dec 2026 10:00:00 GMT", "yesterday"),
    ):
        assert service._parse_rss_feed(broken, source="ESPN") == []
