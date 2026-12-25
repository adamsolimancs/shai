"""Publishes the fixture season into a throwaway, socket-only PostgreSQL cluster."""

import threading
import time
import unittest
from dataclasses import replace
from datetime import date, timedelta

import psycopg
from archive_fixture import CELTICS, LAKERS, OBSERVED, WARRIORS, SeasonFiles
from postgres_fixture import DatabaseTest

from nba_archive import publish
from nba_archive.mapping import ArchiveError, Rows, map_season

TODAY = date(2026, 12, 24)


class PublishTest(DatabaseTest):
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

    def test_a_team_record_behind_the_stored_one_is_kept(self):
        self.publish(self.season())
        self.connection.execute("UPDATE team_season_history SET games_played = 99, wins = 60")
        self.connection.execute("UPDATE team_advanced_stats SET ppg = 121")
        changed, _, mapped = self.publish(self.season())
        self.assertIn("Kept stored team_season_history", " ".join(mapped.warnings))
        self.assertTrue({"team_season_history", "team_advanced_stats", "api_snapshots"}
                        .isdisjoint(changed))
        self.assertEqual(self.scalar("SELECT max(wins) FROM team_season_history"), 60)
        self.assertEqual(self.scalar("SELECT max(ppg) FROM team_advanced_stats"), 121)

    def test_other_seasons_are_never_touched(self):
        older = SeasonFiles(self.directory, year=2026)
        older.game("0022500001", "2025-12-20", WARRIORS, LAKERS, (110, 104))
        older.player_season(471, "Player LAL 1", LAKERS, 20, 400)
        older.player_season(381, "Player BOS 1", CELTICS, 20, 300)
        older.team_seasons()
        self.publish(older)
        self.connection.execute("""INSERT INTO player_season_stats
            (season, player_id, season_type, games_played, points)
            VALUES ('1961-62', '471', 'Regular Season', 80, 4029)""")
        stored = self.contents()
        self.publish(self.season())
        season = self.season()
        season.rows["player_stats"][0]["pts"] = 380.0  # Corrected, so its leader rows change.
        self.publish(season)
        now = self.contents()
        for table, rows in stored.items():
            with self.subTest(table):
                self.assertEqual([row for row in rows if row not in now[table]], [])

    def test_a_source_that_goes_missing_erases_nothing(self):
        season = self.season()
        season.espn("2026-12-20", WARRIORS, LAKERS, start="2026-12-21T03:00Z", score=(110, 104),
                    periods=([30, 30, 30, 20], [26, 26, 26, 26]))
        season.espn_turnovers("2026-12-20", WARRIORS, 2, 5)
        self.publish(season)
        stored = self.contents()
        for name in ("espn_schedule", "espn_team_boxes"):
            with self.subTest(name):
                rows, season.rows[name] = season.rows[name], []
                files = {key: file for key, file in season.write().items() if key != name}
                mapped = map_season(2027, files, today=TODAY, now=OBSERVED)
                publish.publish_season(self.connection, mapped, files)
                season.rows[name] = rows
                self.assertEqual(self.contents(), stored)

    def test_a_fallback_value_fills_a_gap_and_replaces_nothing(self):
        def coach(name, fallback=frozenset()):
            with self.connection.transaction(), self.connection.cursor() as cursor:
                return publish.upsert(cursor, "team_details", Rows(
                    ["team_id", "head_coach"], [(LAKERS, name)], fallback))
        seed = frozenset({"head_coach"})
        self.assertEqual(coach(None), 1)
        self.assertEqual(coach("From the seed", seed), 1)
        self.assertEqual(coach("From the archive"), 1)
        self.assertEqual(coach("From the seed", seed), 0)
        self.assertEqual(self.scalar("SELECT head_coach FROM team_details"), "From the archive")

    def test_stored_player_names_stay(self):
        self.connection.execute("""INSERT INTO players (player_id, full_name)
            VALUES ('471', 'Luka Dončić'), ('470', '')""")
        self.publish(self.season())
        self.assertEqual(self.connection.execute("""SELECT full_name FROM players
            WHERE player_id IN ('470', '471') ORDER BY player_id""").fetchall(),
            [("Player LAL 0",), ("Luka Dončić",)])

    def test_a_second_writer_waits_for_the_first(self):
        season = self.season()
        files = season.write()
        mapped = map_season(2027, files, today=TODAY, now=OBSERVED)
        waiting = """SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted"""
        with psycopg.connect(self.url, autocommit=True) as second, \
                psycopg.connect(self.url) as first:
            publish.lock(first.cursor())
            writer = threading.Thread(target=publish.publish_season, args=(second, mapped, files))
            writer.start()
            deadline = time.monotonic() + 10
            while not self.scalar(waiting) and time.monotonic() < deadline:
                time.sleep(0.01)
            self.assertEqual(self.scalar(waiting), 1)
            self.assertEqual(self.scalar("SELECT count(*) FROM games"), 0)
            first.rollback()
            writer.join(10)
        self.assertEqual(self.scalar("SELECT count(*) FROM games"), 2)

    def test_games_without_a_stored_box_score_are_found(self):
        self.publish(self.season())
        games = publish.past_games(self.connection, 2027, date(2026, 12, 26))
        self.assertEqual(games, [("0022600001", date(2026, 12, 20)),
                                 ("0022600002", date(2026, 12, 25))])
        self.assertEqual(publish.past_games(self.connection, 2027, TODAY), games[:1])
        self.assertEqual(publish.without_box(self.connection, games), games[1:])
        self.assertTrue(publish.has_games(self.connection, 2027))
        self.assertFalse(publish.has_games(self.connection, 2028))


if __name__ == "__main__":
    unittest.main()
