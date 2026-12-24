"""Figures worked out from box scores, on one small season that can be checked by hand."""

from __future__ import annotations

import json
from datetime import timedelta

import pytest
import pytest_asyncio

from app.api.routes import _scoreboard_ttl
from app.franchises import nba_today
from app.services.store import store_api_snapshot
from app.serving_cache import TTLS

LAL, BOS, OKC = 1610612747, 1610612738, 1610612760
SEASON, GAME = "2012-13", "0021200001"
COLUMNS = (
    "field_goals_made",
    "field_goals_attempted",
    "three_point_made",
    "three_point_attempted",
    "free_throws_made",
    "free_throws_attempted",
    "offensive_rebounds",
    "rebounds",
    "assists",
    "turnovers",
    "points",
)
STARTER = (4, 8, 1, 3, 2, 2, 1, 5, 3, 2, 11)
BENCH = (3, 10, 0, 1, 1, 5, 0, 2, 0, 1, 7)
OPPONENT = (6, 15, 1, 4, 3, 4, 2, 6, 2, 2, 16)


async def _insert(pool, table, rows):
    columns = list(rows[0])
    places = ", ".join(f"${number}" for number in range(1, len(columns) + 1))
    await pool.executemany(
        f"INSERT INTO {table} ({', '.join(columns)}) VALUES ({places})",
        [tuple(row.values()) for row in rows],
    )


def _line(number, position, team, minutes, stats):
    return {
        "game_id": GAME,
        "player_id": str(9000 + number),
        "player_name": f"Box Player {number}",
        "start_position": position,
        "team_id": team,
        "team_abbreviation": "LAL" if team == LAL else "BOS",
        "minutes": minutes,
        **dict(zip(COLUMNS, stats, strict=True)),
    }


@pytest_asyncio.fixture
async def one_game(api):
    """The Lakers beat Boston 100-90. Only four Boston starters are marked."""
    groups = [("G", LAL, "30:30", STARTER)] * 5 + [("", LAL, "20:15", BENCH)] * 2
    groups += [("F", BOS, "40:00", OPPONENT)] * 4 + [("", BOS, "40:00", OPPONENT)]
    # The last player dressed but never entered the game.
    groups.append(("", LAL, None, (0,) * len(COLUMNS)))
    lines = [_line(number, *group) for number, group in enumerate(groups)]
    pool = await api.database._get_pool()
    try:
        await _insert(
            pool,
            "players",
            [{"player_id": row["player_id"], "full_name": row["player_name"]} for row in lines],
        )
        game = {"game_id": GAME, "date": "2012-11-01", "season": 2012}
        game |= {"home_team_id": LAL, "away_team_id": BOS}
        game |= {"home_team_score": 100, "away_team_score": 90}
        await _insert(pool, "games", [game])
        sides = {
            f"{side}_team": json.dumps({"team_id": team, "score": score})
            for side, team, score in (("home", LAL, 100), ("away", BOS, 90))
        }
        await _insert(pool, "boxscores", [{"game_id": GAME, "status": "Final", **sides}])
        await _insert(pool, "boxscore_players", lines)
        yield api
    finally:
        for table in ("boxscore_players", "boxscores", "games"):
            await pool.execute(f"DELETE FROM {table} WHERE game_id = $1", GAME)
        await pool.execute("DELETE FROM players WHERE player_id LIKE '90__'")


@pytest.mark.asyncio
async def test_ratings_are_estimated_when_none_are_published(one_game):
    rows = (await one_game.get("teams/stats", season=SEASON, measure="Advanced"))["data"]
    lakers, boston = rows  # Best record first.
    # Lakers: 60 shots - 5 offensive rebounds + 12 turnovers + 0.44 * 20 free throws = 75.8.
    # Boston: 75 - 10 + 10 + 0.44 * 20 = 83.8. Both teams share the average, 79.8.
    assert lakers["offensive_rating"] == boston["defensive_rating"] == 125.3
    assert lakers["defensive_rating"] == boston["offensive_rating"] == 112.8
    assert (lakers["net_rating"], boston["net_rating"]) == (12.5, -12.5)


@pytest.mark.asyncio
async def test_starters_and_bench_are_added_up_only_for_five_marked_starters(one_game):
    data = (await one_game.get(f"boxscores/{GAME}"))["data"]
    starters, bench = data["starter_bench"]  # Nothing for Boston, which has only four.
    assert [(row["team_id"], row["label"]) for row in (starters, bench)] == [
        (LAL, "Starters"),
        (LAL, "Bench"),
    ]
    assert (starters["minutes"], bench["minutes"]) == ("152:30", "40:30")
    assert (starters["points"], bench["points"]) == (55, 14)
    assert (starters["rebounds"], bench["turnovers"]) == (25, 2)
    assert (starters["field_goal_pct"], bench["field_goal_pct"]) == (0.5, 0.3)
    assert (starters["three_point_pct"], bench["three_point_pct"]) == (0.333, 0.0)


@pytest.mark.asyncio
async def test_recent_slates_list_who_did_not_play(one_game):
    slate = (await one_game.get("slates/recent"))["data"]["slates"][0]
    assert slate["date"] == "2012-11-01"
    (game,) = slate["games"]
    assert (game["home"], game["homeScore"], game["away"]) == ("Lakers", 100, "Celtics")
    assert [player["name"] for player in game["didNotPlay"]] == ["Box Player 12"]
    assert len(game["players"]) == 12


@pytest.mark.asyncio
async def test_a_club_is_found_by_the_abbreviation_it_used_that_season(api):
    games = (await api.get("games", season="2003-04", team_abbr="sea"))["data"]
    assert {row["game_id"] for row in games} == {"0020300010", "0020300020", "0040300101"}
    assert (await api.get("games", season="2010-11", team_abbr="SEA"))["data"] == []


@pytest.mark.asyncio
async def test_a_debut_is_not_claimed_for_the_first_season_on_record(api):
    first, later = [(await api.get(f"players/{key}/info"))["data"] for key in (203, 202)]
    assert (first["from_year"], first["to_year"]) == (None, 1946)
    assert (later["from_year"], later["to_year"]) == (1961, 1961)


@pytest.mark.asyncio
async def test_other_player_measures_come_from_stored_snapshots(api):
    payload = [
        {
            "player_id": number,
            "player_name": f"Player {number}",
            "team_id": LAL if number % 2 else BOS,
            "team_abbreviation": "LAL" if number % 2 else "BOS",
            "points": 10,
        }
        for number in range(1, 6)
    ]
    options = {"season": "1998-99", "measure": "Usage"}
    recorded = []
    original = api.cache.get

    async def record(key):
        recorded.append(key)
        return await original(key)

    api.cache.get = record
    assert (await api.get("players/stats", **options))["data"] == []
    key = next(key for key in recorded if "Usage" in key)
    api.cache._data.clear()
    await store_api_snapshot(api.database, key, payload)
    page = await api.get("players/stats", **options, page=2, page_size=2)
    assert [row["player_id"] for row in page["data"]] == [3, 4]
    assert page["meta"]["pagination"]["total"] == 5
    boston = await api.get("players/stats", **options, team_id=BOS)
    assert [row["player_id"] for row in boston["data"]] == [2, 4]


@pytest.mark.asyncio
async def test_only_an_administrator_can_skip_the_cache(api):
    async def reads(headers):
        calls = []
        original = api.database.fetch

        async def record(*args):
            calls.append(args)
            return await original(*args)

        api.database.fetch = record
        await api.get(f"teams/{LAL}/details", headers=headers, nocache=True)
        api.database.fetch = original
        return len(calls)

    assert await reads(None) == 1
    assert await reads(None) == await reads({"x-admin-key": "wrong"}) == 0
    assert await reads({"x-admin-key": "admin"}) == 1


def test_scores_are_kept_longer_once_the_day_is_over():
    today = nba_today()
    ages = [_scoreboard_ttl(today - timedelta(days=days)) for days in (0, 1, 2, 9000)]
    assert ages == [
        TTLS.scoreboard_live,
        TTLS.scoreboard_recent,
        TTLS.scoreboard_final,
        TTLS.scoreboard_final,
    ]
    assert ages[0] < ages[1] < ages[2]
