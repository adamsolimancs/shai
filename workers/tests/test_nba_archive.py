import json
import tempfile
import unittest
from datetime import date, datetime, timedelta, timezone
from email.message import Message
from pathlib import Path
from unittest import mock
from urllib.error import URLError

import duckdb
from archive_fixture import (
    CELTICS,
    LAKERS,
    OBSERVED,
    SPURS,
    WARRIORS,
    ArchiveServer,
    SeasonFiles,
    write_seeds,
)

import import_archive
from nba_archive import directory, sources
from nba_archive.mapping import ArchiveError, espn_team_id, line_score, map_season, rounded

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

    def test_postponed_game_is_not_listed_until_it_has_a_new_date(self):
        season = SeasonFiles(self.directory)
        season.game("0022600001", "2026-12-23", LAKERS, CELTICS)
        season.game("0022600002", "2026-12-23", WARRIORS, SPURS)
        season.espn("2026-12-23", LAKERS, CELTICS, start="2026-12-24T01:00Z",
                    status="STATUS_POSTPONED")
        season.espn("2026-12-23", WARRIORS, SPURS, start="2026-12-24T03:00Z",
                    status="STATUS_SCHEDULED")
        self.assertEqual([row["game_id"] for row in self.table(season, "games")], ["0022600002"])
        # The league gives it another day, where ESPN's old entry does not count.
        season.rows["schedule"][0]["game_date"] = "2026-12-28"
        self.assertEqual([row["game_id"] for row in self.table(season, "games")],
                         ["0022600001", "0022600002"])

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

    def test_minutes_decide_who_played_whatever_the_comment_says(self):
        season = SeasonFiles(self.directory)
        season.game("0022600001", "2026-12-20", WARRIORS, LAKERS, (110, 104))
        lines = season.rows["player_boxes"]
        lines[1]["comment"] = "DNP - Coach's Decision"
        lines.append({**lines[1], "person_id": 990, "minutes": "0:00"})
        players = {row["player_id"]: row["minutes"]
                   for row in self.table(season, "boxscore_players")}
        self.assertEqual(players["441"], "48:00")
        self.assertNotIn("990", players)

    def test_arena_is_only_known_for_the_current_season(self):
        # ESPN gives an old game the name its arena has today.
        season = SeasonFiles(self.directory, year=2010)
        season.game("0020900001", "2009-12-20", WARRIORS, LAKERS, (110, 104))
        season.espn("2009-12-20", WARRIORS, LAKERS, start="2009-12-21T03:00Z", score=(110, 104))
        [box] = self.table(season, "boxscores")
        self.assertIsNone(box["arena"])
        self.assertEqual(box["attendance"], "18064")

    def test_first_charlotte_team_and_new_orleans_share_an_espn_id(self):
        self.assertEqual(espn_team_id(3, 2002), 1610612766)
        self.assertEqual(espn_team_id(3, 2003), 1610612740)
        self.assertIsNone(espn_team_id(999, 2003))  # An All-Star or touring team.

    def test_starters_are_marked_and_counted_only_since_the_nba_records_them(self):
        def starts(year, game_id, day):
            season = SeasonFiles(f"{self.directory}/{year}", year=year)
            season.game(game_id, day, WARRIORS, LAKERS, (110, 104))
            season.rows["player_boxes"][1]["position"] = ""
            season.player_season(440, "Starter", WARRIORS, 1, 10)
            season.player_season(441, "Bench", WARRIORS, 1, 10)
            tables = self.map(season).tables
            return ([row["games_started"] for row in tables["player_season_stats"].dicts()],
                    [row["start_position"] for row in tables["boxscore_players"].dicts()][:2])
        self.assertEqual(starts(2018, "0021700001", "2017-12-20"), ([1, 0], ["G", None]))
        self.assertEqual(starts(2017, "0021600001", "2016-12-20"), ([None, None], [None, None]))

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

    def test_unreadable_file_costs_only_its_own_tables(self):
        season = SeasonFiles(self.directory)
        season.game("0022600001", "2026-12-20", CELTICS, LAKERS, (100, 90))
        season.espn("2026-12-20", CELTICS, LAKERS, start="2026-12-21T00:00Z", score=(100, 90))
        season.player_season(471, "Player LAL 1", LAKERS, 20, 400)
        files = season.write()
        files["standings"].path.write_bytes(b"not parquet")
        del season.rows["espn_schedule"][0]["status_type_name"]
        season.rows["standings"].clear()
        files["espn_schedule"] = season.write()["espn_schedule"]
        mapped = map_season(2027, files, today=TODAY, now=OBSERVED)
        self.assertEqual([error.split(" ")[0] for error in mapped.errors],
                         ["standings", "espn_schedule"])
        self.assertIn("status_type_name", mapped.errors[1])
        self.assertNotIn("league_standings", mapped.tables)
        for table in ("games", "boxscores", "player_season_stats"):
            self.assertEqual(len(mapped.tables[table]), 1)
        files["schedule"].path.write_bytes(b"not parquet")
        with self.assertRaisesRegex(ArchiveError, "The schedule cannot be read"):
            map_season(2027, files, today=TODAY, now=OBSERVED)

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

    def test_schedule_with_repeated_or_no_games_is_refused(self):
        season = SeasonFiles(self.directory)
        season.game("0012600001", "2026-10-05", LAKERS, WARRIORS, (100, 90))
        with self.assertRaisesRegex(ArchiveError, "0 rows"):
            self.map(season)
        for _ in range(2):
            season.game("0022600001", "2026-12-20", LAKERS, WARRIORS, (110, 104))
        with self.assertRaisesRegex(ArchiveError, "2 rows and 1 distinct"):
            self.map(season)

    def test_a_season_older_than_the_archive_is_refused(self):
        with self.assertRaisesRegex(ArchiveError, "before 1996-97"):
            map_season(1996, {}, today=TODAY, now=OBSERVED)


class DirectoryTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.folder = Path(temporary.name)
        seeds = mock.patch.object(directory, "SEEDS", write_seeds(self.folder / "seeds"))
        seeds.start()
        self.addCleanup(seeds.stop)
        self.older = SeasonFiles(self.folder, year=2026)
        self.season = SeasonFiles(self.folder)
        self.season.full_rosters()

    def map(self):
        self.errors = []
        tables, self.rostered, self.label = directory.map_directory(
            {2026: self.older.write(), 2027: self.season.write()}, "now", self.errors)
        return {name: {str(row.get("player_id", row.get("team_id"))): row for row in rows.dicts()}
                for name, rows in tables.items()}

    def test_the_current_roster_wins_and_an_old_one_only_fills_gaps(self):
        self.older.roster(SPURS, 4700, "Player 4700", num="55", weight="199", school="Kansas")
        self.older.roster(SPURS, 76375, "Wilt Chamberlain", weight="1", school="Kansas")
        self.season.rows["rosters"] = [row for row in self.season.rows["rosters"]
                                       if row["player_id"] != 4700]
        self.season.roster(LAKERS, 4700, "Player 4700", num="8", school="", exp="R")
        tables = self.map()
        current, retired = (tables["player_info"][key] for key in ("4700", "76375"))
        self.assertEqual((current["jersey"], current["team_id"], current["position"],
                          current["birthdate"], current["country"], current["roster_status"]),
                         ("8", LAKERS, "Guard-Forward", "1998-03-03", "France", "Active"))
        self.assertEqual((current["season_experience"], current["from_year"],
                          current["to_year"]), (0, 2026, 2026))
        self.assertEqual((retired["school"], retired["team_id"], retired["roster_status"],
                          retired["to_year"]), ("Kansas", None, "Inactive", 1972))
        self.assertEqual(tables["players"]["76375"]["weight"], 275)
        self.assertEqual((self.label, len(self.rostered)), ("2026-27", 360))

    def test_an_incomplete_roster_file_says_nothing_about_who_was_released(self):
        self.season.rows["rosters"].pop()
        info = self.map()["player_info"]
        self.assertEqual(self.rostered, set())
        self.assertIsNone(info["76375"]["roster_status"])
        self.assertEqual(info["4700"]["roster_status"], "Active")

    def test_a_draft_pick_fills_a_gap_and_undrafted_stays_empty(self):
        self.season.drafted(4700, 1, 3)
        self.season.drafted(76375, 2, 40)
        self.season.drafted(4701, 0, 0)
        self.season.drafted(-1, 1, 1)
        players = self.map()["players"]
        self.assertEqual([(players[key]["draft_year"], players[key]["draft_pick"])
                          for key in ("4700", "76375", "4701")],
                         [(2026, "Round 1, Pick 3"), (1959, "Round 2, Pick 40"), (2026, None)])

    def test_an_interim_head_coach_counts_and_an_assistant_does_not(self):
        self.season.coach(LAKERS, "Assistant", "Assistant Coach", 1)
        self.season.coach(LAKERS, " Interim ", "Interim Head Coach", 2)
        details = self.map()["team_details"]
        self.assertEqual((details[str(LAKERS)]["head_coach"], details[str(LAKERS)]["arena"]),
                         ("Interim", "Arena"))

    def test_unreadable_files_are_reported_once_and_count_as_missing(self):
        files = self.season.write()
        files["rosters"].path.write_bytes(b"not parquet")
        errors = []
        tables, rostered, _ = directory.map_directory({2027: files}, "now", errors)
        directory.map_directory({2027: files}, "now", errors)
        self.assertEqual((rostered, len(errors)), (set(), 1))
        self.assertIn("rosters cannot be read", errors[0])
        self.assertEqual(len(tables["player_info"]), 3)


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

    def test_scoreboard_covers_the_last_days_and_tomorrow(self):
        with mock.patch.object(sources, "request", return_value=(b'{"events": []}', {})) as asked:
            self.assertEqual(sources.live_scoreboard(date(2027, 1, 1)), [])
        self.assertEqual([call.args[0].rpartition("=")[2] for call in asked.call_args_list],
                         ["20261229", "20261230", "20261231", "20270101", "20270102"])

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



class DownloadTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.cache = Path(temporary.name) / "cache"
        self.server = ArchiveServer(Path(temporary.name) / "served")
        self.enterContext(self.server)
        season = SeasonFiles(self.server.folder)
        season.game("0022600001", "2026-12-20", LAKERS, WARRIORS, (110, 104))
        self.server.publish(season)

    def test_which_answers_are_tried_again(self):
        for status, tries in ((500, 4), (503, 4), (429, 4), (408, 4), (403, 1), (404, 1)):
            with self.subTest(status), \
                    mock.patch.object(sources, "urlopen", wraps=sources.urlopen) as opened:
                self.server.faults = {"schedule": status}
                with self.assertRaises(OSError):
                    sources.request(f"{sources.RELEASES}/{sources.FILES['schedule']}_2027.parquet")
                self.assertEqual(opened.call_count, tries)

    def test_a_download_that_was_cut_off_is_not_a_file(self):
        self.server.faults = {"schedule": "cut"}
        with self.assertRaisesRegex(ConnectionError, "failed after 4 attempts"):
            sources.download("schedule", 2027, self.cache)
        self.assertEqual([path for path in self.cache.rglob("*") if path.is_file()], [])

    def test_a_file_that_is_too_large_is_refused(self):
        with mock.patch.object(sources, "MAX_BYTES", 10):
            with self.assertRaisesRegex(ValueError, "larger than 10 bytes"):
                sources.download("schedule", 2027, self.cache)

    def test_an_unchanged_file_is_not_sent_again(self):
        first = sources.download("schedule", 2027, self.cache)
        self.assertEqual(sources.download("schedule", 2027, self.cache), first)
        self.assertEqual(len(self.server.sent), 1)

    def test_a_file_that_will_not_download_is_named_and_left_out(self):
        self.server.faults = {"standings": 403, "team_boxes": "cut", "player_boxes": 503}
        problems = []
        files = sources.load_season(2027, self.cache, problems)
        self.assertEqual(set(files), {"schedule"})
        named = {line.split(" ")[0]: line for line in problems}
        self.assertEqual(set(named), set(sources.FILES) - {"schedule"})
        self.assertIn("was not downloaded: HTTP Error 403", named["standings"])
        self.assertIn("was not downloaded", named["team_boxes"])
        self.assertIn("is not in the archive", named["rosters"])
        with self.assertRaises(OSError):  # History has no later run to fill the gap.
            sources.load_season(2027, self.cache)

    def test_file_that_does_not_exist_yet_is_none(self):
        self.assertIsNone(sources.download("schedule", 2028, self.cache))


class FreshnessTest(unittest.TestCase):
    def test_only_games_over_36_hours_old_are_overdue(self):
        pending = [("last night", date(2026, 12, 23)), ("two nights ago", date(2026, 12, 22)),
                   ("long postponed", date(2026, 12, 1))]
        now = datetime(2026, 12, 24, 20, tzinfo=timezone.utc)
        self.assertEqual(import_archive.overdue_games(pending, now), ["two nights ago"])


if __name__ == "__main__":
    unittest.main()
