"""Collect NBA headlines from publisher feeds: title, source, link, blurb, and image URL."""

from __future__ import annotations

import asyncio
import hashlib
import logging
import textwrap
import time
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from email.utils import parsedate_to_datetime
from xml.etree import ElementTree

import httpx
from bs4 import BeautifulSoup
from fastapi import HTTPException, status

from ..cache import CacheBackend
from ..cache_helpers import read_cache_as_of, write_cache_as_of
from ..config import Settings
from ..database import DatabaseClient
from ..schemas import CacheMeta, NewsArticle
from ..services.store import fetch_news_articles

logger = logging.getLogger(__name__)

SUMMARY_CHARACTERS = 300
# Stored articles older than this only stand in when the feeds cannot be read.
STORED_NEWS_MAX_AGE = timedelta(hours=12)
RETRY_AFTER_FAILURE_SECONDS = 60


class NewsUpstreamError(HTTPException):
    """Raised when all upstream news sources fail."""

    def __init__(self, message: str):
        super().__init__(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail={"code": "NEWS_UPSTREAM_ERROR", "message": message, "retryable": True},
        )


@dataclass(slots=True)
class ScrapedArticle:
    """Internal representation before validation."""

    id: str
    source: str
    title: str
    summary: str
    url: str
    published_at: datetime
    image_url: str | None = None

    def to_model(self) -> NewsArticle:
        return NewsArticle(
            id=self.id,
            source=self.source,
            title=self.title,
            summary=self.summary,
            url=self.url,
            published_at=self.published_at,
            image_url=self.image_url,
        )


class NewsService:
    """Coordinator that fetches and caches league news from multiple outlets."""

    # Public RSS feeds only: ESPN's undocumented JSON API refuses non-browser clients.
    FEEDS = {
        "ESPN": "https://www.espn.com/espn/rss/nba/news",
        "CBS Sports": "https://www.cbssports.com/rss/headlines/nba/",
    }

    def __init__(
        self,
        settings: Settings,
        cache: CacheBackend,
        supabase: DatabaseClient | None = None,
    ):
        self.settings = settings
        self.cache = cache
        self.supabase = supabase
        self._cache_key = "news:latest"
        self._refresh_lock = asyncio.Lock()
        self._retry_at = 0.0
        self._client = httpx.AsyncClient(
            timeout=self.settings.news_http_timeout_seconds,
            headers={"user-agent": "nba-data-api-news-scraper/1.0"},
        )

    async def close(self) -> None:
        await self._client.aclose()

    async def get_latest(self) -> tuple[list[NewsArticle], CacheMeta]:
        """Cache, recent stored articles, publisher feeds, then any older copy.

        The feeds are public and unrelated to NBA Stats access, so they are read in every
        environment. Concurrent requests share one read, and a failure is not repeated
        for a minute.
        """
        cached = await self._read_cached()
        if cached:
            return cached
        async with self._refresh_lock:
            return await self._read_cached() or await self._refresh()

    async def _read_cached(self) -> tuple[list[NewsArticle], CacheMeta] | None:
        try:
            cached = await self.cache.get(self._cache_key)
            if cached is None:
                return None
            as_of = await read_cache_as_of(self.cache, self._cache_key)
            return [NewsArticle(**item) for item in cached], CacheMeta(hit=True, as_of=as_of)
        except Exception:
            logger.warning("news cache unavailable or invalid; refetching.")
            return None

    async def _refresh(self) -> tuple[list[NewsArticle], CacheMeta]:
        stored = await self._read_db_articles()
        if stored and datetime.now(UTC) - stored[0].published_at < STORED_NEWS_MAX_AGE:
            await self._write_cache(stored, None)
            return stored, CacheMeta()

        if self.settings.news_fetch_enabled and time.monotonic() >= self._retry_at:
            try:
                articles = await self._scrape_sources()
                observed_at = datetime.now(UTC)
                await self._write_cache(articles, observed_at)
                return articles, CacheMeta(as_of=observed_at)
            except Exception as exc:
                self._retry_at = time.monotonic() + RETRY_AFTER_FAILURE_SECONDS
                logger.warning("news feeds unavailable", extra={"error": str(exc)})

        try:
            stale = await self.cache.get_stale(self._cache_key)
            if stale:
                as_of = await read_cache_as_of(self.cache, self._cache_key, stale=True)
                meta = CacheMeta(hit=True, stale=True, as_of=as_of)
                return [NewsArticle(**item) for item in stale], meta
        except Exception:
            logger.warning("stale news copy unavailable")
        if stored:
            return stored, CacheMeta(stale=True)
        raise NewsUpstreamError("News is unavailable right now.")

    async def _write_cache(self, articles: list[NewsArticle], as_of: datetime | None) -> None:
        ttl = self.settings.news_cache_ttl_seconds
        try:
            payload = [article.model_dump(mode="json") for article in articles]
            await self.cache.set(self._cache_key, payload, ttl)
            await write_cache_as_of(self.cache, self._cache_key, as_of=as_of, ttl=ttl)
        except Exception:
            logger.warning("news cache fill unavailable")

    async def _read_db_articles(self) -> list[NewsArticle]:
        if not self.supabase:
            return []
        try:
            rows = await fetch_news_articles(self.supabase, limit=self.settings.news_max_articles)
        except Exception:
            logger.exception("news db fetch failed; falling back to upstream")
            return []
        articles: list[NewsArticle] = []
        for row in rows:
            try:
                article = NewsArticle(**row)
            except ValueError:
                continue
            if article.published_at.tzinfo is None:
                article.published_at = article.published_at.replace(tzinfo=UTC)
            articles.append(article)
        return sorted(articles, key=lambda article: article.published_at, reverse=True)

    async def _scrape_sources(self) -> list[NewsArticle]:
        results = await asyncio.gather(
            *(self._fetch_feed(source, url) for source, url in self.FEEDS.items()),
            return_exceptions=True,
        )

        aggregated: list[ScrapedArticle] = []
        for source_name, result in zip(self.FEEDS, results, strict=True):
            if isinstance(result, BaseException):
                logger.warning(
                    "news source failed",
                    extra={"source": source_name, "error": repr(result)},
                )
                continue
            aggregated.extend(result)

        if not aggregated:
            raise RuntimeError("All news sources failed.")

        deduped = self._dedupe_articles(aggregated)
        deduped.sort(key=lambda art: art.published_at, reverse=True)
        trimmed = deduped[: self.settings.news_max_articles]
        return [article.to_model() for article in trimmed]

    async def _fetch_feed(self, source: str, url: str) -> list[ScrapedArticle]:
        # The client timeout covers each network step; this covers the whole read.
        async with asyncio.timeout(self.settings.news_http_timeout_seconds):
            response = await self._client.get(url)
        response.raise_for_status()
        return self._parse_rss_feed(response.text, source=source)

    def _parse_rss_feed(
        self,
        xml_data: str,
        *,
        source: str,
    ) -> list[ScrapedArticle]:
        articles: list[ScrapedArticle] = []
        root = ElementTree.fromstring(xml_data)
        for item in root.findall("./channel/item"):
            title = (item.findtext("title") or "").strip()
            link = (item.findtext("link") or "").strip()
            description = self._clean_html(item.findtext("description") or "")
            publication = item.findtext("pubDate")
            if not title or not link:
                continue
            # Publishers mix sportsbook promotions and other sports into their NBA feeds.
            if "/nba/" not in link:
                continue
            published_at = self._parse_datetime(publication)
            if published_at is None or not self._is_web_url(link):
                continue
            enclosure = item.find("enclosure")
            image_url = enclosure.attrib.get("url") if enclosure is not None else None
            articles.append(
                ScrapedArticle(
                    id=f"{source.lower().replace(' ', '-')}-{self._url_digest(link)}",
                    source=source,
                    title=title,
                    summary=description,
                    url=link,
                    published_at=published_at,
                    image_url=image_url if self._is_web_url(image_url) else None,
                )
            )
        return articles

    @staticmethod
    def _url_digest(url: str) -> str:
        """An article ID that stays the same across processes, unlike hash()."""
        return hashlib.sha256(url.encode()).hexdigest()[:16]

    @staticmethod
    def _is_web_url(url: str | None) -> bool:
        return bool(url) and str(url).startswith(("https://", "http://"))

    def _clean_html(self, html: str) -> str:
        soup = BeautifulSoup(html, "html.parser")
        return textwrap.shorten(soup.get_text(" "), SUMMARY_CHARACTERS, placeholder="…")

    def _parse_datetime(self, value: str | None) -> datetime | None:
        if not value:
            return None
        try:
            parsed = parsedate_to_datetime(value)
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=UTC)
            return parsed.astimezone(UTC)
        except Exception:
            try:
                return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(UTC)
            except ValueError:
                return None

    def _dedupe_articles(self, articles: Iterable[ScrapedArticle]) -> list[ScrapedArticle]:
        deduped: dict[str, ScrapedArticle] = {}
        for article in articles:
            key = article.url.lower()
            existing = deduped.get(key)
            if existing is None or article.published_at > existing.published_at:
                deduped[key] = article
        return list(deduped.values())
