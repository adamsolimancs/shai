"""Builds seed files from a tiny crawl cache."""

import csv
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import enrich_nba

SONICS, BUCKS, FOLDED = 1610612760, 1610612749, 1610610024


def payload(**sets):
    return json.dumps({"resultSets": [
        {"name": name, "headers": list(rows[0]) if rows else [],
         "rowSet": [list(row.values()) for row in rows]} for name, rows in sets.items()]})


def line(season, team_id, games, points, **known):
    return {"PLAYER_ID": 56, "SEASON_ID": season, "TEAM_ID": team_id, "PLAYER_AGE": 34.0,
            **dict.fromkeys(enrich_nba.CAREER_COLUMNS), "GP": games, "PTS": points, **known}


class BuildTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.cache = Path(temporary.name) / "cache"
        seeds = Path(temporary.name) / "seeds"
        patch = mock.patch.object(enrich_nba, "SEEDS", seeds)
        patch.start()
        self.addCleanup(patch.stop)
        self.seeds = seeds
        (self.cache / "careers").mkdir(parents=True)
        (self.cache / "playerindex.json").write_text(payload(PlayerIndex=[]))

    def career(self, *regular):
        (self.cache / "careers" / "56.json").write_text(
            payload(SeasonTotalsRegularSeason=list(regular), SeasonTotalsPostSeason=[]))

    def careers(self):
        with (self.seeds / "careers.csv").open(newline="") as file:
            return list(csv.DictReader(file))

    def test_traded_player_has_one_row_under_his_last_team(self):
        self.career(line("1994-95", BUCKS, 82, 1000),
                    line("1995-96", BUCKS, 30, 400), line("1995-96", SONICS, 40, 600),
                    line("1995-96", 0, 70, 1000, STL=0),
                    line("1996-97", SONICS, 82, 1500))
        enrich_nba.build(self.cache)
        rows = self.careers()
        self.assertEqual([(row["season"], row["team_id"], row["gp"], row["pts"]) for row in rows],
                         [("1994-95", str(BUCKS), "82", "1000"),
                          ("1995-96", str(SONICS), "70", "1000")])
        self.assertEqual([row["stl"] for row in rows], ["", "0"])

    def test_an_unfinished_crawl_never_shortens_a_seed(self):
        self.career(line("1948-49", FOLDED, 60, 500), line("1949-50", FOLDED, 60, 500))
        enrich_nba.build(self.cache)
        self.career(line("1948-49", FOLDED, 60, 500))
        with self.assertRaisesRegex(SystemExit, "only 1 rows, but 2 are stored"):
            enrich_nba.build(self.cache)
        self.assertEqual(len(self.careers()), 2)


if __name__ == "__main__":
    unittest.main()
