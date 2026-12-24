import json
import tempfile
import unittest
from datetime import date, datetime, timedelta, timezone
from email.message import Message
from pathlib import Path
from unittest import mock
from urllib.error import HTTPError, URLError

import duckdb
from archive_fixture import CELTICS, LAKERS, OBSERVED, SPURS, WARRIORS, SeasonFiles

import import_archive
from nba_archive import directory, sources
from nba_archive.mapping import ArchiveError, line_score, map_season, rounded

TODAY = date(2026, 12, 24)


class MappingTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.directory = temporary.name

    def map(self, season, **options):
        return map_season(season.year, season.write(), today=TODAY, now=OBSERVED, **options)

    def table(self, season, name, **options):
        return self.map(season, **options).tables[name].dicts()

    def test_games_keep_only_real_competition_and_label_it(self):
        season = SeasonFiles(self.directory)
        season.game("0012600001", "2026-10-05", LAKERS, WARRIORS, (100, 90))
        season.game("0022600001", "2026-12-20", LAKERS, WARRIORS, (110, 104))
        season.game("0032600001", "2027-02-14", LAKERS, CELTICS)
        season.game("0052600101", "2027-04-13", LAKERS, SPURS)
        season.game("0062600001", "2026-12-11", CELTICS, SPURS, (94, 84))
        games = {row["game_id"]: row for row in self.table(season, "games")}
        self.assertEqual({key: row["season_type"] for key, row in games.items()}, {
            "0022600001": "Regular Season", "0052600101": "Play-In", "0062600001": "NBA Cup"})
        played = games["0022600001"]
        self.assertEqual((played["season"], played["date"], played["home_team_name"],
                          played["home_team_score"], played["away_team_score"]),
                         (2026, "2026-12-20", "Lakers", 110, 104))

    def test_upcoming_game_has_a_tip_off_and_no_score(self):
        season = SeasonFiles(self.directory)
        season.game("0022600010", "2026-12-25", LAKERS, CELTICS)
        # Midnight UTC is still the evening before in New York.
        season.espn("2026-12-25", LAKERS, CELTICS, start="2026-12-26T01:00Z",
                    status="STATUS_SCHEDULED")
        [game] = self.table(season, "games")
        self.assertEqual(game["start_time"], "2026-12-26T01:00:00+00:00")
        self.assertIsNone(game["home_team_score"])

    def test_cancelled_game_is_not_an_upcoming_game(self):
        season = SeasonFiles(self.directory)
        season.game("0022600001", "2026-12-01", LAKERS, CELTICS)
        season.game("0022600002", "2026-12-26", LAKERS, CELTICS)
        self.assertEqual([row["game_id"] for row in self.table(season, "games")], ["0022600002"])

    def test_live_result_fills_a_score_the_archive_lacks(self):
        season = SeasonFiles(self.directory)
        season.game("0022600001", "2026-12-23", WARRIORS, LAKERS)
        live = [{"game_date": date(2026, 12, 23), "status": "STATUS_FINAL",
                 "start_time": datetime(2026, 12, 24, 3, tzinfo=timezone.utc),
                 "arena": "Chase Center", "attendance": None, "home_espn_id": 9,
                 "away_espn_id": 13, "home_score": 120, "away_score": 118,
                 "home_periods": [], "away_periods": []}]
        mapped = self.map(season, live=live)
        [game] = mapped.tables["games"].dicts()
        self.assertEqual((game["home_team_score"], game["away_team_score"]), (120, 118))
        self.assertEqual(mapped.pending, [("0022600001", date(2026, 12, 23))])

    def test_box_score_cleans_lines_and_adds_verified_quarters(self):
        season = SeasonFiles(self.directory)
        season.game("0022600001", "2026-12-20", WARRIORS, LAKERS, (110, 104), box=False)
        season.box("0022600001", WARRIORS, 110, minutes="265:00")
        season.box("0022600001", LAKERS, 104, minutes="265:00")
        lines = season.rows["player_boxes"]
        lines[0]["minutes"] = "38:60"
        lines.append({**lines[1], "person_id": 990, "minutes": "",
                      "comment": "DNP - Coach's Decision"})
        lines.append({**lines[1], "person_id": 991, "first_name": "", "family_name": ""})
        season.espn("2026-12-20", WARRIORS, LAKERS, start="2026-12-21T03:00Z", score=(110, 104),
                    periods=([25, 25, 25, 25, 10], [25, 25, 25, 25, 4]))
        mapped = self.map(season)
        [box] = mapped.tables["boxscores"].dicts()
        self.assertEqual((box["status"], box["arena"], box["attendance"]),
                         ("Final/OT", "Chase Center", "18064"))
        self.assertEqual(json.loads(box["line_score"])[-1], {"label": "OT", "home": 10, "away": 4})
        home = json.loads(box["home_team"])
        self.assertEqual((home["team_id"], home["team_name"], home["score"], home["is_home"]),
                         (WARRIORS, "Warriors", 110, True))
        totals = json.loads(box["team_totals"])
        self.assertEqual([row["team_id"] for row in totals], [WARRIORS, LAKERS])
        self.assertEqual((totals[0]["minutes"], totals[0]["field_goal_pct"]), ("265:00", 0.5))
        players = {row["player_id"]: row for row in mapped.tables["boxscore_players"].dicts()}
        self.assertEqual(len(players), 10)
        self.assertEqual(players["440"]["minutes"], "39:00")
        self.assertEqual(players["440"]["start_position"], "G")

    def test_team_turnovers_count_only_when_both_sources_agree_on_the_players(self):
        season = SeasonFiles(self.directory)
        season.game("0022600001", "2026-12-20", WARRIORS, LAKERS, (110, 104))
        season.espn_turnovers("2026-12-20", WARRIORS, 2, 5)  # The fixture has 2 a team.
        season.espn_turnovers("2026-12-20", LAKERS, 3, 6)
        [box] = self.map(season).tables["boxscores"].dicts()
        self.assertEqual([row["turnovers"] for row in json.loads(box["team_totals"])], [5, 2])

    def test_quarters_that_do_not_add_up_are_left_out(self):
        self.assertIsNone(line_score([25, 25, 25, 25], [20, 20, 20, 20], 101, 80))
        self.assertIsNone(line_score([], [], 100, 80))

    def test_new_mismatch_waits_and_old_mismatch_is_published_with_a_warning(self):
        season = SeasonFiles(self.directory)
        season.game("0022600001", "2026-12-01", LAKERS, WARRIORS, (110, 104))
        season.game("0022600002", "2026-12-23", LAKERS, WARRIORS, (111, 105))
        for row in season.rows["player_boxes"]:
            if row["points"] in (104, 105):
                row["points"] += 2
        mapped = self.map(season)
        self.assertEqual([row["game_id"] for row in mapped.tables["boxscores"].dicts()],
                         ["0022600001"])
        self.assertEqual([game_id for game_id, _ in mapped.pending], ["0022600002"])
        self.assertIn("0022600001", mapped.warnings[-1])

    def test_cup_final_does_not_count_toward_the_standings(self):
        # This stopped the daily import every day after the 2026 NBA Cup final.
        season = SeasonFiles(self.directory)
        season.game("0022600001", "2026-12-08", CELTICS, LAKERS, (100, 90))
        season.game("0062600001", "2026-12-11", CELTICS, SPURS, (94, 84))
        mapped = self.map(season)
        self.assertEqual(len(mapped.tables["league_standings"]), 30)
        self.assertFalse([w for w in mapped.warnings if "Standings" in w])

    def test_standings_a_slate_behind_are_published_and_reported(self):
        season = SeasonFiles(self.directory)
        season.game("0022600001", "2026-12-23", CELTICS, LAKERS, (100, 90), counted=False)
        mapped = self.map(season)
        self.assertIn("league_standings", mapped.tables)
        self.assertIn("Standings differ from game results for 2 teams", mapped.warnings)

    def test_bad_file_costs_only_its_own_tables(self):
        season = SeasonFiles(self.directory)
        season.game("0022600001", "2026-12-23", CELTICS, LAKERS, (100, 90))
        season.rows["standings"][0]["wins"] += 1
        season.player_season(471, "Player LAL 1", LAKERS, 20, 400)
        for row in season.rows["player_stats"]:
            del row["gp"]
        mapped = self.map(season)
        self.assertEqual(len(mapped.tables["boxscores"]), 1)
        self.assertNotIn("league_standings", mapped.tables)
        self.assertNotIn("player_season_stats", mapped.tables)
        self.assertIn("2 wins and 1 losses", mapped.errors[0])
        self.assertIn("gp", mapped.errors[1])

    def test_player_totals_averages_and_unknown_starts(self):
        season = SeasonFiles(self.directory, year=2004)
        season.game("0020300001", "2003-11-01", CELTICS, LAKERS, (100, 90))
        season.player_season(893, "Michael Jordan", LAKERS, 82, 2431, reb=482.0)
        [row] = self.table(season, "player_season_stats")
        self.assertEqual((row["points_pg"], row["points"], row["rebounds"], row["season"]),
                         (29.6, 2431, 482, "2003-04"))
        self.assertEqual(row["true_shooting_pct_pg"], 0.6)
        self.assertIsNone(row["games_started"])
        [row] = self.table(season, "player_season_stats", starts=[(893, "Regular Season", 80)])
        self.assertEqual(row["games_started"], 80)

    def test_exact_halves_round_up_as_the_nba_prints_them(self):
        # Joe Fulks scored 1,389 points in 60 games in 1946-47: 23.15, stored as 23.149...
        for top, bottom, digits, expected in ((1389, 60, 1, 23.2), (2052, 80, 1, 25.7),
                                              (3, 80, 3, 0.038), (100, 3, 1, 33.3),
                                              (0, 5, 1, 0.0)):
            (shown,) = duckdb.execute(f"SELECT {rounded('?', '?', digits)}",
                                      [top, bottom]).fetchone()
            self.assertEqual(shown, expected)

    def test_leader_rule_follows_the_season(self):
        # 60 games of 82 passes the 70% rule. Before 2013-14 it took 70 games or 1,400 points.
        def leaders(year, label):
            season = SeasonFiles(f"{self.directory}/{year}", year=year)
            for number in range(82):
                day = date(year - 1, 11, 1) + timedelta(days=number)
                season.game(f"002{label}{number:05d}", day.isoformat(), CELTICS, LAKERS, (100, 90))
            season.player_season(1, "Sixty Games", LAKERS, 60, 1320)
            season.player_season(2, "Fifty Games", LAKERS, 50, 1500)
            season.player_season(3, "All Games", LAKERS, 82, 1000)
            return [row["player_name"] for row in self.table(season, "league_leader_rows")
                    if row["stat_category"] == "PTS"]
        self.assertEqual(leaders(2016, "15"), ["Sixty Games", "All Games"])
        self.assertEqual(leaders(2010, "09"), ["Fifty Games", "All Games"])

    def test_finals_result_comes_from_the_series_between_conferences(self):
        season = SeasonFiles(self.directory, year=2016)
        for number in range(4):
            season.game(f"004150030{number}", f"2016-05-0{number + 1}", LAKERS, WARRIORS, (99, 90))
        for number in range(4):
            season.game(f"004150040{number}", f"2016-06-0{number + 1}", CELTICS, LAKERS, (99, 90))
        season.team_seasons()
        history = {row["team_id"]: row for row in self.table(season, "team_season_history")
                   if row["per_mode"] == "Totals"}
        self.assertEqual(history[CELTICS]["finals_result"], "LEAGUE CHAMPION")
        self.assertEqual(history[LAKERS]["finals_result"], "FINALS APPEARANCE")
        self.assertIsNone(history[WARRIORS]["finals_result"])
        self.assertEqual((history[LAKERS]["playoff_wins"], history[LAKERS]["playoff_losses"]),
                         (4, 4))

    def test_season_without_a_schedule_is_refused(self):
        with self.assertRaises(ArchiveError):
            map_season(2027, {}, today=TODAY, now=OBSERVED)


class SourceTest(unittest.TestCase):
    def test_old_careers_keep_unrecorded_statistics_and_folded_clubs_empty(self):
        rows = {(row["player_id"], row["season"], row["season_type"]): row
                for row in directory.careers_before_archive().dicts()}
        chamberlain = rows["76375", "1961-62", "Regular Season"]
        self.assertEqual((chamberlain["points"], chamberlain["points_pg"],
                          chamberlain["rebounds_pg"]), (4029, 50.4, 25.7))
        for column in ("steals", "blocks_pg", "turnovers", "three_point_made",
                       "three_point_pct_pg", "games_started"):
            self.assertIsNone(chamberlain[column], column)
        self.assertEqual(max(season for _, season, _ in rows), "1995-96")
        self.assertIn(None, {row["team_id"] for row in rows.values()})
        self.assertLessEqual({row["team_id"] for row in rows.values()} - {None},
                             set(range(1610612737, 1610612767)))
        # Clyde Drexler was traded from Portland to Houston, and has one row for the season.
        self.assertEqual(rows["17", "1994-95", "Regular Season"]["team_id"], 1610612745)
        self.assertEqual(rows["17", "1994-95", "Regular Season"]["games_played"], 76)

    def test_changes_from_both_steps_are_added_up(self):
        self.assertEqual(import_archive.total({"a": 1, "b": 0}, {"b": 2}), {"a": 1, "b": 2})

    def test_season_turns_over_in_september(self):
        self.assertEqual(sources.season_end_year(date(2027, 6, 20)), 2027)
        self.assertEqual(sources.season_end_year(date(2027, 9, 1)), 2028)
        self.assertEqual(sources.season_label(2000), "1999-00")

    def test_scoreboard_scores_count_only_when_final(self):
        def event(status, score):
            home = {"homeAway": "home", "team": {"id": "2"}, "score": score,
                    "linescores": [{"value": 30.0}]}
            away = {"homeAway": "away", "team": {"id": "13"}, "score": score}
            return {"date": "2026-12-25T01:00Z", "status": {"type": {"name": status}},
                    "competitions": [{"timeValid": True, "venue": {"fullName": "TD Garden"},
                                      "competitors": [home, away]}]}
        final, live = sources.parse_scoreboard(
            {"events": [event("STATUS_FINAL", "101"), event("STATUS_IN_PROGRESS", "55")]})
        self.assertEqual(final["game_date"], date(2026, 12, 24))
        self.assertEqual((final["home_score"], final["home_periods"]), (101, [30]))
        self.assertIsNone(live["home_score"])

    def test_download_retries_then_keeps_the_publish_time(self):
        class Response:
            headers = Message()

            def __enter__(self):
                return self

            def __exit__(self, *_):
                return False

            def read(self, _):
                return b"PAR1"

        Response.headers["Last-Modified"] = "Thu, 24 Dec 2026 15:00:00 GMT"
        with tempfile.TemporaryDirectory() as directory, \
                mock.patch.object(sources, "urlopen",
                                  side_effect=[URLError("reset"), Response()]), \
                mock.patch.object(sources.time, "sleep"):
            file = sources.download("schedule", 2027, Path(directory))
            self.assertEqual(file.observed_at, OBSERVED)
            self.assertEqual(file.path.read_bytes(), b"PAR1")

    def test_daily_goes_on_without_a_file_that_will_not_download(self):
        def download(name, *_):
            if name in broken:
                raise ConnectionError(name)
            return name
        broken = {"coaches"}
        with mock.patch.object(sources, "download", side_effect=download):
            self.assertNotIn("coaches", sources.load_season(2027, Path(), tolerant=True))
            with self.assertRaises(ConnectionError):
                sources.load_season(2027, Path())
            broken = {"schedule"}
            with self.assertRaises(ConnectionError):
                sources.load_season(2027, Path(), tolerant=True)

    def test_file_that_does_not_exist_yet_is_none(self):
        missing = HTTPError("u", 404, "Not Found", Message(), None)
        with tempfile.TemporaryDirectory() as directory, \
                mock.patch.object(sources, "urlopen", side_effect=missing):
            self.assertIsNone(sources.download("schedule", 2028, Path(directory)))


class FreshnessTest(unittest.TestCase):
    def test_only_games_over_36_hours_old_are_overdue(self):
        pending = [("last night", date(2026, 12, 23)), ("two nights ago", date(2026, 12, 22)),
                   ("long postponed", date(2026, 12, 1))]
        now = datetime(2026, 12, 24, 20, tzinfo=timezone.utc)
        self.assertEqual(import_archive.overdue_games(pending, now), ["two nights ago"])


if __name__ == "__main__":
    unittest.main()
