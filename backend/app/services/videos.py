"""Collect recent NBA videos from official YouTube channels: title, link, and thumbnail."""

from __future__ import annotations

import asyncio
import logging
import re
import time
from datetime import UTC, datetime
from typing import Any
from xml.etree import ElementTree

import httpx
from fastapi import HTTPException, status

from ..cache import CacheBackend
from ..cache_helpers import read_cache_as_of, write_cache_as_of
from ..config import Settings
from ..schemas import CacheMeta, Video
from ..serving_cache import cache_key

logger = logging.getLogger(__name__)

MAX_VIDEOS = 50
HTTP_TIMEOUT_SECONDS = 4.0
# YouTube's feeds fail for hours at a time, so a failed read is not repeated right away.
RETRY_AFTER_FAILURE_SECONDS = 5 * 60
VIDEO_ID = re.compile(r"[\w-]{11}", re.ASCII)
_ATOM = {
    "atom": "http://www.w3.org/2005/Atom",
    "yt": "http://www.youtube.com/xml/schemas/2015",
}


class VideosUpstreamError(HTTPException):
    """Raised when YouTube cannot be read and there is no earlier copy."""

    def __init__(self) -> None:
        super().__init__(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail={
                "code": "VIDEOS_UPSTREAM_ERROR",
                "message": "Videos are unavailable right now.",
                "retryable": True,
            },
        )


class VideoService:
    """Reads and caches the channels' latest uploads, newest first."""

    # Channels about the NBA only, so nothing has to guess which videos are basketball.
    CHANNELS = {
        "UCWJ2lWNubArHWmf3FIHbfcQ": "NBA",
        "UCgZgm6v8ENPzFTgzLjgipRQ": "NBA TV",
        "UCVSSpcmZD2PwPBqb8yKQKBA": "NBA on ESPN",
        "UCFw3-5NBx1XJTaF0TPcK8iQ": "NBA on NBC",
    }
    FEED_URL = "https://www.youtube.com/feeds/videos.xml"
    API_URL = "https://youtube.googleapis.com/youtube/v3/playlistItems"

    def __init__(self, settings: Settings, cache: CacheBackend):
        self.settings = settings
        self.cache = cache
        self._cache_key = cache_key(settings, "videos")
        self._refresh_lock = asyncio.Lock()
        self._retry_at = 0.0
        self._client = httpx.AsyncClient(
            timeout=HTTP_TIMEOUT_SECONDS, headers={"user-agent": "nba-data-api-videos/1.0"}
        )

    async def close(self) -> None:
        await self._client.aclose()

    async def get_latest(self) -> tuple[list[Video], CacheMeta]:
        """Cache, then YouTube, then the last good copy. Concurrent requests share one read."""
        cached = await self._read_copy()
        if cached:
            return cached
        async with self._refresh_lock:
            return await self._read_copy() or await self._refresh()

    async def _read_copy(self, *, stale: bool = False) -> tuple[list[Video], CacheMeta] | None:
        try:
            read = self.cache.get_stale if stale else self.cache.get
            copy = await read(self._cache_key)
            if not copy:
                return None
            as_of = await read_cache_as_of(self.cache, self._cache_key, stale=stale)
            return [Video(**item) for item in copy], CacheMeta(hit=True, stale=stale, as_of=as_of)
        except Exception:
            logger.warning("video cache unavailable or invalid")
            return None

    async def _refresh(self) -> tuple[list[Video], CacheMeta]:
        last = await self._read_copy(stale=True)
        if time.monotonic() >= self._retry_at:
            results = await asyncio.gather(
                *(self._read_channel(channel_id) for channel_id in self.CHANNELS),
                return_exceptions=True,
            )
            videos: list[Video] = []
            failed = set()
            for name, result in zip(self.CHANNELS.values(), results, strict=True):
                if isinstance(result, BaseException):
                    failed.add(name)
                    # The API key travels in a header, so no error text can contain it.
                    logger.warning(
                        "video channel failed", extra={"source": name, "error": repr(result)}
                    )
                else:
                    videos.extend(result)
            if videos:
                # One channel's outage should not make its videos disappear.
                videos.extend(
                    video for video in (last[0] if last else []) if video.channel in failed
                )
                newest = sorted(videos, key=lambda video: video.published_at, reverse=True)
                newest = newest[:MAX_VIDEOS]
                observed_at = datetime.now(UTC)
                await self._write_copy(
                    newest,
                    observed_at,
                    (
                        RETRY_AFTER_FAILURE_SECONDS
                        if failed
                        else self.settings.videos_cache_ttl_seconds
                    ),
                )
                return newest, CacheMeta(as_of=observed_at)
            self._retry_at = time.monotonic() + RETRY_AFTER_FAILURE_SECONDS
        if last:
            return last
        raise VideosUpstreamError()

    async def _write_copy(self, videos: list[Video], as_of: datetime, ttl: int) -> None:
        try:
            payload = [video.model_dump(mode="json") for video in videos]
            await self.cache.set(self._cache_key, payload, ttl)
            await write_cache_as_of(self.cache, self._cache_key, as_of=as_of, ttl=ttl)
        except Exception:
            logger.warning("video cache fill unavailable")

    async def _read_channel(self, channel_id: str) -> list[Video]:
        # The client timeout covers each network step; this covers the whole read.
        async with asyncio.timeout(HTTP_TIMEOUT_SECONDS):
            if self.settings.youtube_api_key:
                response = await self._client.get(
                    self.API_URL,
                    params={
                        "part": "snippet,contentDetails",
                        # A channel's uploads playlist has its ID with UU in place of UC.
                        "playlistId": f"UU{channel_id[2:]}",
                        "maxResults": MAX_VIDEOS,
                    },
                    headers={"x-goog-api-key": self.settings.youtube_api_key},
                )
            else:
                response = await self._client.get(self.FEED_URL, params={"channel_id": channel_id})
        response.raise_for_status()
        channel = self.CHANNELS[channel_id]
        if self.settings.youtube_api_key:
            return self._parse_playlist(response.json(), channel)
        return self._parse_feed(response.text, channel)

    def _parse_playlist(self, payload: dict[str, Any], channel: str) -> list[Video]:
        videos = []
        for item in payload.get("items", []):
            details = item.get("contentDetails", {})
            title = item.get("snippet", {}).get("title") or ""
            # Private and deleted videos have no publication time. The API does not say which
            # videos are Shorts, but most say so in their title.
            if "#shorts" not in title.lower():
                videos.append(
                    _video(details.get("videoId"), title, channel, details.get("videoPublishedAt"))
                )
        return [video for video in videos if video]

    def _parse_feed(self, xml_data: str, channel: str) -> list[Video]:
        videos = []
        for entry in ElementTree.fromstring(xml_data).findall("atom:entry", _ATOM):
            link = entry.find("atom:link[@rel='alternate']", _ATOM)
            if link is not None and "/shorts/" in link.attrib.get("href", ""):
                continue
            videos.append(
                _video(
                    entry.findtext("yt:videoId", None, _ATOM),
                    entry.findtext("atom:title", "", _ATOM),
                    channel,
                    entry.findtext("atom:published", None, _ATOM),
                )
            )
        return [video for video in videos if video]


def _video(
    video_id: str | None, title: str, channel: str, published_at: str | None
) -> Video | None:
    if not (video_id and VIDEO_ID.fullmatch(video_id) and title.strip() and published_at):
        return None
    try:
        published = datetime.fromisoformat(published_at)
    except ValueError:
        return None
    return Video(
        id=video_id,
        title=title.strip(),
        channel=channel,
        url=f"https://www.youtube.com/watch?v={video_id}",
        # Every video has this size, and the feed's own links use several host names.
        thumbnail_url=f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg",
        published_at=published if published.tzinfo else published.replace(tzinfo=UTC),
    )
