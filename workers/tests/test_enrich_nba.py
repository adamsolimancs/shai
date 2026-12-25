"""Crawls a pretend NBA Stats, and builds seed files from a tiny crawl cache."""

import contextlib
import csv
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import ModuleType, SimpleNamespace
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
        self.enterContext(contextlib.redirect_stderr(io.StringIO()))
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

    def test_attempts_the_nba_has_no_record_of_stay_empty(self):
        # Without this John Niemiera's 11 of 0 shots became 397.7% true shooting.
        self.career(line("1949-50", BUCKS, 8, 28, FGM=11, FGA=0, FTM=6, FTA=8),
                    line("1950-51", BUCKS, 8, 28, FGM=11, FGA=30, FTM=6, FTA=5),
                    line("1951-52", BUCKS, 8, 0, FGM=0, FGA=0, FTM=0, FTA=0))
        enrich_nba.build(self.cache)
        self.assertEqual([(row["fgm"], row["fga"], row["ftm"], row["fta"])
                          for row in self.careers()],
                         [("11", "", "6", "8"), ("11", "30", "6", ""), ("0", "0", "0", "0")])

    def test_each_seed_keeps_what_the_app_shows(self):
        (self.cache / "awards").mkdir()
        (self.cache / "starters").mkdir()
        (self.cache / "teams").mkdir()

        def award(description, season="1961-62", team=None):
            return {"PERSON_ID": 56, "DESCRIPTION": description, "SEASON": season,
                    "SUBTYPE1": None, "ALL_NBA_TEAM_NUMBER": team}
        (self.cache / "awards" / "56.json").write_text(payload(PlayerAwards=[
            award("All-NBA", team="1"), award("All-NBA", team="1"),
            award("NBA Champion", team="(null)"), award("NBA Player of the Week"),
            award("Hall of Fame Inductee", season=None),
            award("Olympic Gold Medal", season="1960"),
            award("All-Rookie Team", season="2006-06")]))
        (self.cache / "starters" / "1996-playoffs.json").write_text(
            payload(Dashboard=[{"PLAYER_ID": 56, "GP": 9}]))
        (self.cache / "teams" / "1.json").write_text(payload(
            TeamBackground=[{"TEAM_ID": BUCKS, "YEARFOUNDED": 1968, "ARENA": "Fiserv Forum",
                             "OWNER": "Owner", "HEADCOACH": "Coach"}],
            TeamAwardsChampionships=[{"YEARAWARDED": 1971, "OPPOSITETEAM": "Baltimore Bullets"}],
            TeamAwardsDiv=[{"YEARAWARDED": 1972, "OPPOSITETEAM": None}],
            TeamRetired=[{"PLAYER": "Oscar Robertson", "JERSEY": "1"},
                         {"PLAYER": "Jim Paschke", "JERSEY": None}],
            TeamSocialSites=[{"ACCOUNTTYPE": "Twitter", "WEBSITE_LINK": "https://x.test"}]))
        enrich_nba.build(self.cache)
        self.assertEqual((self.seeds / "awards.csv").read_text().splitlines()[1:],
                         ["56,1960,Olympic Gold Medal,,", "56,1961-62,All-NBA,,1",
                          "56,1961-62,NBA Champion,,", "56,2006-07,All-Rookie Team,,"])
        self.assertEqual((self.seeds / "starts.csv").read_text().splitlines()[1:],
                         ["1996-97,Playoffs,56,9"])
        [team] = json.loads((self.seeds / "teams.json").read_text())
        self.assertEqual((team["championships"], team["division_titles"], team["retired_numbers"],
                          team["conference_titles"], team["social_sites"]),
                         (["1971 vs Baltimore Bullets"], ["1972"],
                          ["Oscar Robertson #1", "Jim Paschke"], [],
                          {"twitter": "https://x.test"}))


class FetchTest(unittest.TestCase):
    """`stats.nba.com` drops connections often, so a crawl of thousands of pages must resume."""

    PLAYERS = [{"PERSON_ID": number, "FROM_YEAR": str(first), "TO_YEAR": "2026",
                "ROSTER_STATUS": None, "PTS": 10, "REB": 1, "AST": 1}
               for number, first in ((1, 1990), (2, 1995), (3, 1996))]

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.cache = Path(temporary.name)
        self.asked, self.broken = [], set()

        def endpoint(kind):
            def ask(timeout, **options):
                name = (kind, *options.values())
                self.asked.append(name)
                if name[:2] in self.broken or "everything" in self.broken:
                    raise ConnectionError("reset")
                sets = [] if name[:2] == self.empty else [
                    {"name": "Index", "headers": list(self.PLAYERS[0]),
                     "rowSet": [list(row.values()) for row in self.PLAYERS]}]
                return SimpleNamespace(get_dict=lambda: {"resultSets": sets})
            return ask
        self.empty = None
        endpoints = ModuleType("nba_api.stats.endpoints")
        for module, name in (("leaguedashplayerstats", "LeagueDashPlayerStats"),
                             ("playerawards", "PlayerAwards"),
                             ("playercareerstats", "PlayerCareerStats"),
                             ("playerindex", "PlayerIndex"), ("teamdetails", "TeamDetails")):
            setattr(endpoints, module, SimpleNamespace(**{name: endpoint(module)}))
        for patch in (mock.patch.dict(sys.modules, {
                "nba_api": ModuleType("nba_api"), "nba_api.stats": ModuleType("nba_api.stats"),
                "nba_api.stats.endpoints": endpoints}),
                mock.patch.object(enrich_nba.time, "sleep"),
                contextlib.redirect_stderr(io.StringIO())):
            self.enterContext(patch)

    def files(self):
        return {str(path.relative_to(self.cache)) for path in self.cache.rglob("*")
                if path.is_file()}

    def test_a_crawl_covers_every_page_once(self):
        enrich_nba.fetch(self.cache, "2026-27")
        kinds = [name[0] for name in self.asked]
        self.assertEqual({kind: kinds.count(kind) for kind in kinds}, {
            "playerindex": 1, "teamdetails": 30, "leaguedashplayerstats": 42,
            "playercareerstats": 2, "playerawards": 3})  # Player 3 began in 1996-97.
        self.assertIn("starters/2016-playoffs.json", self.files())
        self.asked.clear()
        enrich_nba.fetch(self.cache, "2026-27")
        self.assertEqual(self.asked, [])

    def test_an_interrupted_crawl_goes_on_where_it_stopped(self):
        self.broken = {("teamdetails", team) for team in list(enrich_nba.TEAM_IDS)[10:]}
        with self.assertRaisesRegex(SystemExit, "rerun to resume"):
            enrich_nba.fetch(self.cache, "2026-27")
        self.assertEqual(len(self.asked), 1 + 10 + enrich_nba.MAX_CONSECUTIVE_ERRORS)
        saved = self.files()
        self.assertEqual(len(saved), 11)
        self.broken = set()
        self.asked.clear()
        enrich_nba.fetch(self.cache, "2026-27")
        self.assertEqual(len(self.asked), 78 - 11)
        self.assertLess(saved, self.files())

    def test_a_page_that_failed_is_named_and_fetched_next_time(self):
        self.broken = {("playercareerstats", 2)}
        self.empty = ("playerawards", 1)  # The NBA sometimes answers without any data.
        with self.assertRaisesRegex(SystemExit, "retry what failed: careers/2, awards/1$"):
            enrich_nba.fetch(self.cache, "2026-27")
        self.assertFalse({"careers/2.json", "awards/1.json"} & self.files())
        self.broken, self.empty = set(), None
        self.asked.clear()
        enrich_nba.fetch(self.cache, "2026-27")
        self.assertEqual([name[:2] for name in self.asked],
                         [("playercareerstats", 2), ("playerawards", 1)])

    def test_nothing_is_fetched_without_the_player_index(self):
        self.broken = {"everything"}
        with self.assertRaisesRegex(SystemExit, "player index is required"):
            enrich_nba.fetch(self.cache, "2026-27")
        self.assertEqual(len(self.asked), 1)

    def test_long_careers_are_fetched_before_short_ones(self):
        def player(number, first, last, points, status=None):
            return {"PERSON_ID": number, "FROM_YEAR": first, "TO_YEAR": last, "PTS": points,
                    "REB": None, "AST": 0, "ROSTER_STATUS": status}
        order = enrich_nba.by_career([player(1, "2000", "2001", 5), player(2, "1980", "1999", 5),
                                      player(3, "2026", "2026", 0, "Active")])
        self.assertEqual([row["PERSON_ID"] for row in order], [3, 2, 1])


if __name__ == "__main__":
    unittest.main()
