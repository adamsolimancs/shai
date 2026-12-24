"""Checks the committed seed files, which no download can repair."""

import csv
import json
import shutil
import subprocess
import unittest
from collections import Counter

import enrich_nba
from postgres_fixture import TEAM_IDS, DatabaseTest

from nba_archive import directory, publish
from nba_archive.sources import season_label

CURRENT = 2027
TYPES = {"Regular Season", "Playoffs"}
COUNTS = [column.lower() for column in enrich_nba.CAREER_COLUMNS]
COLUMNS = {
    "players.csv": ["player_id", "first_name", "last_name", "position", "jersey", "height",
                    "weight", "school", "country", "draft_year", "draft_round", "draft_number",
                    "from_year", "to_year"],
    "awards.csv": ["player_id", "season", "description", "subtype1", "team_number"],
    "careers.csv": ["season", "season_type", "player_id", "team_id", "age", *COUNTS],
    "starts.csv": ["season", "season_type", "player_id", "games_started"],
}
KEYS = {"players.csv": ["player_id"], "awards.csv": ["player_id", "season", "description"],
        "careers.csv": ["season", "season_type", "player_id"],
        "starts.csv": ["season", "season_type", "player_id"]}


class SeedTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rows = {name: directory.read_seed(name) for name in COLUMNS}
        cls.teams = json.loads((directory.SEEDS / "teams.json").read_text(encoding="utf-8"))
        cls.careers = [{key: int(value) if value and key in COUNTS else value
                        for key, value in row.items()} for row in cls.rows["careers.csv"]]

    def assertNone(self, rows):  # noqa: N802
        self.assertEqual(list(rows)[:5], [])

    def test_columns_are_the_ones_the_importer_reads(self):
        for name, columns in COLUMNS.items():
            with (directory.SEEDS / name).open(encoding="utf-8", newline="") as file:
                self.assertEqual(next(csv.reader(file)), columns, name)

    def test_no_row_is_listed_twice(self):
        for name, keys in KEYS.items():
            count = Counter(tuple(row[key] for key in keys) for row in self.rows[name])
            self.assertNone(key for key, times in count.items() if times > 1)

    def test_seasons_are_real_and_belong_to_their_file(self):
        def labels(first, last):
            return {season_label(year) for year in range(first, last + 1)}
        self.assertEqual({row["season"] for row in self.careers}, labels(1947, 1996))
        self.assertEqual({row["season"] for row in self.rows["starts.csv"]}, labels(1997, 2017))
        # The Hall of Fame and the Olympics go by year.
        years = {str(year) for year in range(1936, CURRENT)}
        self.assertNone({row["season"] for row in self.rows["awards.csv"]}
                        - labels(1947, CURRENT) - years)
        for name in ("careers.csv", "starts.csv"):
            self.assertEqual({row["season_type"] for row in self.rows[name]}, TYPES)
        self.assertNone(row for row in self.rows["players.csv"] if not
                        1946 <= int(row["from_year"]) <= int(row["to_year"]) < CURRENT)

    def test_everyone_is_in_the_player_index(self):
        known = {row["player_id"] for row in self.rows["players.csv"]}
        for name in ("awards.csv", "careers.csv", "starts.csv"):
            self.assertNone({row["player_id"] for row in self.rows[name]} - known)
        self.assertNone(row for row in self.rows["players.csv"]
                        if not row["last_name"] or not row["player_id"].isdigit())

    def test_teams_are_todays_30_or_a_folded_club(self):
        self.assertEqual([team["team_id"] for team in self.teams], list(TEAM_IDS))
        folded = {int(row["team_id"]) for row in self.careers} - set(TEAM_IDS)
        self.assertNone(team for team in folded if not 1610610023 <= team <= 1610610037)
        for team in self.teams:
            self.assertTrue(team["arena"] and team["head_coach"] and team["year_founded"], team)

    def test_totals_are_possible_and_add_up(self):
        for made, tried in (("fgm", "fga"), ("fg3m", "fg3a"), ("ftm", "fta"), ("fg3m", "fgm"),
                            ("gs", "gp")):
            with self.subTest(made=made, tried=tried):
                self.assertNone(row for row in self.careers if row[made] is not None
                                and row[tried] is not None and row[made] > row[tried])
        self.assertNone(row for row in self.careers
                        if any(row[key] is not None and row[key] < 0 for key in COUNTS))
        self.assertNone(row for row in self.careers if not row["gp"])
        self.assertNone(row for row in self.careers
                        if row["pts"] != 2 * row["fgm"] + row["ftm"] + (row["fg3m"] or 0))
        self.assertNone(row for row in self.careers if row["oreb"] is not None
                        and row["oreb"] + row["dreb"] != row["reb"])
        self.assertNone(row for row in self.rows["starts.csv"]
                        if not 1 <= int(row["games_started"]) <= 85)

    def test_statistics_start_when_the_nba_began_to_keep_them(self):
        for key, first in (("stl", "1973-74"), ("blk", "1973-74"), ("oreb", "1973-74"),
                           ("fg3a", "1979-80")):
            kept = min(row["season"] for row in self.careers if row[key] is not None)
            self.assertEqual(kept, first, key)

    def test_known_careers(self):
        def points(player_id, season_type):
            return sum(row["pts"] for row in self.careers
                       if (row["player_id"], row["season_type"]) == (player_id, season_type))
        self.assertEqual(points("76003", "Regular Season"), 38387)  # Kareem Abdul-Jabbar
        self.assertEqual(points("76003", "Playoffs"), 5762)
        self.assertEqual(points("76375", "Regular Season"), 31419)  # Wilt Chamberlain
        # Michael Jordan scored 32,292. The archive has the 7,803 from 1996-97 on.
        self.assertEqual(points("893", "Regular Season"), 32292 - 7803)
        titles = Counter(row["player_id"] for row in self.rows["awards.csv"]
                         if row["description"] == "NBA Most Valuable Player")
        self.assertEqual((titles["76003"], titles["893"], titles["76375"]), (6, 5, 4))
        rings = {row["season"] for row in self.rows["awards.csv"]
                 if (row["player_id"], row["description"]) == ("893", "NBA Champion")}
        self.assertEqual(len(rings), 6)

    @unittest.skipUnless(shutil.which("git"), "git is not installed")
    def test_no_seed_is_ignored_by_git(self):
        # Every CSV in this repository is ignored except these.
        paths = [str(directory.SEEDS / name) for name in (*COLUMNS, "teams.json")]
        ignored = subprocess.run(["git", "check-ignore", "--no-index", *paths],
                                 cwd=directory.SEEDS, capture_output=True, text=True)
        self.assertEqual((ignored.returncode, ignored.stdout), (1, ""), ignored.stderr)


class SeedImportTest(DatabaseTest):
    def test_the_real_seeds_load_and_a_second_load_changes_nothing(self):
        def load():
            tables, _, label = directory.map_directory(
                {CURRENT: {}}, "2026-12-24T00:00:00+00:00", [])
            return publish.publish_directory(self.connection, tables, set(), label)
        first = load()
        for table, seed in (("players", "players.csv"), ("player_awards", "awards.csv"),
                            ("player_season_stats", "careers.csv")):
            self.assertEqual(first[table], len(directory.read_seed(seed)))
        self.assertEqual(set(load().values()), {0})
        self.assertEqual(self.scalar("""SELECT count(*) FROM player_season_stats
            WHERE true_shooting_pct_pg > 1.5 OR field_goal_pct_pg > 1
               OR free_throw_pct_pg > 1 OR three_point_pct_pg > 1"""), 0)


if __name__ == "__main__":
    unittest.main()
