import asyncio
import logging

import httpx
import pytest

from app.cache import InMemoryCacheBackend
from app.config import Settings
from app.services import videos
from app.services.videos import VideoService, VideosUpstreamError

NBA, NBA_TV, ESPN, NBC = VideoService.CHANNELS
KEY = "secret-youtube-key"


def _entry(video_id, title, published, path="watch?v="):
    # The shape of a real feed entry, without the parts nothing reads.
    return f"""
      <entry>
        <id>yt:video:{video_id}</id><yt:videoId>{video_id}</yt:videoId><title>{title}</title>
        <link rel="alternate" href="https://www.youtube.com/{path}{video_id}"/>
        <published>{published}</published>
      </entry>"""


def _feed(*entries):
    return f"""<?xml version="1.0" encoding="UTF-8"?>
      <feed xmlns:yt="http://www.youtube.com/xml/schemas/2015"
        xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
        <title>A channel</title>{"".join(entries)}</feed>"""


class YouTube:
    """Answers per channel: text is a feed, a dict is JSON, and a number is an error status."""

    def __init__(self, answers=None, default=503):
        self.answers, self.default = answers or {}, default
        self.requests = []

    async def __call__(self, request):
        self.requests.append(request)
        await asyncio.sleep(0)
        params = request.url.params
        channel = params.get("channel_id") or params["playlistId"].replace("UU", "UC", 1)
        answer = self.answers.get(channel, self.default)
        if isinstance(answer, int):
            return httpx.Response(answer, text="Error 503")
        if isinstance(answer, dict):
            return httpx.Response(200, json=answer)
        return httpx.Response(200, text=answer)


def _service(youtube, cache=None, **options):
    settings = Settings(_env_file=None, youtube_api_key=options.pop("key", None))
    service = VideoService(settings, cache or InMemoryCacheBackend(settings))
    service._client = httpx.AsyncClient(transport=httpx.MockTransport(youtube))
    return service


@pytest.fixture
def clock(monkeypatch):
    """Time that only moves when a test says so, for the cache and the retry pause alike."""
    now = [1_000_000.0]
    monkeypatch.setattr("app.cache.time.time", lambda: now[0])
    monkeypatch.setattr("app.services.videos.time.monotonic", lambda: now[0])
    return now


@pytest.mark.asyncio
async def test_feeds_give_the_newest_videos_first_without_shorts():
    youtube = YouTube(
        {
            NBA: _feed(
                _entry("aaaaaaaaaaa", "Lakers &amp; Celtics", "2026-12-23T04:00:00+00:00"),
                _entry("bbbbbbbbbbb", "Quick dunk", "2026-12-23T09:00:00+00:00", "shorts/"),
                _entry("not an id", "Broken", "2026-12-23T09:00:00+00:00"),
                _entry("ccccccccccc", "No date", "soon"),
            ),
            NBC: _feed(_entry("ddddddddddd", "Coast 2 Coast", "2026-12-23T07:00:00+00:00")),
        },
        default=_feed(),
    )
    service = _service(youtube)
    found, meta = await service.get_latest()
    assert [(video.title, video.channel) for video in found] == [
        ("Coast 2 Coast", "NBA on NBC"),
        ("Lakers & Celtics", "NBA"),
    ]
    assert found[1].url == "https://www.youtube.com/watch?v=aaaaaaaaaaa"
    assert found[1].thumbnail_url == "https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg"
    assert (meta.hit, meta.stale) == (False, False)
    await service.close()


@pytest.mark.asyncio
async def test_the_api_is_used_with_a_key_that_never_reaches_a_url_or_a_log(caplog):
    def item(video_id, title, **details):
        # From the PlaylistItem reference: private and deleted videos have no videoPublishedAt.
        return {
            "kind": "youtube#playlistItem",
            "snippet": {"title": title, "publishedAt": "2020-01-01T00:00:00Z"},
            "contentDetails": {"videoId": video_id, **details},
        }

    playlist = {
        "kind": "youtube#playlistItemListResponse",
        "items": [
            item("aaaaaaaaaaa", "Full highlights", videoPublishedAt="2026-12-23T04:00:00Z"),
            item("bbbbbbbbbbb", "Wow #Shorts", videoPublishedAt="2026-12-23T05:00:00Z"),
            item("ccccccccccc", "Private video"),
        ],
    }
    youtube = YouTube({NBA: playlist}, default=403)
    service = _service(youtube, key=KEY)
    with caplog.at_level(logging.DEBUG):
        found, _ = await service.get_latest()
    assert [video.id for video in found] == ["aaaaaaaaaaa"]
    assert len(youtube.requests) == len(VideoService.CHANNELS)
    request = youtube.requests[0]
    assert request.url.path == "/youtube/v3/playlistItems"
    assert request.url.params["playlistId"] == f"UU{NBA[2:]}"
    assert request.headers["x-goog-api-key"] == KEY
    logged = "".join(str(vars(record)) for record in caplog.records)
    assert "video channel failed" in logged
    assert KEY not in logged + "".join(str(request.url) for request in youtube.requests)


@pytest.mark.asyncio
async def test_concurrent_requests_share_one_read():
    youtube = YouTube({NBA: _feed(_entry("aaaaaaaaaaa", "Game", "2026-12-23T04:00:00+00:00"))})
    service = _service(youtube)
    results = await asyncio.gather(*(service.get_latest() for _ in range(10)))
    assert len(youtube.requests) == len(VideoService.CHANNELS)
    assert {result[0][0].id for result in results} == {"aaaaaaaaaaa"}


@pytest.mark.asyncio
async def test_an_outage_serves_the_last_copy_and_is_not_repeated_right_away(clock):
    youtube = YouTube(default=_feed(_entry("aaaaaaaaaaa", "Game", "2026-12-23T04:00:00+00:00")))
    service = _service(youtube)
    await service.get_latest()
    per_read = len(VideoService.CHANNELS)

    clock[0] += service.settings.videos_cache_ttl_seconds - 1
    assert (await service.get_latest())[1].hit is True
    assert len(youtube.requests) == per_read

    youtube.default = 503
    clock[0] += 2
    for _ in range(3):
        found, meta = await service.get_latest()
        assert (found[0].id, meta.stale) == ("aaaaaaaaaaa", True)
        assert meta.as_of is not None
    assert len(youtube.requests) == 2 * per_read
    clock[0] += videos.RETRY_AFTER_FAILURE_SECONDS
    await service.get_latest()
    assert len(youtube.requests) == 3 * per_read


@pytest.mark.asyncio
async def test_one_failing_channel_keeps_its_earlier_videos(clock):
    old = _feed(_entry("aaaaaaaaaaa", "NBA game", "2026-12-23T04:00:00+00:00"))
    youtube = YouTube({NBA: old, NBC: _feed()}, default=_feed())
    service = _service(youtube)
    await service.get_latest()

    new = _feed(_entry("bbbbbbbbbbb", "NBC game", "2026-12-23T08:00:00+00:00"))
    youtube.answers = {NBA: 503, NBC: new}
    clock[0] += service.settings.videos_cache_ttl_seconds + 1
    found, meta = await service.get_latest()
    assert [video.title for video in found] == ["NBC game", "NBA game"]
    assert meta.stale is False
    # The missing channel is tried again sooner than a complete list would be.
    before = len(youtube.requests)
    clock[0] += videos.RETRY_AFTER_FAILURE_SECONDS + 1
    await service.get_latest()
    assert len(youtube.requests) > before


@pytest.mark.asyncio
async def test_without_any_copy_an_outage_is_an_error_a_caller_can_retry():
    service = _service(YouTube(default="<not xml"))
    with pytest.raises(VideosUpstreamError) as error:
        await service.get_latest()
    assert (error.value.status_code, error.value.detail["retryable"]) == (502, True)
