#!/usr/bin/env python3
"""Fill the ShAI database from the SportsDataverse archive of NBA data.

    python workers/import_archive.py daily
    python workers/import_archive.py backfill 1997 2027
    python workers/import_archive.py verify

`daily` refreshes the season being played. `backfill` imports past seasons, named by the
year they end in, and skips the ones already imported from the same files. Both use the
same mapping. `verify` only reads, and checks the stored history against known results.
DATABASE_URL names the target. The last line printed is a JSON receipt.
"""

import argparse
import json
import os
import sys
import tempfile
import time
import traceback
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import certifi  # noqa: E402
import psycopg  # noqa: E402
from psycopg.conninfo import conninfo_to_dict  # noqa: E402

from nba_archive import directory, mapping, publish, sources, verify  # noqa: E402

STALE_AFTER = timedelta(hours=36)
LOOKBACK_DAYS = 10


def say(message):
    print(message, file=sys.stderr, flush=True)


def connect():
    url = os.environ.get("DATABASE_URL")
    if not url:
        raise SystemExit("DATABASE_URL is required")
    try:
        host = conninfo_to_dict(url).get("host")
    except psycopg.ProgrammingError:
        # The original message quotes the part it cannot read, which can be the password.
        raise SystemExit("DATABASE_URL is not a valid connection string") from None
    options = {}
    if host not in ("localhost", "127.0.0.1", "::1"):
        options = {"sslmode": "verify-full", "sslrootcert": certifi.where()}
    # Neon's pooler can move a session between servers, so prepared statements are off.
    return psycopg.connect(url, autocommit=True, connect_timeout=15, prepare_threshold=None,
                           **options)


def overdue_games(pending, now):
    """Games that ended more than 36 hours ago and still have no stored box score."""
    overdue = []
    for game_id, day in pending:
        ended = datetime(day.year, day.month, day.day, tzinfo=sources.EASTERN) + timedelta(days=1)
        if STALE_AFTER < now - ended < timedelta(days=LOOKBACK_DAYS):
            overdue.append(game_id)
    return overdue


def import_season(connection, year, files, starts, live=(), now=None):
    season = mapping.map_season(year, files, live=live, now=now,
                                starts=starts.get(sources.season_label(year)))
    changed = publish.publish_season(connection, season, files)
    for warning in season.warnings:
        say(f"warning: {warning}")
    return season, changed


def import_directory(connection, files_by_year, now, errors):
    tables, rostered, label = directory.map_directory(files_by_year, now.isoformat(), errors)
    if not rostered:
        say("warning: current rosters are incomplete, so player teams were not refreshed")
    return publish.publish_directory(connection, tables, rostered, label)


def scoreboard(today, problems):
    try:
        return sources.live_scoreboard(today)
    except Exception as error:  # ESPN can change its format without notice.
        problems.append(f"ESPN scoreboard unavailable: {type(error).__name__}: {error}")
        return []


def daily(cache, now, changed):
    """Refresh the current season. `changed` counts rows as each step is saved."""
    today = sources.eastern_today(now)
    year = sources.season_end_year(today)
    problems = []
    files = sources.load_season(year, cache, problems)
    with connect() as connection:
        if "schedule" not in files and not publish.has_games(connection, year):
            year -= 1  # The new season's schedule is not out yet.
            problems = []
            files = sources.load_season(year, cache, problems)
        receipt = {"event": "archive_import", "mode": "daily", "ok": False,
                   "season": sources.season_label(year)}
        if "schedule" not in files and publish.has_games(connection, year):
            # Everything hangs on the schedule. A later run today gets another chance.
            season = mapping.Season(year, pending=publish.past_games(connection, year, today))
            season.warnings.append("Nothing was imported, because there is no schedule file")
        else:
            season, imported = import_season(connection, year, files,
                                             directory.starts_by_season(),
                                             scoreboard(today, problems), now)
            changed.update(imported)
            changed.update(import_directory(connection, {year: files}, now, season.errors))
            finals = [row["date"] for row in season.tables["games"].dicts()
                      if row["home_team_score"] is not None]
            boxed = [row["game_date"]
                     for row in season.tables.get("boxscores", mapping.Rows([], [])).dicts()]
            receipt |= {"latest_result": max(finals, default=None),
                        "latest_box_score": max(boxed, default=None),
                        "archive_published": files["schedule"].observed_at.isoformat()}
        waiting = publish.without_box(connection, season.pending)
    overdue = overdue_games(waiting, now)
    return receipt | {
        "ok": not overdue and not season.errors,
        "waiting_for_box_scores": [game_id for game_id, day in waiting
                                   if (today - day).days <= LOOKBACK_DAYS],
        "overdue": overdue, "errors": season.errors, "warnings": problems + season.warnings,
        "changed": dict(changed),
    }


def backfill(cache, first, last, force, now, changed):
    """Import a range of seasons. `changed` counts rows as each season is saved."""
    if not sources.FIRST_SEASON <= first <= last:
        raise SystemExit(f"Seasons run from {sources.FIRST_SEASON} upward, first to last")
    starts = directory.starts_by_season()
    files_by_year, warnings, errors = {}, [], []
    for year in range(first, last + 1):
        started = time.monotonic()
        files = files_by_year[year] = sources.load_season(year, cache)
        with connect() as connection:
            if not force and publish.is_imported(connection, year, files):
                say(f"{sources.season_label(year)}: already imported")
                continue
            season, imported = import_season(connection, year, files, starts, now=now)
        changed.update(imported)
        if season.errors:
            raise mapping.ArchiveError(
                f"{sources.season_label(year)}: {'; '.join(season.errors)}")
        warnings.extend(season.warnings)
        say(f"{sources.season_label(year)}: {len(season.tables['games'])} games, "
            f"{len(season.tables.get('boxscores', ()))} box scores "
            f"in {time.monotonic() - started:.1f}s")
    if last >= sources.season_end_year(sources.eastern_today(now)):
        # Bios describe players as they are now, so they need the current season's files.
        with connect() as connection:
            changed.update(import_directory(connection, files_by_year, now, errors))
    return {"event": "archive_import", "mode": "backfill", "ok": not errors,
            "seasons": [sources.season_label(first), sources.season_label(last)],
            "errors": errors, "warnings": warnings, "changed": dict(changed)}


def main():
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    downloads = argparse.ArgumentParser(add_help=False)
    downloads.add_argument("--cache", type=Path, help="Keep downloads here so reruns reuse them")
    modes = parser.add_subparsers(dest="mode", required=True)
    modes.add_parser("daily", parents=[downloads], help="Refresh the season being played")
    past = modes.add_parser("backfill", parents=[downloads], help="Import a range of seasons")
    past.add_argument("first", type=int, help="First season, by the year it ends in")
    past.add_argument("last", type=int, help="Last season, by the year it ends in")
    past.add_argument("--force", action="store_true", help="Import again even if up to date")
    modes.add_parser("verify", help="Check stored history without changing it")
    args = parser.parse_args()
    if args.mode == "verify":
        with connect() as connection:
            connection.read_only = True
            receipt = verify.verify(connection)
        print(json.dumps(receipt, indent=2))
        return 0 if receipt["ok"] else 1
    now = datetime.now(timezone.utc)
    with tempfile.TemporaryDirectory(prefix="nba-archive-") as temporary:
        cache = args.cache or Path(temporary)
        changed = Counter()
        try:
            if args.mode == "daily":
                receipt = daily(cache, now, changed)
            else:
                receipt = backfill(cache, args.first, args.last, args.force, now, changed)
        except Exception as error:
            # Steps before this one are saved, and the caller has to clear what is cached of them.
            traceback.print_exc()
            receipt = {"event": "archive_import", "mode": args.mode, "ok": False,
                       "errors": [f"{type(error).__name__}: {error}"], "changed": dict(changed)}
    print(json.dumps(receipt))
    if not receipt["ok"]:
        if receipt.get("overdue"):
            say(f"No verified box score after 36 hours: {', '.join(receipt['overdue'])}")
        for error in receipt["errors"]:
            say(f"Held back: {error}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
