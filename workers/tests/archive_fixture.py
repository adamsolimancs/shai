"""A tiny season in the archive's own file format, and a local server that hands it out."""

import csv
import json
import os
import sys
import threading
from datetime import datetime, timezone
from email.utils import format_datetime, parsedate_to_datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock
from urllib.parse import parse_qs, urlsplit

import duckdb

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nba_archive import directory, sources  # noqa: E402
from nba_archive.sources import FILES, SourceFile  # noqa: E402

OBSERVED = datetime(2026, 12, 24, 15, tzinfo=timezone.utc)
KINDS = {bool: "BOOLEAN", int: "BIGINT", float: "DOUBLE", str: "VARCHAR"}
LAKERS, WARRIORS, CELTICS, SPURS = 1610612747, 1610612744, 1610612738, 1610612759
NAMES = {LAKERS: ("Los Angeles", "Lakers", "LAL", "West"),
         WARRIORS: ("Golden State", "Warriors", "GSW", "West"),
         CELTICS: ("Boston", "Celtics", "BOS", "East"),
         SPURS: ("San Antonio", "Spurs", "SAS", "West")}
WRITER = duckdb.connect()  # Opening one for each file would take most of a test's time.
ESPN_IDS = {LAKERS: 13, WARRIORS: 9, CELTICS: 2, SPURS: 24}


def write_parquet(path, rows):
    columns = {key: KINDS[next((type(row[key]) for row in rows if row[key] is not None), str)]
               for key in rows[0]}
    path.parent.mkdir(parents=True, exist_ok=True)
    # Reading JSON is many times faster than inserting row by row.
    staged = path.with_suffix(".json")
    staged.write_text(json.dumps(rows))
    WRITER.read_json(str(staged), columns=columns).write_parquet(str(path))
    staged.unlink()


class SeasonFiles:
    """Collects rows, then writes them where the importer looks for them."""

    def __init__(self, directory, year=2027):
        self.directory, self.year = Path(directory), year
        self.rows = {name: [] for name in ("schedule", "team_boxes", "player_boxes", "standings",
                                           "player_stats", "team_stats", "rosters", "coaches",
                                           "draft", "espn_schedule", "espn_team_boxes")}
        for team_id in range(1610612737, 1610612767 if year > 2004 else 1610612766):
            city, name, _, conference = NAMES.get(
                team_id, (f"City {team_id % 100}", f"Team {team_id % 100}", "", "East"))
            self.rows["standings"].append({
                "team_id": team_id, "team_city": city, "team_name": name,
                "conference": conference, "playoff_rank": 1, "division": "Pacific",
                "division_rank": 1, "wins": 0, "losses": 0, "win_pct": 0.0,
                "conference_games_back": 0.0, "division_games_back": 0.0, "record": "0-0",
                "home": "0-0", "road": "0-0", "l10": "", "str_current_streak": ""})

    def game(self, game_id, day, home, away, score=None, *, box=True, counted=True):
        """`score` is (home, away). A regular season result also moves the standings."""
        home_points, away_points = score or (None, None)
        self.rows["schedule"].append({
            "game_id": game_id, "season": self.year, "game_date": day,
            "home_team_id": home, "home_team_abbreviation": NAMES[home][2],
            "home_team_name": " ".join(NAMES[home][:2]), "home_pts": home_points,
            "away_team_id": away, "away_team_abbreviation": NAMES[away][2],
            "away_team_name": " ".join(NAMES[away][:2]), "away_pts": away_points})
        if not score:
            return
        if counted and game_id.startswith("002"):
            for team_id, won in ((home, home_points > away_points),
                                 (away, away_points > home_points)):
                record = next(r for r in self.rows["standings"] if r["team_id"] == team_id)
                record["wins" if won else "losses"] += 1
        if box:
            for team_id, points in ((home, home_points), (away, away_points)):
                self.box(game_id, team_id, points)

    def box(self, game_id, team_id, points, minutes="240:00"):
        city, name, tricode, _ = NAMES[team_id]
        stats = {"field_goals_made": points // 2, "field_goals_attempted": points,
                 "field_goals_percentage": 0.4999, "three_pointers_made": 0,
                 "three_pointers_attempted": 0, "three_pointers_percentage": 0.0,
                 "free_throws_made": points % 2, "free_throws_attempted": points % 2,
                 "free_throws_percentage": 1.0, "rebounds_offensive": 1, "rebounds_defensive": 2,
                 "rebounds_total": 3, "assists": 4, "steals": 1, "blocks": 0, "turnovers": 2,
                 "fouls_personal": 2, "plus_minus_points": 0.0}
        team = {"game_id": game_id, "team_id": team_id, "team_city": city, "team_name": name,
                "team_tricode": tricode}
        self.rows["team_boxes"].append({**team, "minutes": minutes, "points": points, **stats})
        for number in range(5):
            self.rows["player_boxes"].append({
                **team, "person_id": team_id % 100 * 10 + number, "first_name": "Player",
                "family_name": f"{tricode} {number}", "position": "G", "comment": "",
                "minutes": "48:00", "points": points if number == 0 else 0, **stats})

    def espn(self, day, home, away, *, start, status="STATUS_FINAL", score=(None, None),
             periods=(None, None)):
        listed = [None if values is None else
                  "[" + "\n ".join(f"{{'value': {value}.0}}" for value in values) + "]"
                  for values in periods]
        self.rows["espn_schedule"].append({
            "date": start, "time_valid": True, "status_type_name": status,
            "venue_full_name": "Chase Center (San Francisco)", "attendance": 18064.0,
            "home_id": ESPN_IDS[home], "away_id": ESPN_IDS[away],
            "home_score": score[0], "away_score": score[1],
            "home_linescores": listed[0], "away_linescores": listed[1]})

    def espn_turnovers(self, day, team_id, players, total):
        self.rows["espn_team_boxes"].append({
            "game_date": day, "team_id": ESPN_IDS[team_id], "turnovers": str(players),
            "total_turnovers": str(total)})

    def player_season(self, player_id, name, team_id, games, points, **totals):
        base = {"player_id": player_id, "player_name": name, "team_id": team_id,
                "team_abbreviation": NAMES[team_id][2], "age": 25.0, "gp": games,
                "season_type": "regular-season", "per_mode": "totals"}
        numbers = {"min": 30.0 * games, "pts": float(points), "oreb": 0.0, "dreb": 0.0,
                   "reb": 0.0, "ast": 0.0, "stl": 0.0, "blk": 0.0, "tov": 0.0, "pf": 0.0,
                   "fgm": 0.0, "fga": 0.0, "fg_pct": 0.0, "fg3m": 0.0, "fg3a": 0.0,
                   "fg3_pct": 0.0, "ftm": 0.0, "fta": 0.0, "ft_pct": 0.0, **totals}
        self.rows["player_stats"] += [
            {**base, "measure_type": "base", **numbers, "ts_pct": None},
            {**base, "measure_type": "advanced", **numbers, "ts_pct": 0.6}]

    def team_seasons(self):
        for team_id in NAMES:
            for measure in ("base", "advanced", "opponent"):
                for mode, scale in (("totals", 82), ("pergame", 1)):
                    self.rows["team_stats"].append({
                        "team_id": team_id, "team_name": " ".join(NAMES[team_id][:2]),
                        "season_type": "regular-season", "measure_type": measure,
                        "per_mode": mode, "gp": 82, "w": 41, "l": 41, "w_pct": 0.5,
                        "pts": 110.0 * scale, "opp_pts": 108.0 * scale, "fg_pct": 0.47,
                        "fg3_pct": 0.36, "reb": 44.0, "ast": 25.0, "stl": 7.0, "blk": 5.0,
                        "tov": 13.0, "plus_minus": 2.0, "off_rating": 112.0,
                        "off_rating_rank": 3, "def_rating": 110.0, "def_rating_rank": 9,
                        "net_rating": 2.0})

    def roster(self, team_id, player_id, name, **details):
        self.rows["rosters"].append({
            "player_id": player_id, "player": name, "team_id": team_id, "num": "7",
            "position": "G-F", "height": "6-6", "weight": "210", "school": "Duke",
            "birth_date": "MAR 03, 1998", "exp": "4", "season": self.year, **details})

    def full_rosters(self):
        """Twelve players a team, the least that counts as a complete file."""
        for team_id in range(1610612737, 1610612767):
            for number in range(12):
                player_id = team_id % 100 * 100 + number
                self.roster(team_id, player_id, f"Player {player_id}")

    def coach(self, team_id, name, kind="Head Coach", order=1):
        self.rows["coaches"].append({"team_id": team_id, "coach_name": name, "coach_type": kind,
                                     "sort_sequence": order})

    def drafted(self, player_id, round_number, overall):
        self.rows["draft"].append({"person_id": player_id, "season": self.year,
                                   "round_number": round_number, "overall_pick": overall})

    def write(self):
        files = {}
        for name, rows in self.rows.items():
            if rows:
                path = self.directory / f"{FILES[name]}_{self.year}.parquet"
                write_parquet(path, rows)
                files[name] = SourceFile(path, OBSERVED)
        return files


def full_season(folder):
    """December 24, 2026: three results, one game to come, and every source present."""
    season = SeasonFiles(folder)
    season.game("0022600001", "2026-12-20", WARRIORS, LAKERS, (110, 104))
    season.game("0022600002", "2026-12-21", CELTICS, SPURS, (99, 120))
    season.game("0022600003", "2026-12-22", LAKERS, CELTICS, (101, 100))
    season.game("0022600004", "2026-12-25", LAKERS, WARRIORS)
    season.espn("2026-12-20", WARRIORS, LAKERS, start="2026-12-21T03:00Z", score=(110, 104),
                periods=([30, 30, 30, 20], [26, 26, 26, 26]))
    season.espn("2026-12-25", LAKERS, WARRIORS, start="2026-12-26T01:00Z",
                status="STATUS_SCHEDULED")
    season.espn_turnovers("2026-12-20", WARRIORS, 2, 5)  # The box score has 2 a team.
    season.player_season(471, "Player LAL 1", LAKERS, 2, 60, reb=11.0)
    season.player_season(381, "Player BOS 1", CELTICS, 2, 45)
    season.team_seasons()
    season.full_rosters()
    season.coach(LAKERS, "Lakers Coach")
    season.coach(WARRIORS, "Warriors Coach")
    season.drafted(4700, 1, 3)
    return season


def write_seeds(folder):
    """Small stand-ins for the committed seeds, which take seconds to load."""
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    index = dict.fromkeys(["player_id", "first_name", "last_name", "position", "jersey", "height",
                           "weight", "school", "country", "draft_year", "draft_round",
                           "draft_number", "from_year", "to_year"], "")
    line = {"season": "1961-62", "season_type": "Regular Season", "player_id": 76375,
            "team_id": WARRIORS, "age": 25, "gp": 80, "gs": "", "min": 3882, "pts": 4029,
            "oreb": "", "dreb": "", "reb": 2052, "ast": 192, "stl": "", "blk": "", "tov": "",
            "pf": 123, "fgm": 1597, "fga": 3159, "fg3m": "", "fg3a": "", "ftm": 835, "fta": 1363}
    for name, rows in {
        "players.csv": [
            {**index, "player_id": 76375, "first_name": "Wilt", "last_name": "Chamberlain",
             "position": "C", "weight": 275, "draft_year": 1959, "from_year": 1959,
             "to_year": 1972},
            {**index, "player_id": 893, "first_name": "Michael", "last_name": "Jordan"},
            {**index, "player_id": 4700, "first_name": "Player", "last_name": "4700",
             "country": "France"}],
        "awards.csv": [{"player_id": 76375, "season": "1961-62", "description": "All-NBA",
                        "subtype1": "Kia Motors", "team_number": 1}],
        "starts.csv": [{"season": "2003-04", "season_type": "Regular Season", "player_id": 471,
                        "games_started": 1}],
        "careers.csv": [line, {**line, "season_type": "Playoffs", "gp": 12, "pts": 420}, {
            **line, "season": "1995-96", "player_id": 893, "team_id": 1610612741, "age": 33,
            "gp": 82, "gs": 82, "min": 3090, "pts": 2491, "oreb": 148, "dreb": 395, "reb": 543,
            "ast": 352, "stl": 180, "blk": 42, "tov": 197, "pf": 195, "fgm": 916, "fga": 1850,
            "fg3m": 111, "fg3a": 260, "ftm": 548, "fta": 657}],
    }.items():
        with (folder / name).open("w", newline="", encoding="utf-8") as file:
            writer = csv.DictWriter(file, rows[0].keys())
            writer.writeheader()
            writer.writerows(rows)
    (folder / "teams.json").write_text(json.dumps([{
        "team_id": team_id, "year_founded": 1947, "arena": "Arena ", "owner": "Owner",
        "head_coach": "Seed Coach", "championships": [], "conference_titles": [],
        "division_titles": [], "hall_of_famers": [], "retired_numbers": [], "social_sites": {},
    } for team_id in (LAKERS, WARRIORS)]))
    return folder


def scoreboard_event(day, home, away, score, status="STATUS_FINAL"):
    def side(where, team_id, points):
        return {"homeAway": where, "team": {"id": str(ESPN_IDS[team_id])}, "score": str(points)}
    return {"date": f"{day}T23:00Z", "status": {"type": {"name": status}},
            "competitions": [{"timeValid": True, "competitors": [
                side("home", home, score[0]), side("away", away, score[1])]}]}


class ArchiveServer:
    """Serves a season the way GitHub and ESPN do, on this machine only.

    `faults` maps a source name, a (name, season) pair or "scoreboard" to an HTTP status, to
    bytes sent instead of the file, or to "cut" for a transfer that ends early. `events` maps a
    day such as "20261223" to ESPN's events. `sent` lists the files handed out in full.
    """

    def __init__(self, folder):
        self.folder, self.faults, self.events, self.sent = Path(folder), {}, {}, []

    def __enter__(self):
        archive = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                archive.answer(self)

            def log_message(self, *_):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, args=[0.01], daemon=True).start()
        base = f"http://127.0.0.1:{self.server.server_port}"
        real = sources.urlopen

        def urlopen(request, **options):
            if not request.full_url.startswith("http://127.0.0.1:"):
                raise AssertionError(f"A test tried to reach {request.full_url}")
            return real(request, **options)

        self.patches = [
            mock.patch.object(sources, "RELEASES", f"{base}/releases"),
            mock.patch.object(sources, "ESPN_SCOREBOARD", f"{base}/scoreboard"),
            mock.patch.object(sources, "urlopen", urlopen),
            mock.patch.object(sources.time, "sleep"),
            mock.patch.object(directory, "SEEDS", write_seeds(self.folder / "seeds")),
        ]
        for patch in self.patches:
            patch.start()
        return self

    def __exit__(self, *_):
        for patch in self.patches:
            patch.stop()
        self.server.shutdown()
        self.server.server_close()

    def publish(self, season, observed=OBSERVED):
        """Put a season's files up and return their bytes, by source name."""
        files = {name: file.path.read_bytes() for name, file in season.write().items()}
        self.replace(season.year, files, observed)
        return files

    def replace(self, year, files, observed):
        for name, body in files.items():
            path = self.folder / f"{FILES[name]}_{year}.parquet"
            path.write_bytes(body)
            os.utime(path, (observed.timestamp(), observed.timestamp()))

    def answer(self, handler):
        url = urlsplit(handler.path)
        if url.path == "/scoreboard":
            fault = self.faults.get("scoreboard")
            body = json.dumps({"events": self.events.get(parse_qs(url.query)["dates"][0], [])})
            body, stamp = body.encode(), OBSERVED
        else:
            stem, _, year = url.path.removeprefix("/releases/").rpartition("_")
            name = next(key for key, value in FILES.items() if value == stem)
            fault = self.faults.get(name) or self.faults.get((name, int(year[:4])))
            path = self.folder / url.path.removeprefix("/releases/")
            if not path.is_file():
                return handler.send_error(404)
            body = path.read_bytes()
            stamp = datetime.fromtimestamp(path.stat().st_mtime, timezone.utc)
        if isinstance(fault, int):
            return handler.send_error(fault)
        since = handler.headers["If-Modified-Since"]
        if since and stamp <= parsedate_to_datetime(since):
            handler.send_response(304)
            return handler.end_headers()
        if isinstance(fault, bytes):
            body = fault
        handler.send_response(200)
        handler.send_header("Last-Modified", format_datetime(stamp, usegmt=True))
        handler.send_header("Content-Length", str(len(body)))
        handler.end_headers()
        handler.wfile.write(body[:len(body) // 2] if fault == "cut" else body)
        self.sent.append(url.path)
