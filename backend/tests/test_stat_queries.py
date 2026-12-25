"""Player seasons, single games and awards, answered by PostgreSQL."""

from __future__ import annotations

import pytest

from app.franchises import nba_today, season_for_date
from app.services.stat_queries import parse_where

LAL, BOS, OKC = 1610612747, 1610612738, 1610612760
SEASON = season_for_date(nba_today())


async def _seasons(api, **params):
    body = await api.get("stats/player-seasons", **params)
    return body["data"], body["meta"]["note"]


async def _games(api, **params):
    body = await api.get("stats/player-games", **params)
    return body["data"], body["meta"]["note"]


def _names(rows):
    return [row["player_name"] for row in rows]


@pytest.mark.asyncio
async def test_season_leaders_meet_the_leader_minimum_and_appear_once(api):
    rows, note = await _seasons(api, season="2003-04")
    # Gary Payton averaged 40 in five games. Ray Allen changed teams and has one full row.
    assert _names(rows) == ["Ray Allen", "Kobe Bryant", "LeBron James"]
    assert "70% of the games or 1,400 points per 82" in note
    allen = rows[0]
    assert (allen["games_played"], allen["points"], allen["team_id"]) == (56, 25.5, None)
    assert (allen["three_point_pct"], allen["season"]) == (0.392, "2003-04")

    rows, note = await _seasons(api, season="2003-04", min_games=1)
    assert _names(rows)[0] == "Gary Payton"
    assert note is None
    # A player's own seasons are listed whatever he played.
    rows, note = await _seasons(api, player_id=56)
    assert _names(rows) == ["Gary Payton"]
    assert "Minimum" not in note


@pytest.mark.asyncio
async def test_seasons_filter_by_what_the_page_shows(api):
    everyone = {"season": "2003-04", "min_games": 1}
    rows, note = await _seasons(api, where="points>=24,assists>=5", **everyone)
    assert _names(rows) == ["Gary Payton", "Kobe Bryant"]
    assert note.startswith("2 player seasons match.")
    # 0.438 is stored as a REAL, which is not the same number as the decimal 0.438.
    rows, _ = await _seasons(api, where="points=24,minutes>=37.6,minutes<=37.6", **everyone)
    assert _names(rows) == ["Kobe Bryant"]
    rows, _ = await _seasons(api, order="asc", **everyone)
    assert _names(rows)[0] == "LeBron James"
    rows, _ = await _seasons(api, team_id=LAL, limit=1, **everyone)
    assert _names(rows) == ["Gary Payton"]
    rows, _ = await _seasons(api, season="2003-04", season_type="playoffs")
    assert [(row["player_name"], row["season_type"]) for row in rows] == [
        ("Kobe Bryant", "Playoffs")
    ]


@pytest.mark.asyncio
async def test_percentages_need_makes_and_the_note_says_how_many(api):
    line = {"season": "1999-00", "season_type": "Regular Season", "games_played": 80}
    rows = [
        {**line, "player_id": "200", "three_point_made": 2, "three_point_pct_pg": 1.0},
        {**line, "player_id": "201", "three_point_made": 90, "three_point_pct_pg": 0.4},
    ]
    await api.database.upsert(
        "player_season_stats", rows, on_conflict="season, player_id, season_type"
    )
    try:
        rows, note = await _seasons(api, stat="three_point_pct", season="1999-00")
        assert _names(rows) == ["Zed Rounded"]
        assert "82 three-pointers made per 82" in note
        # A percentage in a filter needs the same minimum.
        rows, note = await _seasons(
            api, stat="games_played", season="1999-00", where="three_point_pct>=0.4"
        )
        assert _names(rows) == ["Zed Rounded"]
        assert "three-pointers made" in note
    finally:
        await api.database.fetch(
            "DELETE FROM {schema}.player_season_stats WHERE season = '1999-00'"
        )


@pytest.mark.asyncio
async def test_the_note_says_where_the_records_start_and_that_the_season_goes_on(api):
    _, note = await _seasons(api, stat="rebounds")
    assert "Records of rebounds start in 1961-62." in note
    assert f"{SEASON} counts the games played so far." in note
    _, note = await _seasons(api, stat="points", season_to="2003-04")
    assert "Records start in 1946-47." in note
    assert SEASON not in note
    _, note = await _seasons(api, season_from="1980-81", season_to="2003-04")
    assert "Records" not in note


@pytest.mark.asyncio
async def test_single_games_are_ranked_with_that_seasons_teams(api):
    rows, note = await _games(api)
    assert [(row["player_name"], row["points"]) for row in rows[:4]] == [
        ("Kobe Bryant", 40),
        ("Kobe Bryant", 31),
        ("Ray Allen", 30),  # The same night as the next one, so the ID breaks the tie.
        ("Kobe Bryant", 30),
    ]
    best = rows[0]
    assert (best["team_abbreviation"], best["opponent_abbreviation"]) == ("LAL", "SEA")
    assert (best["season"], best["season_type"], best["date"], best["minutes"]) == (
        "2003-04",
        "Regular Season",
        "2003-12-01",
        36.0,
    )
    assert "Box scores start in 2003-04; earlier games are missing." in note
    assert "The latest box score is from 2010-11-05." in note
    # Someone who dressed and did not play has no game to rank.
    rows, _ = await _games(api, order="asc", date_to="2003-11-01")
    assert _names(rows) == ["Ray Allen", "Kobe Bryant"]


@pytest.mark.asyncio
async def test_single_games_filter_by_player_team_opponent_date_and_stat(api):
    async def points(**params):
        return [row["points"] for row in (await _games(api, **params))[0]]

    assert await points(player_id=977, season="2003-04") == [40, 31, 30]
    assert await points(player_id=977, season_type="Playoffs") == [31]
    assert await points(team_id=OKC) == [30, 16]
    assert await points(opponent_id=OKC, where="points>0") == [40, 31, 30]
    assert await points(date_from="2003-12-01", date_to="2003-12-01", where="assists>=8") == [40]
    assert await points(stat="minutes", limit=1) == [31]
    rows, note = await _games(api, where="points>=30,rebounds>=6", limit=1)
    assert [row["points"] for row in rows] == [40]
    assert note.startswith("3 games match.")
    # Nothing is on record then, and the note is what keeps that from reading as "nobody".
    rows, note = await _games(api, season="1990-91")
    assert rows == []
    assert "Box scores start in 2003-04" in note


@pytest.mark.asyncio
async def test_awards_newest_first_with_the_team_that_explains_them(api):
    added = [
        {"player_id": "977", "season": "2003-04", "description": "NBA Champion"},
        {
            "player_id": "977",
            "season": "2003-04",
            "description": "All-NBA",
            "all_nba_team_number": 1,
        },
        {
            "player_id": "951",
            "season": "2003-04",
            "description": "All-NBA",
            "all_nba_team_number": 2,
        },
        {"player_id": "977", "season": "2008", "description": "Olympic Gold Medal"},
    ]
    for row in added:
        await api.database.upsert(
            "player_awards", [row], on_conflict="player_id, season, description"
        )
    try:
        body = await api.get("awards", award="mvp")
        assert body["data"] == [
            {
                "season": "2011-12",
                "award": "mvp",
                "player_id": 2544,
                "player_name": "LeBron James",
                "detail": None,
            }
        ]
        assert body["meta"]["note"] == "On record from 2011-12 to 2011-12."
        teams = (await api.get("awards", award="all-nba"))["data"]
        assert [(row["player_name"], row["detail"]) for row in teams] == [
            ("Kobe Bryant", "First team"),
            ("Ray Allen", "Second team"),
        ]
        champions = (await api.get("awards", award="champion", season="2003-04"))["data"]
        assert [row["detail"] for row in champions] == ["Los Angeles Lakers"]
        # A title is a whole roster, so many seasons of them take many rows.
        assert len((await api.get("awards", award="champion", limit=1000))["data"]) == 1
        everything = await api.get("awards", limit=2)
        assert [row["season"] for row in everything["data"]] == ["2011-12", "2003-04"]
        assert everything["meta"]["note"] == "Showing the 2 most recent of 5."
    finally:
        await api.database.fetch(
            "DELETE FROM {schema}.player_awards WHERE player_id IN ('977', '951')"
        )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("path", "params", "code", "says"),
    [
        ("stats/player-seasons", {"stat": "pts"}, "INVALID_STAT", "three_point_pct"),
        ("stats/player-games", {"stat": "true_shooting_pct"}, "INVALID_STAT", "minutes"),
        ("stats/player-seasons", {"where": "points"}, "INVALID_WHERE", "points>=25,rebounds>=10"),
        ("stats/player-seasons", {"where": "salary>=1"}, "INVALID_WHERE", "true_shooting_pct"),
        ("stats/player-seasons", {"where": "points>=1;drop"}, "INVALID_WHERE", ">="),
        ("stats/player-seasons", {"where": "three_point_pct>=40"}, "INVALID_WHERE", ">=0.4"),
        ("stats/player-seasons", {"season": "2016"}, "INVALID_SEASON", "2015-16"),
        ("stats/player-seasons", {"season_from": "1900-01"}, "INVALID_SEASON", "1946-47"),
        ("stats/player-games", {"season": "2090-91"}, "INVALID_SEASON", SEASON),
        (
            "stats/player-seasons",
            {"season": "2003-04", "season_to": "2004-05"},
            "INVALID_SEASON",
            "either",
        ),
        (
            "stats/player-seasons",
            {"season_from": "2004-05", "season_to": "2003-04"},
            "INVALID_RANGE",
            "season_from",
        ),
        ("stats/player-seasons", {"season_type": "PlayIn"}, "INVALID_SEASON_TYPE", "Playoffs"),
        ("stats/player-games", {"date_from": "June"}, "INVALID_DATE", "YYYY-MM-DD"),
        ("awards", {"award": "best"}, "INVALID_AWARD", "finals-mvp"),
    ],
)
async def test_a_bad_request_says_what_is_allowed(api, path, params, code, says):
    error = (await api.get(path, expect=422, **params))["error"]
    assert error["code"] == code
    assert says in error["message"]


def test_the_same_conditions_in_another_order_are_one_cache_entry():
    allowed = ("points", "rebounds")
    first = parse_where(" Points >= 25.0 , rebounds>=10,", allowed)
    assert [str(item) for item in first] == ["points>=25", "rebounds>=10"]
    assert first == parse_where("rebounds>=10,points>=25,points>=25", allowed)
    assert parse_where(None, allowed) == []
    with pytest.raises(ValueError, match="at most 8"):
        parse_where(",".join(f"points>={number}" for number in range(9)), allowed)


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["stats/player-seasons", "stats/player-games", "awards"])
async def test_an_outage_is_reported_and_an_answer_is_cached(api, path):
    first = await api.get(path)
    assert (first["meta"]["source"], first["meta"]["cache"]["hit"]) == ("db", False)

    async def broken(*_args, **_kwargs):
        raise OSError("connection refused")

    api.database.fetch = broken
    again = await api.get(path)
    assert (again["data"], again["meta"]["note"]) == (first["data"], first["meta"]["note"])
    assert again["meta"]["cache"]["hit"] is True
    error = (await api.get(path, expect=503, season="2003-04"))["error"]
    assert (error["code"], error["retryable"]) == ("DB_UNAVAILABLE", True)


@pytest.mark.asyncio
async def test_live_nba_calls_cannot_answer_these_so_empty_stays_empty(dev_api):
    broken = dev_api.database is None or dev_api.database.fetch.__name__ == "broken"
    for path in ("stats/player-games", "awards"):
        body = await dev_api.get(path, expect=503 if broken else 200, season="1980-81")
        assert body["ok"] is not broken
        assert broken or body["data"] == []
    assert dev_api.live.calls == []


@pytest.mark.asyncio
async def test_assistant_questions_are_counted_by_visitor(api):
    async def ask(visitor=None, expect=200):
        headers = {"x-shai-visitor-id": visitor} if visitor else None
        return await api.request("POST", "assistant/turns", expect, headers)

    one, two = "a" * 64, "b" * 64
    assert (await ask(one))["data"] == {"remaining_today": 29}
    for _ in range(5):
        await ask(one)
    refused = await ask(one, expect=429)
    assert refused["error"]["code"] == "ASSISTANT_VISITOR_LIMIT"
    assert (await ask(two))["data"] == {"remaining_today": 29}
    # No identity and an invalid one are the same visitor.
    assert (await ask())["data"] == {"remaining_today": 29}
    assert (await ask("not-a-digest"))["data"] == {"remaining_today": 28}
