"""Breaks one stored fact at a time and expects its check to fail."""

import unittest

from archive_fixture import CELTICS, LAKERS, WARRIORS
from postgres_fixture import DatabaseTest

from nba_archive.verify import FACTS, KNOWN_MISMATCHES, verify

CAVALIERS = 1610612739
HISTORY = f"""
INSERT INTO players (player_id) VALUES
  ('1'), ('2'), ('3'), ('893'), ('2544'), ('76003'), ('76375');
INSERT INTO games (game_id, season, season_type, home_team_id, away_team_id, home_team_score,
                   away_team_score) VALUES
  ('0021500001', 2015, 'Regular Season', {WARRIORS}, {CAVALIERS}, 100, 90),
  ('0061500001', 2015, 'NBA Cup', {CAVALIERS}, {WARRIORS}, 100, 90),
  ('0021500002', 2015, 'Regular Season', {CELTICS}, {LAKERS}, NULL, NULL);
INSERT INTO boxscores (game_id, status, home_team, away_team) VALUES
  ('0021500001', 'Final', '{{"score": 100}}', '{{"score": 90}}'),
  ('0061500001', 'Final', '{{"score": 100}}', '{{"score": 90}}');
INSERT INTO boxscore_players (game_id, player_id, team_id, points) VALUES
  ('0021500001', '1', {WARRIORS}, 60), ('0021500001', '2', {WARRIORS}, 40),
  ('0021500001', '3', {CAVALIERS}, 90), ('0061500001', '3', {CAVALIERS}, 100),
  ('0061500001', '1', {WARRIORS}, 90);
INSERT INTO league_standings (season, team_id, wins, losses, record) VALUES
  ('2015-16', {WARRIORS}, 1, 0, '73-9'), ('2015-16', {CAVALIERS}, 0, 1, '57-25');
INSERT INTO team_season_history (season, team_id, season_type, per_mode, team_name, finals_result)
  VALUES ('2015-16', {CAVALIERS}, 'Regular Season', 'Totals', 'Cavaliers', 'LEAGUE CHAMPION'),
         ('2015-16', {WARRIORS}, 'Regular Season', 'Totals', 'Warriors', 'FINALS APPEARANCE'),
         ('2015-16', {CAVALIERS}, 'Regular Season', 'PerGame', 'Cavaliers', 'LEAGUE CHAMPION');
INSERT INTO player_season_stats (season, player_id, season_type, games_played, points,
                                 points_pg, rebounds, assists) VALUES
  ('1996-97', '893', 'Regular Season', 82, 2431, 29.6, NULL, NULL),
  ('1997-98', '893', 'Regular Season', 990, 29861, NULL, NULL, NULL),
  ('1996-97', '893', 'Playoffs', 19, 590, 31.1, NULL, NULL),
  ('2003-04', '2544', 'Regular Season', 721, 18652, NULL, 5667, 5420),
  ('2022-23', '2544', 'Regular Season', 700, 20000, NULL, 5000, 5000),
  ('2023-24', '2544', 'Regular Season', 71, 1822, NULL, 518, 589),
  ('1969-70', '76003', 'Regular Season', 760, 18387, NULL, NULL, NULL),
  ('1970-71', '76003', 'Regular Season', 800, 20000, NULL, NULL, NULL),
  ('1959-60', '76375', 'Regular Season', 1045, 31419, NULL, NULL, NULL);
"""
SCORES, WITHOUT_BOX, STANDINGS, FINALS = (
    "box scores that do not add up", "results without a box score",
    "standings that differ from results", "finished seasons without one champion and one finalist")
JORDAN, WARRIORS_RECORD, LEBRON, CAREERS, UNRECORDED, IMPOSSIBLE, CHAMPION = (
    name for name, _, _ in FACTS)
BREAKS = [
    (SCORES, "UPDATE boxscore_players SET points = 41 WHERE player_id = '2'"),
    (SCORES, "UPDATE boxscore_players SET points = NULL WHERE player_id = '3'"),
    (SCORES, """UPDATE boxscores SET home_team = '{"score": 99}' WHERE game_id = '0021500001'"""),
    (SCORES, """UPDATE boxscores SET away_team = '{}' WHERE game_id = '0021500001'"""),
    (SCORES, "DELETE FROM boxscore_players WHERE game_id = '0061500001'"),
    (WITHOUT_BOX, "DELETE FROM boxscores WHERE game_id = '0061500001'"),
    (STANDINGS, f"UPDATE league_standings SET wins = 2 WHERE team_id = {WARRIORS}"),
    (STANDINGS, "UPDATE games SET season_type = 'Regular Season'"),  # The Cup final counted.
    (STANDINGS, f"""INSERT INTO league_standings (season, team_id, wins, losses)
        VALUES ('2015-16', {LAKERS}, 1, 0)"""),
    (JORDAN, "UPDATE player_season_stats SET points_pg = 29.7 WHERE points = 2431"),
    (JORDAN, "DELETE FROM player_season_stats WHERE player_id = '893' AND season = '1996-97'"),
    (WARRIORS_RECORD, "UPDATE league_standings SET record = '72-10' WHERE record = '73-9'"),
    (LEBRON, """UPDATE player_season_stats SET assists = assists - 1
        WHERE player_id = '2544' AND season = '2003-04'"""),
    (CAREERS, "DELETE FROM player_season_stats WHERE player_id = '76375'"),
    (CAREERS, """UPDATE player_season_stats SET season_type = 'Regular Season', season = '1998-99'
        WHERE season_type = 'Playoffs'"""),
    (UNRECORDED, "UPDATE player_season_stats SET blocks = 0 WHERE season = '1969-70'"),
    (UNRECORDED, """UPDATE player_season_stats SET three_point_attempted = 0
        WHERE season = '1959-60'"""),
    *((IMPOSSIBLE, f"UPDATE player_season_stats SET {shot}_made = 2, {shot}_attempted = 1")
      for shot in ("field_goals", "three_point", "free_throws")),
    (CHAMPION, "UPDATE team_season_history SET team_name = 'Warriors'"),
]


class VerifyTest(DatabaseTest):
    def setUp(self):
        super().setUp()
        self.connection.execute(HISTORY)

    def failed(self):
        report = verify(self.connection)
        failed = {name for name, check in report["checks"].items() if not check["ok"]}
        self.assertEqual(report["ok"], not failed)
        return failed

    def test_right_history_passes(self):
        report = verify(self.connection)
        self.assertEqual(self.failed(), set(), report["checks"])
        self.assertEqual(report["tables"]["games"], {"rows": 3, "from": "2015", "to": "2015"})
        self.assertEqual(report["tables"]["players"], {"rows": 7})

    def test_each_check_fails_when_its_data_is_wrong(self):
        for name, statement in BREAKS:
            with self.subTest(name, statement=statement), \
                    self.connection.transaction(force_rollback=True):
                self.assertGreater(self.connection.execute(statement).rowcount, 0)
                self.assertIn(name, self.failed())
        covered = {name for name, _ in BREAKS} | {FINALS}
        self.assertEqual(covered, set(verify(self.connection)["checks"]))

    def test_a_finished_season_needs_one_champion_and_one_finalist(self):
        self.connection.execute("UPDATE team_season_history SET finals_result = NULL")
        self.assertNotIn(FINALS, self.failed())  # The last season may still be going on.
        self.connection.execute(f"""INSERT INTO league_standings (season, team_id, wins, losses)
            VALUES ('2016-17', {WARRIORS}, 0, 0)""")
        self.assertIn(FINALS, self.failed())
        self.connection.execute("UPDATE team_season_history SET finals_result = 'LEAGUE CHAMPION'")
        self.assertIn(FINALS, self.failed())
        self.connection.execute(f"""UPDATE team_season_history
            SET finals_result = 'FINALS APPEARANCE' WHERE team_id = {WARRIORS}""")
        self.assertNotIn(FINALS, self.failed())

    def test_only_the_nbas_own_two_mistakes_are_excused(self):
        known, other = sorted(KNOWN_MISMATCHES)[0], "0029800662"
        for game_id, fails in ((known, False), (other, True)):
            with self.subTest(game_id), self.connection.transaction(force_rollback=True):
                self.connection.execute(f"""
                    INSERT INTO games (game_id, season, season_type, home_team_id, away_team_id,
                                       home_team_score, away_team_score)
                    VALUES ('{game_id}', 1998, 'Playoffs', {CELTICS}, {LAKERS}, 80, 70);
                    INSERT INTO boxscores (game_id, status, home_team, away_team)
                    VALUES ('{game_id}', 'Final', '{{"score": 80}}', '{{"score": 70}}')""")
                self.assertEqual(SCORES in self.failed(), fails)


if __name__ == "__main__":
    unittest.main()
