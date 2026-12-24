"""Publishes the fixture season into a throwaway, socket-only PostgreSQL cluster."""

import shutil
import subprocess
import sys
import tempfile
import unittest
from dataclasses import replace
from datetime import date, timedelta
from pathlib import Path

import psycopg
from archive_fixture import CELTICS, LAKERS, NAMES, OBSERVED, WARRIORS, SeasonFiles

from nba_archive import publish
from nba_archive.mapping import ArchiveError, Rows, map_season

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "database"))
from build_baseline import render  # noqa: E402

TODAY = date(2026, 12, 24)


@unittest.skipUnless(shutil.which("initdb"), "PostgreSQL server binaries are not on PATH")
class PublishTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # A short path, because Unix socket names are limited to about 100 characters.
        temporary = tempfile.TemporaryDirectory(prefix="shai-", dir="/tmp")
        cls.addClassCleanup(temporary.cleanup)
        data = f"{temporary.name}/data"
        subprocess.run(["initdb", "-D", data, "-A", "trust", "-U", "postgres", "--no-locale",
                        "-E", "UTF8"], check=True, capture_output=True)
        subprocess.run(["pg_ctl", "-D", data, "-w", "-l", f"{temporary.name}/log",
                        "-o", f"-h '' -k {temporary.name}", "start"],
                       check=True, capture_output=True)
        cls.addClassCleanup(subprocess.run, ["pg_ctl", "-D", data, "-m", "immediate", "stop"],
                            capture_output=True)
        cls.connection = psycopg.connect(host=temporary.name, user="postgres", dbname="postgres",
                                         autocommit=True)
        cls.addClassCleanup(cls.connection.close)
        cls.connection.execute(render())

    def setUp(self):
        self.connection.execute("TRUNCATE teams, players, games, ingestion_state CASCADE")
        for team_id in range(1610612737, 1610612767):
            city, name, tricode, _ = NAMES.get(team_id, ("City", "Team", str(team_id), ""))
            self.connection.execute(
                "INSERT INTO teams (team_id, city, name, abbreviation) VALUES (%s, %s, %s, %s)",
                [team_id, city, name, tricode])
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.directory = temporary.name

    def season(self):
        season = SeasonFiles(self.directory)
        season.game("0022600001", "2026-12-20", WARRIORS, LAKERS, (110, 104))
        season.game("0022600002", "2026-12-25", LAKERS, CELTICS)
        season.player_season(471, "Player LAL 1", LAKERS, 20, 400)
        season.team_seasons()
        return season

    def publish(self, season):
        files = season.write()
        mapped = map_season(season.year, files, today=TODAY, now=OBSERVED)
        return publish.publish_season(self.connection, mapped, files), files, mapped

    def scalar(self, statement, *parameters):
        return self.connection.execute(statement, parameters).fetchone()[0]

    def test_import_is_complete_and_a_rerun_changes_nothing(self):
        season = self.season()
        changed, files, _ = self.publish(season)
        self.assertEqual((changed["games"], changed["boxscores"]), (2, 11))
        self.assertEqual(self.scalar("SELECT count(*) FROM boxscore_players"), 10)
        self.assertEqual(self.scalar("SELECT wins FROM league_standings WHERE team_id = %s",
                                     WARRIORS), 1)
        self.assertIn('"team_abbreviation":"BOS"', self.scalar(
            "SELECT payload FROM api_snapshots WHERE cache_key = %s",
            "team_stats:2026-27:Base:PerGame"))
        self.assertTrue(publish.is_imported(self.connection, 2027, files))
        changed, _, _ = self.publish(season)
        self.assertEqual(set(changed.values()), {0})

    def test_new_files_are_imported_again(self):
        _, files, _ = self.publish(self.season())
        files["schedule"] = replace(files["schedule"], observed_at=OBSERVED + timedelta(days=1))
        self.assertFalse(publish.is_imported(self.connection, 2027, files))

    def test_missing_values_never_erase_stored_ones(self):
        self.publish(self.season())
        self.connection.execute("""UPDATE boxscores SET officials = '["Scott Foster"]',
            arena = 'Chase Center'; UPDATE games SET start_time = '2026-12-21T03:00:00+00:00'""")
        self.publish(self.season())
        self.assertEqual(self.connection.execute(
            "SELECT officials, arena FROM boxscores").fetchone(),
            ('["Scott Foster"]', "Chase Center"))
        self.assertEqual(self.scalar("SELECT start_time FROM games WHERE game_id = '0022600001'"),
                         "2026-12-21T03:00:00+00:00")

    def test_correction_replaces_lines_and_rescheduled_game_is_dropped(self):
        self.publish(self.season())
        season = SeasonFiles(self.directory)
        season.game("0022600001", "2026-12-20", WARRIORS, LAKERS, (110, 104))
        season.game("0022600003", "2026-12-26", LAKERS, CELTICS)
        season.player_season(471, "Player LAL 1", LAKERS, 20, 400)
        season.rows["player_boxes"][-1]["person_id"] = 999
        self.publish(season)
        lines = {row[0] for row in self.connection.execute(
            "SELECT player_id FROM boxscore_players").fetchall()}
        self.assertIn("999", lines)
        self.assertEqual(len(lines), 10)
        self.assertEqual([row[0] for row in self.connection.execute(
            "SELECT game_id FROM games ORDER BY 1").fetchall()], ["0022600001", "0022600003"])

    def test_standings_behind_the_stored_ones_are_kept(self):
        self.publish(self.season())
        self.connection.execute("UPDATE league_standings SET wins = 20, losses = 10")
        changed, _, mapped = self.publish(self.season())
        self.assertNotIn("league_standings", changed)
        self.assertIn("Kept stored league_standings", " ".join(mapped.warnings))
        self.assertEqual(self.scalar("SELECT min(wins) FROM league_standings"), 20)

    def test_truncated_file_is_held_back(self):
        self.publish(self.season())
        self.connection.execute("""INSERT INTO players (player_id)
            SELECT 'x' || n FROM generate_series(1, 200) n;
            INSERT INTO player_season_stats (season, player_id, season_type)
            SELECT '2026-27', 'x' || n, 'Regular Season' FROM generate_series(1, 200) n""")
        changed, _, mapped = self.publish(self.season())
        self.assertNotIn("player_season_stats", changed)
        self.assertIn("1 rows but 201 are stored", mapped.errors[0])
        self.assertEqual(self.scalar("SELECT status FROM ingestion_state"), "partial")

    def test_truncated_schedule_changes_nothing(self):
        self.publish(self.season())
        self.connection.execute("""INSERT INTO games (game_id, season)
            SELECT '00226' || n, 2026 FROM generate_series(10000, 10100) n""")
        with self.assertRaises(ArchiveError):
            self.publish(self.season())
        self.assertEqual(self.scalar("SELECT count(*) FROM games"), 103)

    def test_released_player_leaves_his_team(self):
        def roster(*player_ids):
            players = Rows(["player_id", "full_name", "current_team_id"],
                           [(player_id, f"Player {player_id}", LAKERS) for player_id in player_ids])
            info = Rows(["player_id", "display_name", "team_id", "roster_status"],
                        [(player_id, f"Player {player_id}", LAKERS, "Active")
                         for player_id in player_ids])
            publish.publish_directory(self.connection, {"players": players, "player_info": info},
                                      set(player_ids), "2026-27")
        roster("1", "2")
        self.assertEqual(self.scalar(
            "SELECT team_abbreviation FROM player_info WHERE player_id = '2'"), "LAL")
        roster("1")
        self.assertEqual(self.connection.execute("""
            SELECT p.is_active, p.current_team_id, i.team_id, i.team_abbreviation, i.roster_status
            FROM players p JOIN player_info i USING (player_id)
            WHERE player_id = '2'""").fetchone(),
            ("false", None, None, None, "Inactive"))


if __name__ == "__main__":
    unittest.main()
