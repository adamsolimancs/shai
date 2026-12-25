"""Development with live calls on: a route asks the NBA client only for what is not stored."""

from __future__ import annotations

from datetime import date

import pytest

from app.schemas import (
    CacheMeta,
    Game,
    LeagueLeaderRow,
    LeagueStanding,
    PaginationMeta,
    Player,
    PlayerAward,
    PlayerBio,
    PlayerCareerStatsRow,
    PlayerInfo,
    PlayerStatsRow,
    ShotLocation,
    Team,
    TeamDetail,
    TeamSeasonHistoryRow,
    TeamStatsRow,
)
from app.services.store import fetch_observed_api_snapshot
from app.serving_cache import player_shots_key, team_stats_key

UNSTORED = "1999-00"
PAGE = PaginationMeta(page=1, page_size=50, total=1)


def _team_row(team_id):
    return TeamStatsRow(
        team_id=team_id,
        team_abbreviation="NEW",
        team_name="New Team",
        games_played=1,
        wins=1,
        losses=0,
        win_pct=1,
        points=100,
        field_goal_pct=0.5,
        rebounds=40,
        assists=20,
    )


def _game(day):
    return Game(
        game_id=f"00299{day:05d}",
        date=date(1999, 11, day),
        home_team_id=1,
        home_team_name="Home",
        away_team_id=2,
        away_team_name="Away",
        season=UNSTORED,
    )


SHOT = ShotLocation(
    game_id="0029900001",
    x=1,
    y=2,
    shot_made=True,
    period=1,
    minutes_remaining=1,
    seconds_remaining=1,
)
LEADER = LeagueLeaderRow(
    player_id=9, rank=1, player_name="New", games_played=1, stat_value=30, stat_category="PTS"
)
STANDING = LeagueStanding(team_id=1, team_name="Team", team_city="New", wins=1, losses=0, win_pct=1)
DETAIL = TeamDetail(
    team_id=9,
    championships=[],
    conference_titles=[],
    division_titles=[],
    hall_of_famers=[],
    retired_numbers=[],
    social_sites={},
)
HISTORY = TeamSeasonHistoryRow(
    team_id=9, season=UNSTORED, games_played=1, wins=1, losses=0, win_pct=1
)
CAREER = PlayerCareerStatsRow(season_id=UNSTORED, team_id=1, games_played=1, points=9)
PLAYER = Player(id=9, first_name="New", last_name="Person", full_name="New Person")
STATS_ROW = PlayerStatsRow(
    player_id=9, player_name="New Person", team_id=1, team_abbreviation="NEW", points=9
)
TEAM = Team(id=9, abbreviation="NEW", city="New", name="Team")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("path", "method", "answer", "first"),
    [
        (
            f"league_standings?season={UNSTORED}",
            "get_league_standings",
            [STANDING],
            {"team_city": "New"},
        ),
        ("players/9/career", "get_player_career_stats", [CAREER], {"points": 9}),
        (
            "players/9/awards",
            "get_player_awards",
            [PlayerAward(season=UNSTORED, description="Award")],
            {"description": "Award"},
        ),
        ("players/9/bio", "get_player_bio", PlayerBio(country="Spain"), {"country": "Spain"}),
        (
            "players/9/info",
            "get_player_info",
            PlayerInfo(player_id=9, display_name="New Person"),
            {"display_name": "New Person"},
        ),
        ("teams/9/details", "get_team_details", DETAIL, {"team_id": 9}),
        ("teams/9/history", "get_team_history", [HISTORY], {"season": UNSTORED}),
        (f"league/leaders?season={UNSTORED}", "get_league_leaders", [LEADER], {"stat_value": 30}),
        (
            f"players/stats?season={UNSTORED}",
            "get_player_stats",
            ([STATS_ROW], CacheMeta(hit=False), PAGE),
            {"player_name": "New Person"},
        ),
        (
            "players?season=1999-00&search=nobody-stored",
            "get_players",
            ([PLAYER], CacheMeta(hit=False), PAGE),
            {"full_name": "New Person"},
        ),
    ],
)
async def test_missing_data_comes_from_the_live_client(dev_api, path, method, answer, first):
    dev_api.live.answers[method] = answer
    data = (await dev_api.get(path))["data"]
    row = data[0] if isinstance(data, list) else data
    assert {key: row[key] for key in first} == first
    assert [call[0] for call in dev_api.live.calls] == [method]


@pytest.mark.asyncio
@pytest.mark.parametrize("dev_api", ["empty database"], indirect=True)
async def test_stored_data_never_asks_the_live_client(dev_api):
    for path in (
        "teams?season=2003-04",
        "players?season=2003-04",
        "games?season=2003-04",
        "games?season=2003-04&date_from=2003-11-01&date_to=2003-11-01",
        "league_standings?season=2003-04",
        "players/977/career",
        "players/2544/awards",
        "teams/1610612747/details",
        "league/leaders?season=2003-04",
        "teams/stats?season=2003-04",
    ):
        assert (await dev_api.get(path))["data"], path
    assert dev_api.live.calls == []


@pytest.mark.asyncio
@pytest.mark.parametrize("dev_api", ["broken database", "no database"], indirect=True)
async def test_teams_come_from_the_live_client_without_a_database(dev_api):
    dev_api.live.answers["get_teams"] = [TEAM]
    data = (await dev_api.get(f"teams?season={UNSTORED}"))["data"]
    assert [team["abbreviation"] for team in data] == ["NEW"]


@pytest.mark.asyncio
async def test_live_games_are_sorted_and_cut_into_pages(dev_api):
    dev_api.live.answers["get_games"] = [_game(3), _game(1), _game(2)]
    newest = await dev_api.get("games", season=UNSTORED, page_size=2)
    assert [row["date"] for row in newest["data"]] == ["1999-11-03", "1999-11-02"]
    pagination = newest["meta"]["pagination"]
    assert (pagination["total"], pagination["next"]) == (3, 2)
    assert "page=2" in pagination["next_url"]
    oldest = await dev_api.get("games", season=UNSTORED, order="asc", page=2, page_size=2)
    assert [row["date"] for row in oldest["data"]] == ["1999-11-03"]


@pytest.mark.asyncio
@pytest.mark.parametrize("dev_api", ["empty database"], indirect=True)
async def test_live_answers_without_a_table_are_kept_for_next_time(dev_api):
    dev_api.live.answers["get_shots"] = [SHOT]
    dev_api.live.answers["get_team_stats"] = [_team_row(1610612747), _team_row(1610612738)]
    shots = f"players/9/shots?season={UNSTORED}&date_from=1999-11-01&date_to=1999-11-30"
    assert (await dev_api.get(shots))["data"][0]["x"] == 1
    one_team = f"teams/1610612738/stats?season={UNSTORED}&measure=FourFactors"
    assert [row["team_id"] for row in (await dev_api.get(one_team))["data"]] == [1610612738]
    assert len(dev_api.live.calls) == 2

    season_key = team_stats_key(UNSTORED, "FourFactors", "PerGame")
    stored = await fetch_observed_api_snapshot(dev_api.database, season_key)
    assert {row["team_id"] for row in stored.data} == {1610612747, 1610612738}
    # A new visitor's request finds both in the database.
    dev_api.cache._data.clear()
    assert (await dev_api.get(shots))["data"][0]["x"] == 1
    assert len((await dev_api.get(one_team))["data"]) == 1
    assert len(dev_api.live.calls) == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("dev_api", ["empty database"], indirect=True)
async def test_a_snapshot_that_cannot_be_saved_still_reaches_the_visitor(dev_api):
    async def broken(*_args, **_kwargs):
        raise OSError("read-only")

    dev_api.database.upsert = broken
    dev_api.live.answers["get_shots"] = [SHOT]
    body = await dev_api.get("players/10/shots", season=UNSTORED)
    assert body["data"][0]["shot_made"] is True


def test_shot_charts_for_different_dates_do_not_share_a_key():
    from app.config import Settings

    settings = Settings(_env_file=None)
    whole = player_shots_key(settings, 9, UNSTORED, None, None, None)
    month = player_shots_key(settings, 9, UNSTORED, None, "1999-11-01", "1999-11-30")
    assert whole != month
