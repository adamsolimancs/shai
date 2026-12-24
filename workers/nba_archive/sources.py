"""Bounded downloads from the archive and ESPN's public scoreboard."""

import json
import os
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from email.utils import format_datetime, parsedate_to_datetime
from http.client import HTTPException
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

EASTERN = ZoneInfo("America/New_York")
FIRST_SEASON = 1997
RELEASES = "https://github.com/sportsdataverse/sportsdataverse-data/releases/download"
ESPN_SCOREBOARD = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard"
FILES = {
    "schedule": "nba_stats_schedules/nba_schedule",
    "team_boxes": "nba_stats_team_boxscores/team_boxscores",
    "player_boxes": "nba_stats_player_boxscores/player_boxscores",
    "player_stats": "nba_stats_player_season_stats/player_season_stats",
    "team_stats": "nba_stats_team_season_stats/team_season_stats",
    "standings": "nba_stats_standings/standings",
    "rosters": "nba_stats_rosters/rosters",
    "coaches": "nba_stats_coaches/coaches",
    "draft": "nba_stats_draft/draft",
    "espn_schedule": "espn_nba_schedules/nba_schedule",
    "espn_team_boxes": "espn_nba_team_boxscores/team_box",
}
MAX_BYTES = 64 * 1024 * 1024
ATTEMPTS = 4
USER_AGENT = {"User-Agent": "nba-archive-import"}


@dataclass(frozen=True)
class SourceFile:
    path: Path
    observed_at: datetime


def season_label(end_year):
    return f"{end_year - 1}-{end_year % 100:02d}"


def season_end_year(today):
    """The season being played, or next season once its schedule is due."""
    return today.year + (today.month >= 9)


def request(url, headers=None, timeout=30):
    """Return (body, headers), or (None, headers) for 304. Missing files raise."""
    for attempt in range(1, ATTEMPTS + 1):
        try:
            with urlopen(Request(url, headers={**USER_AGENT, **(headers or {})}),
                         timeout=timeout) as response:
                body = response.read(MAX_BYTES + 1)
                if len(body) > MAX_BYTES:
                    raise ValueError(f"{url} is larger than {MAX_BYTES} bytes")
                # Python returns a cut-off body as if it were complete.
                length = response.headers["Content-Length"]
                if length and len(body) != int(length):
                    raise ConnectionError(f"{url} ended after {len(body)} of {length} bytes")
                return body, response.headers
        except HTTPError as error:
            error.close()
            if error.code == 304:
                return None, error.headers
            if error.code == 404:
                raise FileNotFoundError(url) from None
            if error.code < 500 and error.code not in (408, 429):
                raise
            failure = error
        except (URLError, TimeoutError, ConnectionError, HTTPException) as error:
            failure = error
        if attempt == ATTEMPTS:
            raise ConnectionError(f"{url} failed after {ATTEMPTS} attempts") from failure
        time.sleep(2**attempt)


def download(name, year, directory):
    """Fetch one season file. Its modified time is the archive's publish time."""
    path = directory / f"{FILES[name]}_{year}.parquet"
    headers = {}
    if path.is_file():
        stored = datetime.fromtimestamp(path.stat().st_mtime, timezone.utc)
        headers["If-Modified-Since"] = format_datetime(stored, usegmt=True)
    try:
        body, response = request(f"{RELEASES}/{FILES[name]}_{year}.parquet", headers)
    except FileNotFoundError:
        return None
    if body is not None:
        observed = parsedate_to_datetime(response["Last-Modified"] or "")
        path.parent.mkdir(parents=True, exist_ok=True)
        partial = path.with_suffix(".partial")
        partial.write_bytes(body)
        os.utime(partial, (observed.timestamp(), observed.timestamp()))
        partial.rename(path)
    return SourceFile(path, datetime.fromtimestamp(path.stat().st_mtime, timezone.utc))


def load_season(year, directory, problems=None):
    """Every available file for a season, keyed by source name.

    With a list for `problems`, a file that cannot be downloaded right now is reported there
    and left out. Otherwise it raises.
    """

    def fetch(name):
        try:
            file = download(name, year, directory)
        except (OSError, ValueError) as error:
            if problems is None:
                raise
            problems.append(f"{name} was not downloaded: {error}")
            return None
        if file is None and problems is not None:
            problems.append(f"{name} is not in the archive")
        return file

    with ThreadPoolExecutor(max_workers=4) as pool:
        found = dict(zip(FILES, pool.map(fetch, FILES), strict=True))
    if problems:
        problems.sort()
    return {name: file for name, file in found.items() if file}


def parse_scoreboard(payload):
    games = []
    for event in payload["events"]:
        competition = event["competitions"][0]
        teams = {team["homeAway"]: team for team in competition["competitors"]}
        start = datetime.fromisoformat(event["date"].replace("Z", "+00:00"))
        final = event["status"]["type"]["name"] == "STATUS_FINAL"
        game = {
            "game_date": start.astimezone(EASTERN).date(),
            "status": event["status"]["type"]["name"],
            "start_time": start if competition.get("timeValid", True) else None,
            "arena": (competition.get("venue") or {}).get("fullName"),
            "attendance": competition.get("attendance") or None,
        }
        for side in ("home", "away"):
            team = teams[side]
            game[f"{side}_espn_id"] = int(team["team"]["id"])
            game[f"{side}_score"] = int(team["score"]) if final else None
            game[f"{side}_periods"] = [
                int(period["value"]) for period in team.get("linescores") or []
            ] if final else []
        games.append(game)
    return games


def live_scoreboard(today, days_back=3, days_ahead=1):
    """Recent results straight from ESPN, which posts them hours before the archive."""
    games = []
    for offset in range(-days_back, days_ahead + 1):
        day = today + timedelta(days=offset)
        body, _ = request(f"{ESPN_SCOREBOARD}?dates={day:%Y%m%d}", timeout=15)
        games.extend(parse_scoreboard(json.loads(body)))
    return games


def eastern_today(now=None) -> date:
    return (now or datetime.now(timezone.utc)).astimezone(EASTERN).date()
