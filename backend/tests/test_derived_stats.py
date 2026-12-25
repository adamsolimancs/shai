"""Figures worked out from box scores, on one small season that can be checked by hand."""

from __future__ import annotations

import json
from datetime import UTC, date, datetime, timedelta

import pytest
import pytest_asyncio

from app.api.routes import _scoreboard_ttl
from app.cache_helpers import observation_is_stale
from app.franchises import nba_today, season_for_date
from app.services.season_stats import leader_note
from app.services.store import _result, store_api_snapshot
from app.serving_cache import DAILY_FRESHNESS_SECONDS, TTLS, scoreboard_key, season_ttl

LAL, BOS, OKC = 1610612747, 1610612738, 1610612760
SEASON, GAME = "2012-13", "0021200001"
GAMES = {GAME: "2012-11-01", "0021200002": "2012-11-03"}  # The same teams and figures twice.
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
    "steals",
    "blocks",
)
STARTER = (4, 8, 1, 3, 2, 2, 1, 5, 3, 2, 11, 2, 1)
BENCH = (3, 10, 0, 1, 1, 5, 0, 2, 0, 1, 7, 0, 0)
OPPONENT = (6, 15, 1, 4, 3, 4, 2, 6, 2, 2, 16, 2, 3)


async def _insert(pool, table, rows):
    columns = list(rows[0])
    places = ", ".join(f"${number}" for number in range(1, len(columns) + 1))
    await pool.executemany(
        f"INSERT INTO {table} ({', '.join(columns)}) VALUES ({places})",
        [tuple(row.values()) for row in rows],
    )


def _line(game_id, number, position, team, minutes, stats):
    return {
        "game_id": game_id,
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
    """The Lakers beat Boston 100-90 twice. Only four Boston starters are marked."""
    groups = [("G", LAL, "30:30", STARTER)] * 5 + [("", LAL, "20:15", BENCH)] * 2
    groups += [("F", BOS, "40:00", OPPONENT)] * 4 + [("", BOS, "40:00", OPPONENT)]
    # The last player dressed but never entered the game.
    groups.append(("", LAL, None, (0,) * len(COLUMNS)))
    lines = [_line(game, number, *group) for game in GAMES for number, group in enumerate(groups)]
    pool = await api.database._get_pool()
    try:
        await _insert(
            pool,
            "players",
            [
                {"player_id": row["player_id"], "full_name": row["player_name"]}
                for row in lines[: len(groups)]
            ],
        )
        game = {"season": 2012, "home_team_id": LAL, "away_team_id": BOS}
        game |= {"home_team_score": 100, "away_team_score": 90}
        await _insert(
            pool, "games", [{"game_id": key, "date": day, **game} for key, day in GAMES.items()]
        )
        sides = {
            f"{side}_team": json.dumps({"team_id": team, "score": score})
            for side, team, score in (("home", LAL, 100), ("away", BOS, 90))
        }
        await _insert(
            pool, "boxscores", [{"game_id": key, "status": "Final", **sides} for key in GAMES]
        )
        await _insert(pool, "boxscore_players", lines)
        yield api
    finally:
        for table in ("boxscore_players", "boxscores", "games"):
            await pool.execute(f"DELETE FROM {table} WHERE game_id = ANY($1)", list(GAMES))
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
    # Threes: 5 of 17 and 5 of 20. Free throws: 12 of 20 and 15 of 20.
    assert (lakers["three_point_pct"], boston["three_point_pct"]) == (0.294, 0.25)
    assert (lakers["free_throw_pct"], boston["free_throw_pct"]) == (0.6, 0.75)


# Best value, how many of the twelve share it, and the totals over both games. A Boston player
# scores 16 + 6 + 2 + 2 + 3 - 2 turnovers - 9 missed shots - 1 missed free throw = 17.
@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("category", "best", "shared_by", "total"),
    [
        ("PTS", 16, 5, 32),
        ("REB", 6, 5, 12),
        ("AST", 3, 5, 6),
        ("STL", 2, 10, 4),
        ("BLK", 3, 5, 6),
        ("MIN", 40, 5, 80),
        ("TOV", 2, 10, 4),
        ("EFF", 17, 5, 34),
        ("FG_PCT", 0.5, 5, 0.5),
        ("FG3_PCT", 0.333, 5, 0.333),
        ("FT_PCT", 1.0, 5, 1.0),
    ],
)
async def test_leaders_are_worked_out_from_box_scores(one_game, category, best, shared_by, total):
    options = {"season": SEASON, "stat_category": category, "limit": 50}
    rows = (await one_game.get("league/leaders", **options))["data"]
    first = [row for row in rows if row["rank"] == 1]
    assert ({row["stat_value"] for row in first}, len(first)) == ({best}, shared_by)
    assert all(row["games_played"] == 2 for row in rows)
    totals = (await one_game.get("league/leaders", **options, per_mode="Totals"))["data"]
    assert totals[0]["stat_value"] == total


@pytest.mark.asyncio
async def test_too_few_makes_do_not_qualify_for_a_percentage(one_game):
    # Two games need 7.3 field goals, 2 threes and 3.05 free throws; the bench has 6, 0 and 2.
    for category, qualified in (("FG_PCT", 10), ("FG3_PCT", 10), ("FT_PCT", 10), ("PTS", 12)):
        options = {"season": SEASON, "stat_category": category, "limit": 50}
        rows = (await one_game.get("league/leaders", **options))["data"]
        assert len(rows) == qualified, category
    starter = next(row for row in rows if row["player_id"] == 9000)
    assert (starter["minutes"], starter["efficiency"]) == (30.5, 16)
    assert starter["team_abbreviation"] == "LAL"


@pytest.mark.asyncio
@pytest.mark.parametrize(("traded_in", "club"), [(GAME, "LAL"), ("0021200002", "BOS")])
async def test_a_traded_leader_is_listed_with_the_latest_club(one_game, traded_in, club):
    pool = await one_game.database._get_pool()
    await pool.execute(
        "UPDATE boxscore_players SET team_id = $1 WHERE player_id = '9000' AND game_id = $2",
        BOS,
        traded_in,
    )
    options = {"season": SEASON, "stat_category": "PTS", "limit": 50}
    rows = (await one_game.get("league/leaders", **options))["data"]
    player = next(row for row in rows if row["player_id"] == 9000)
    assert (player["team_abbreviation"], player["games_played"]) == (club, 2)


@pytest.mark.parametrize(
    ("category", "per_mode", "note"),
    [
        ("PTS", "PerGame", "1,400 points"),
        ("REB", "PerGame", "800 rebounds"),
        ("AST", "PerGame", "400 assists"),
        ("STL", "PerGame", "125 steals"),
        ("BLK", "PerGame", "100 blocks"),
        ("FG_PCT", "PerGame", "300 field goals made over 82 games"),
        ("FG3_PCT", "PerGame", "82 three-pointers made over 82 games"),
        ("FT_PCT", "Totals", "125 free throws made over 82 games"),
        ("TOV", "PerGame", "70% of the team's games"),
    ],
)
def test_the_note_states_the_nba_minimum(category, per_mode, note):
    assert note in leader_note(category, per_mode)
    if category == "PTS":
        assert leader_note(category, "Totals") is None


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
    assert slate["date"] == "2012-11-03"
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


@pytest.mark.asyncio
async def test_a_whole_slate_is_shared_only_under_its_own_season(api):
    day = date(2003, 11, 1)
    key = scoreboard_key(api.settings, day)
    assert (await api.get("games", season="2010-11", date_from=str(day), date_to=str(day)))[
        "data"
    ] == []
    assert await api.cache.get(key) is None
    for hit in (False, True):
        body = await api.get("games", season="2003-04", date_from=str(day), date_to=str(day))
        assert [row["game_id"] for row in body["data"]] == ["0020300010"]
        assert body["meta"]["cache"]["hit"] is hit
    assert [row["game_id"] for row in await api.cache.get(key)] == ["0020300010"]


@pytest.mark.asyncio
async def test_standings_keep_wins_losses_and_the_city_of_that_season(api):
    rows = (await api.get("league_standings", season="2003-04"))["data"]
    assert [(row["team_city"], row["wins"], row["losses"]) for row in rows] == [
        ("Los Angeles", 56, 26),
        ("Seattle", 37, 45),
    ]


@pytest.mark.asyncio
async def test_a_suggestion_names_the_players_own_club(api):
    kobe = (await api.get("search/suggestions", q="kobe"))["data"]
    lebron = (await api.get("search/suggestions", q="lebron"))["data"]
    assert [(row["id"], row["subtitle"]) for row in kobe + lebron] == [(977, None), (2544, "LAL")]
    # An exact abbreviation comes before names that only contain the letters.
    assert (await api.get("search/suggestions", q="lal"))["data"][0]["id"] == LAL


@pytest.mark.asyncio
async def test_pages_start_at_one(api):
    first = await api.get("games", season="2003-04", page=1, page_size=3)
    assert len(first["data"]) == 3
    assert first["meta"]["pagination"]["next"] is None  # Exactly one full page.
    for path in ("games", "players", "players/stats"):
        await api.get(path, season="2003-04", page=1)
        await api.get(path, expect=422, season="2003-04", page=0)


def test_a_game_without_both_scores_has_no_result():
    results = [_result(*pair) for pair in ((100, 90), (90, 100), (None, 90), (90, None), (9, 9))]
    assert results == ["W", "L", None, None, None]


def test_finished_seasons_are_kept_for_at_least_a_day():
    current = season_for_date(nba_today())
    assert (season_ttl("2003-04", 60), season_ttl("2003-04", 10**6)) == (86_400, 10**6)
    assert season_ttl(current, 60) == 60


def test_daily_data_is_called_old_after_a_day_and_a_half():
    now = datetime.now(UTC)
    for hours, stale in ((35, False), (37, True)):
        assert observation_is_stale(now - timedelta(hours=hours), DAILY_FRESHNESS_SECONDS) is stale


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


@pytest.mark.asyncio
async def test_suggestions_put_the_closest_name_first(api):
    # Longer names lose points, so only the kind of match can explain this order.
    ranked = [
        ("9101", "Qar", "false"),  # The whole name.
        ("9102", "Qarvin Zz", "true"),  # Starts the name, and still playing.
        ("9103", "Qarvin Aa", "false"),
        ("9104", "Qarvellous Longname-Surname", "false"),
        ("9105", "Al Qarks", "false"),  # Starts a later word.
        ("9106", "Oqar", "false"),  # Inside a word.
    ]
    rows = [{"player_id": key, "full_name": name, "is_active": on} for key, name, on in ranked]
    await api.database.upsert("players", rows, on_conflict="player_id")
    try:
        for limit in (1, 3, 20):  # The limit has to keep the best ones too.
            found = (await api.get("search/suggestions", q="qar", limit=limit))["data"]
            assert [row["name"] for row in found] == [name for _, name, _ in ranked][:limit]
    finally:
        await api.database.fetch(
            "DELETE FROM {schema}.players WHERE player_id = ANY($1)", [key for key, _, _ in ranked]
        )


@pytest.mark.asyncio
async def test_upcoming_games_never_include_a_day_that_has_passed(api):
    today = nba_today()
    season = season_for_date(today)
    days = {"0029900001": today - timedelta(days=1), "0029900002": today}
    pool = await api.database._get_pool()
    common = {"season": int(season[:4]), "home_team_id": LAL, "away_team_id": BOS}
    await _insert(
        pool, "games", [{"game_id": key, "date": str(day), **common} for key, day in days.items()]
    )
    try:
        options = {"season": season, "status": "upcoming", "page_size": 200}
        for start in ({}, {"date_from": str(today - timedelta(days=5))}):
            found = {row["game_id"] for row in (await api.get("games", **options, **start))["data"]}
            assert found & set(days) == {"0029900002"}
    finally:
        await pool.execute("DELETE FROM games WHERE game_id = ANY($1)", list(days))


@pytest.mark.asyncio
async def test_a_filtered_slate_is_not_shared_as_the_whole_slate(api):
    day = "2003-11-01"
    key = scoreboard_key(api.settings, date.fromisoformat(day))
    for option in (
        {"status": "final"},
        {"order": "asc"},
        {"per_team": True},
        {"team_abbr": "LAL"},
        {"team_id": LAL},
    ):
        await api.get("games", season="2003-04", date_from=day, date_to=day, **option)
        assert await api.cache.get(key) is None, option


@pytest.mark.asyncio
async def test_the_home_side_comes_first_when_a_game_is_listed_per_team(one_game):
    rows = (await one_game.get("games", season=SEASON, per_team=True, order="asc"))["data"]
    assert [(row["game_id"], row["team_id"]) for row in rows] == [
        (game, team) for game in GAMES for team in (LAL, BOS)
    ]


@pytest.mark.asyncio
async def test_standings_of_another_league_are_not_answered_with_the_nba_ones(api):
    for other in ({"league_id": "20"}, {"season_type": "Playoffs"}):
        assert (await api.get("league_standings", season="2003-04", **other))["data"] == []


@pytest.mark.asyncio
async def test_a_blank_name_finds_nobody(api):
    data = (await api.get("resolve", player="   ", team=" "))["data"]
    assert data == {"player": None, "team": None}
