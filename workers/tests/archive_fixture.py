"""A tiny season in the archive's own file format, for the importer tests."""

import sys
from datetime import datetime, timezone
from pathlib import Path

import duckdb

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nba_archive.sources import FILES, SourceFile  # noqa: E402

OBSERVED = datetime(2026, 12, 24, 15, tzinfo=timezone.utc)
KINDS = {bool: "BOOLEAN", int: "BIGINT", float: "DOUBLE", str: "VARCHAR"}
LAKERS, WARRIORS, CELTICS, SPURS = 1610612747, 1610612744, 1610612738, 1610612759
NAMES = {LAKERS: ("Los Angeles", "Lakers", "LAL", "West"),
         WARRIORS: ("Golden State", "Warriors", "GSW", "West"),
         CELTICS: ("Boston", "Celtics", "BOS", "East"),
         SPURS: ("San Antonio", "Spurs", "SAS", "West")}
ESPN_IDS = {LAKERS: 13, WARRIORS: 9, CELTICS: 2, SPURS: 24}


def write_parquet(path, rows):
    columns = {key: KINDS[next((type(row[key]) for row in rows if row[key] is not None), str)]
               for key in rows[0]}
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = duckdb.connect()
    connection.execute("CREATE TABLE t (" + ", ".join(
        f'"{key}" {kind}' for key, kind in columns.items()) + ")")
    connection.executemany(f"INSERT INTO t VALUES ({', '.join('?' * len(columns))})",
                           [list(row.values()) for row in rows])
    connection.execute("COPY t TO '" + str(path).replace("'", "''") + "' (FORMAT parquet)")
    connection.close()


class SeasonFiles:
    """Collects rows, then writes them where the importer looks for them."""

    def __init__(self, directory, year=2027):
        self.directory, self.year = Path(directory), year
        self.rows = {name: [] for name in ("schedule", "team_boxes", "player_boxes", "standings",
                                           "player_stats", "team_stats", "rosters", "coaches",
                                           "espn_schedule", "espn_team_boxes")}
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

    def write(self):
        files = {}
        for name, rows in self.rows.items():
            if rows:
                path = self.directory / f"{FILES[name]}_{self.year}.parquet"
                write_parquet(path, rows)
                files[name] = SourceFile(path, OBSERVED)
        return files
