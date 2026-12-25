"""Runs the importer from its command line against a local archive and a real database."""

import contextlib
import io
import json
import os
import subprocess
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

import certifi
from archive_fixture import (
    CELTICS,
    LAKERS,
    OBSERVED,
    SPURS,
    WARRIORS,
    ArchiveServer,
    SeasonFiles,
    full_season,
    scoreboard_event,
    write_parquet,
)
from postgres_fixture import DatabaseTest

import import_archive
from nba_archive import publish, sources


class CommandTest(DatabaseTest):
    def setUp(self):
        super().setUp()
        self.server = ArchiveServer(self.directory / "served")
        self.enterContext(self.server)
        self.enterContext(mock.patch.dict(os.environ, {"DATABASE_URL": self.url}))

    def run_command(self, *arguments, now=OBSERVED):
        """Returns the exit code, the receipt and everything printed for people."""
        class Clock(datetime):
            @classmethod
            def now(cls, tz=None):
                return now.astimezone(tz)

        output, messages = io.StringIO(), io.StringIO()
        with mock.patch.object(sys, "argv", ["import_archive.py", *map(str, arguments)]), \
                mock.patch.object(import_archive, "datetime", Clock), \
                contextlib.redirect_stdout(output), contextlib.redirect_stderr(messages):
            code = import_archive.main()
        return code, json.loads(output.getvalue().splitlines()[-1]), messages.getvalue()

    def daily(self, now=OBSERVED):
        code, receipt, _ = self.run_command("daily", now=now)
        return code, receipt

    def refuse_writes(self, table):
        """Make the database fail when this table is written."""
        self.connection.execute(f"""CREATE OR REPLACE FUNCTION refuse() RETURNS trigger
            LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'disk full'; END $$;
            CREATE TRIGGER refuse BEFORE INSERT ON {table}
            FOR EACH STATEMENT EXECUTE FUNCTION refuse()""")
        self.addCleanup(self.connection.execute, "DROP FUNCTION refuse CASCADE")


class DailyTest(CommandTest):
    def setUp(self):
        super().setUp()
        self.server.publish(full_season(self.server.folder))

    def played(self):
        """Numbers that can only grow while a season is played."""
        return self.connection.execute("""SELECT
            (SELECT count(*) FROM games WHERE home_team_score IS NOT NULL),
            (SELECT count(*) FROM boxscores), (SELECT count(*) FROM boxscore_players),
            (SELECT sum(wins + losses) FROM league_standings),
            (SELECT sum(games_played) FROM player_season_stats),
            (SELECT sum(games_played) FROM team_season_history),
            (SELECT count(*) FROM games WHERE start_time IS NOT NULL),
            (SELECT count(*) FROM players WHERE current_team_id IS NOT NULL),
            (SELECT count(*) FROM team_details WHERE head_coach <> 'Seed Coach')""").fetchone()

    def test_first_run_fills_every_table_and_the_second_changes_nothing(self):
        code, receipt = self.daily()
        self.assertEqual((code, receipt["ok"], receipt["errors"], receipt["warnings"]),
                         (0, True, [], []))
        self.assertEqual((receipt["season"], receipt["latest_result"],
                          receipt["latest_box_score"], receipt["archive_published"]),
                         ("2026-27", "2026-12-22", "2026-12-22", OBSERVED.isoformat()))
        for table in publish.KEYS:
            with self.subTest(table):
                self.assertGreater(self.scalar(f"SELECT count(*) FROM {table}"), 0)
        stored = self.contents()
        code, receipt = self.daily(OBSERVED + timedelta(hours=3))
        self.assertEqual((code, set(receipt["changed"].values())), (0, {0}))
        self.assertEqual(self.contents(), stored)  # Not even a timestamp moves.

    def test_any_source_can_be_missing_or_unreadable(self):
        self.assertEqual(self.daily()[0], 0)
        stored = self.contents()
        strange = self.directory / "strange.parquet"
        write_parquet(strange, [{"unexpected": 1}])
        for name in sources.FILES:
            for fault, expected in ((404, 0), (b"<html>Sign in</html>", 1),
                                    (strange.read_bytes(), 1)):
                with self.subTest(name, fault=fault if expected == 0 else fault[:6]):
                    self.server.faults = {name: fault}
                    code, receipt = self.daily()
                    self.assertEqual(code, expected, receipt)
                    self.assertTrue(receipt["errors" if expected else "warnings"])
                    if name != "schedule":  # The other sources were still imported.
                        self.assertEqual(receipt["latest_result"], "2026-12-22")
                    self.assertEqual(self.contents(), stored)

    def test_any_source_can_be_a_day_late(self):
        season = full_season(self.server.folder)
        yesterday = self.server.publish(season)
        season.game("0022600005", "2026-12-24", SPURS, WARRIORS, (90, 95))
        season.espn("2026-12-24", SPURS, WARRIORS, start="2026-12-25T01:00Z",
                    score=(90, 95), periods=([30, 20, 20, 20], [25, 25, 25, 20]))
        season.espn_turnovers("2026-12-24", SPURS, 2, 4)
        season.player_season(441, "Player GSW 1", WARRIORS, 2, 50)
        season.rows["team_stats"].clear()
        season.team_seasons()
        season.rows["rosters"][0]["num"] = "99"
        season.rows["coaches"][0]["coach_name"] = "Newer Coach"
        season.drafted(4701, 2, 45)
        morning = OBSERVED + timedelta(days=1)
        today = self.server.publish(season, morning)
        complete = None
        for name in (None, *sources.FILES):
            with self.subTest(name):
                self.empty()
                self.server.replace(2027, yesterday, OBSERVED)
                self.assertEqual(self.daily()[0], 0)
                before = self.played()
                self.server.replace(2027, today, morning)
                if name:
                    self.server.replace(2027, {name: yesterday[name]}, OBSERVED)
                    code, receipt = self.daily(morning)
                    self.assertEqual(code, 0, receipt)
                    for old, new in zip(before, self.played(), strict=True):
                        self.assertGreaterEqual(new, old)
                    self.server.replace(2027, {name: today[name]}, morning)
                self.daily(morning)
                complete = complete or self.facts()
                self.assertEqual(self.facts(), complete)

    def facts(self):
        """Every stored row without the time it was written."""
        return {table: sorted(json.dumps({key: value for key, value in row.items()
                                          if key not in ("observed_at", "updated_at")})
                              for (row,) in rows) for table, rows in self.contents().items()}

    def test_espn_can_be_unreachable_or_change_its_answers(self):
        self.assertEqual(self.daily()[0], 0)
        stored = self.contents()
        event = scoreboard_event("2026-12-23", LAKERS, CELTICS, (101, 99))
        payloads = [[], {}, {"events": None}, {"events": [{**event, "status": None}]},
                    {"events": [{**event, "competitions": []}]},
                    {"events": [{**event, "date": "soon"}]}]
        for fault in (403, 404, 500, "cut", b"<html>", *(json.dumps(payload).encode()
                                                         for payload in payloads)):
            with self.subTest(fault=fault):
                self.server.faults = {"scoreboard": fault}
                code, receipt = self.daily()
                self.assertEqual((code, receipt["errors"]), (0, []))
                self.assertIn("ESPN scoreboard unavailable", receipt["warnings"][0])
                self.assertEqual(self.contents(), stored)
        with mock.patch.object(sources, "ESPN_SCOREBOARD", "http://127.0.0.1:1/"):
            self.server.faults = {}
            code, receipt = self.daily()
            self.assertEqual((code, receipt["errors"]), (0, []))
            self.assertIn("ESPN scoreboard unavailable", receipt["warnings"][0])
            self.assertEqual(self.contents(), stored)

    def test_last_nights_result_comes_from_espn_until_the_archive_has_it(self):
        season = full_season(self.server.folder)
        season.game("0022600005", "2026-12-23", SPURS, LAKERS)
        self.server.publish(season)
        self.server.events["20261223"] = [
            scoreboard_event("2026-12-23", SPURS, LAKERS, (101, 99))]
        code, receipt = self.daily()
        self.assertEqual((code, receipt["latest_result"], receipt["latest_box_score"],
                          receipt["waiting_for_box_scores"]),
                         (0, "2026-12-23", "2026-12-22", ["0022600005"]))
        self.assertEqual(self.connection.execute(
            "SELECT home_team_score, away_team_score FROM games WHERE game_id = '0022600005'"
        ).fetchone(), (101, 99))

        code, receipt, messages = self.run_command("daily", now=OBSERVED + timedelta(days=2))
        self.assertEqual((code, receipt["ok"], receipt["overdue"]), (1, False, ["0022600005"]))
        self.assertIn("No verified box score after 36 hours: 0022600005", messages)

    def test_one_unresolved_game_does_not_hold_back_the_others(self):
        season = full_season(self.server.folder)
        season.game("0022600005", "2026-12-23", SPURS, LAKERS, (101, 99))
        season.rows["player_boxes"][-1]["points"] += 1
        self.server.publish(season)
        code, receipt = self.daily()
        self.assertEqual((code, receipt["waiting_for_box_scores"]), (0, ["0022600005"]))
        self.assertEqual(self.scalar("SELECT count(*) FROM boxscores"), 3)
        self.assertEqual(self.scalar("SELECT count(*) FROM league_leader_rows") > 0, True)

    def test_a_player_can_debut_while_the_season_statistics_are_missing(self):
        # Box score lines refer to players, who used to be added from that file alone.
        self.server.faults = {"player_stats": 404}
        code, receipt = self.daily()
        self.assertEqual((code, receipt["errors"]), (0, []))
        self.assertEqual(self.scalar("SELECT count(*) FROM boxscore_players"), 30)
        self.assertEqual(self.scalar("SELECT full_name FROM players WHERE player_id = '441'"),
                         "Player GSW 1")

    def test_a_missing_box_score_file_is_not_an_alarm_for_stored_box_scores(self):
        self.daily()
        self.server.faults = {"team_boxes": 403}
        code, receipt = self.daily()
        self.assertEqual((code, receipt["overdue"], receipt["waiting_for_box_scores"]),
                         (0, [], []))

    def test_no_schedule_today_leaves_the_current_season_alone(self):
        older = SeasonFiles(self.server.folder, year=2026)
        older.game("0022500001", "2025-12-20", WARRIORS, LAKERS, (110, 104))
        older.full_rosters()
        for row in older.rows["rosters"]:
            row["team_id"] = SPURS  # Last season's teams must not come back.
        self.server.publish(older)
        self.daily()
        stored = self.contents()
        self.server.faults = {("schedule", 2027): 404}
        code, receipt = self.daily()
        self.assertEqual((code, receipt["season"], receipt["changed"]), (0, "2026-27", {}))
        self.assertIn("Nothing was imported", receipt["warnings"][-1])
        self.assertEqual(self.contents(), stored)

    def test_a_missing_schedule_does_not_hide_an_overdue_box_score(self):
        self.daily()
        self.connection.execute("DELETE FROM boxscores WHERE game_id = '0022600003'")
        self.server.faults = {"schedule": 503}
        code, receipt = self.daily(OBSERVED + timedelta(days=1))
        self.assertEqual((code, receipt["overdue"]), (1, ["0022600003"]))

    def test_in_september_the_finished_season_stays_until_the_new_schedule_is_out(self):
        season = full_season(self.server.folder)
        season.rows["schedule"].pop()  # No game is left to play.
        self.server.publish(season)
        september = datetime(2027, 9, 10, 15, tzinfo=timezone.utc)
        self.daily()
        stored = self.contents()
        code, receipt = self.daily(september)
        self.assertEqual((code, receipt["season"], receipt["errors"], receipt["warnings"]),
                         (0, "2026-27", [], []))
        self.assertEqual(self.contents(), stored)

        new = SeasonFiles(self.server.folder, year=2028)
        new.game("0022700001", "2027-10-20", LAKERS, CELTICS)
        new.write()
        for name in sources.FILES:
            if name != "schedule":
                self.server.faults[name, 2028] = 404
        code, receipt = self.daily(september)
        self.assertEqual((code, receipt["season"], receipt["changed"]["games"]),
                         (0, "2027-28", 1))
        now = self.contents()
        games = [row for (row,) in now.pop("games") if row["game_id"] != "0022700001"]
        self.assertEqual(games, [row for (row,) in stored.pop("games")])
        self.assertEqual(now, stored)

    def test_a_day_without_games_changes_nothing(self):
        season = full_season(self.server.folder)
        season.rows["schedule"].pop()
        self.server.publish(season)
        self.daily()
        stored = self.contents()
        code, receipt = self.daily(datetime(2027, 7, 10, 15, tzinfo=timezone.utc))
        self.assertEqual((code, receipt["ok"], receipt["waiting_for_box_scores"],
                          set(receipt["changed"].values())), (0, True, [], {0}))
        self.assertEqual(self.contents(), stored)

    def test_a_failure_part_way_leaves_the_season_as_it_was(self):
        self.daily()
        stored = self.contents(without=())
        season = full_season(self.server.folder)
        season.game("0022600005", "2026-12-23", SPURS, LAKERS, (101, 99))
        self.server.publish(season)
        self.refuse_writes("api_snapshots")  # The last table of a season.
        code, receipt = self.daily()
        self.assertEqual((code, receipt["ok"], receipt["changed"]), (1, False, {}))
        self.assertIn("disk full", receipt["errors"][0])
        self.assertEqual(self.contents(without=()), stored)

    def test_a_later_failure_still_reports_what_was_saved(self):
        self.refuse_writes("player_awards")
        code, receipt = self.daily()
        self.assertEqual((code, receipt["ok"]), (1, False))
        self.assertEqual(receipt["changed"]["games"], 4)
        self.assertEqual(self.scalar("SELECT count(*) FROM games"), 4)
        self.assertEqual(self.scalar("SELECT count(*) FROM player_info"), 0)

    def test_a_team_without_a_listed_coach_keeps_the_stored_one(self):
        self.daily()
        season = full_season(self.server.folder)
        season.rows["coaches"].pop(0)
        self.server.publish(season)
        self.daily()
        self.assertEqual(self.connection.execute(
            "SELECT head_coach FROM team_details ORDER BY team_id").fetchall(),
            [("Warriors Coach",), ("Lakers Coach",)])


class BackfillTest(CommandTest):
    def setUp(self):
        super().setUp()
        self.older = SeasonFiles(self.server.folder, year=2026)
        self.older.game("0022500001", "2025-12-20", WARRIORS, LAKERS, (110, 104))
        self.older.player_season(471, "Player LAL 1", LAKERS, 20, 400)
        self.older.team_seasons()
        self.server.publish(self.older)
        self.server.publish(full_season(self.server.folder))

    def points(self):
        return self.scalar("""SELECT points FROM player_season_stats
            WHERE season = '2025-26' AND player_id = '471'""")

    def test_seasons_are_imported_once_unless_forced(self):
        code, receipt, _ = self.run_command("backfill", 2026, 2027)
        self.assertEqual((code, receipt["ok"], receipt["seasons"]),
                         (0, True, ["2025-26", "2026-27"]))
        self.assertEqual(receipt["changed"]["games"], 5)  # Both seasons are added up.
        stored = self.contents()

        _, receipt, messages = self.run_command("backfill", 2026, 2027)
        self.assertEqual(messages.count("already imported"), 2)
        self.assertEqual(set(receipt["changed"].values()), {0})
        self.assertEqual(self.contents(), stored)

        self.connection.execute("UPDATE player_season_stats SET points = 1")
        self.run_command("backfill", 2026, 2026)
        self.assertEqual(self.points(), 1)
        _, receipt, messages = self.run_command("backfill", 2026, 2026, "--force")
        self.assertNotIn("already imported", messages)
        self.assertEqual((self.points(), receipt["changed"]["player_season_stats"]), (400, 1))

    def test_a_raised_mapping_version_rewrites_imported_seasons(self):
        self.run_command("backfill", 2026, 2026)
        self.connection.execute("UPDATE player_season_stats SET points = 1")
        with mock.patch.object(publish, "MAPPING_VERSION", publish.MAPPING_VERSION + 1):
            _, _, messages = self.run_command("backfill", 2026, 2026)
            self.assertNotIn("already imported", messages)
            self.assertEqual(self.points(), 400)
            self.assertIn("already imported", self.run_command("backfill", 2026, 2026)[2])

    def test_only_a_season_with_newer_files_is_imported_again(self):
        self.run_command("backfill", 2026, 2027)
        self.server.publish(self.older, OBSERVED + timedelta(days=1))
        messages = self.run_command("backfill", 2026, 2027)[2]
        self.assertIn("2025-26: 1 games", messages)
        self.assertIn("2026-27: already imported", messages)

    def test_a_bad_season_stops_the_run_and_is_tried_again(self):
        self.server.faults = {("standings", 2027): b"broken"}
        code, receipt, _ = self.run_command("backfill", 2026, 2027)
        self.assertEqual((code, receipt["ok"]), (1, False))
        self.assertIn("2026-27: standings cannot be read", receipt["errors"][0])
        self.assertEqual(receipt["changed"]["games"], 5)  # Their cached copies have to go.
        self.server.faults = {}
        code, _, messages = self.run_command("backfill", 2026, 2027)
        self.assertEqual(code, 0)
        self.assertIn("2025-26: already imported", messages)
        self.assertIn("2026-27: 4 games", messages)

    def test_a_download_that_fails_stops_the_run(self):
        # History has no later run to fill the gap, so nothing is skipped quietly.
        self.server.faults = {("player_stats", 2026): 503}
        code, receipt, _ = self.run_command("backfill", 2026, 2026)
        self.assertEqual((code, receipt["changed"]), (1, {}))
        self.assertEqual(self.scalar("SELECT count(*) FROM games"), 0)

    def test_past_seasons_leave_bios_alone(self):
        self.run_command("backfill", 2026, 2026)
        self.assertEqual(self.scalar("SELECT count(*) FROM player_info"), 0)

    def test_a_season_the_archive_does_not_have_is_refused(self):
        for first, last in ((1996, 2027), (2027, 2026)):
            with self.assertRaisesRegex(SystemExit, "Seasons run from 1997"):
                self.run_command("backfill", first, last)

    def test_the_cache_option_follows_the_command_and_saves_downloads(self):
        cache = self.directory / "cache"
        self.run_command("backfill", 2026, 2026, "--cache", cache)
        self.assertEqual(len(self.server.sent), 6)
        self.server.sent.clear()
        self.assertIn("already imported",
                      self.run_command("backfill", 2026, 2026, "--cache", cache)[2])
        self.assertEqual(self.server.sent, [])


class ConnectionTest(DatabaseTest):
    def test_a_shared_database_needs_a_verified_certificate(self):
        for host, options in (("db.example.com", {"sslmode": "verify-full",
                                                  "sslrootcert": certifi.where()}),
                              ("localhost", {}), ("127.0.0.1", {})):
            with self.subTest(host), mock.patch.object(import_archive.psycopg, "connect") as used, \
                    mock.patch.dict(os.environ, {"DATABASE_URL": f"postgresql://u@{host}/db"}):
                import_archive.connect()
                given = used.call_args.kwargs
                self.assertEqual({key: value for key, value in given.items() if "ssl" in key},
                                 options)
                self.assertIsNone(given["prepare_threshold"])  # Neon's pooler needs this.

    def test_a_bad_database_url_is_refused_without_printing_it(self):
        script = Path(import_archive.__file__)
        for url in ("", "postgresql://user:hunter%zz2@db.example.com/x",
                    "postgres//user:hunter2@db.example.com/x",
                    "postgresql://user:hunter 2@db.example.com/x"):
            with self.subTest(url):
                result = subprocess.run([sys.executable, "-I", script, "verify"],
                                        env={"DATABASE_URL": url}, capture_output=True, text=True)
                self.assertEqual((result.returncode, result.stdout), (1, ""))
                self.assertIn("DATABASE_URL is", result.stderr)
                self.assertNotIn("hunter", result.stderr)

    def test_verify_fails_on_an_empty_database(self):
        output = io.StringIO()
        with mock.patch.dict(os.environ, {"DATABASE_URL": self.url}), \
                mock.patch.object(sys, "argv", ["import_archive.py", "verify"]), \
                contextlib.redirect_stdout(output):
            self.assertEqual(import_archive.main(), 1)
        self.assertFalse(json.loads(output.getvalue())["ok"])


if __name__ == "__main__":
    unittest.main()
