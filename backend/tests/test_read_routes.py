"""Every read route in production mode, answered by PostgreSQL alone.

The NBA client raises on use, so a route that still needs a live call fails here.
"""

from __future__ import annotations

from datetime import timedelta
from types import SimpleNamespace

import httpx
import pytest
import pytest_asyncio

from app.auth import require_api_key
from app.cache import InMemoryCacheBackend
from app.config import Settings
from app.database import DatabaseClient
from app.dependencies import (
    get_cache_backend,
    get_database_client,
    get_nba_client,
    get_rate_limiter,
    get_resolver,
    get_service_rate_limiter,
    get_settings_dependency,
    get_shared_rate_limiter,
)
from app.franchises import nba_today, season_for_date
from app.main import app
from app.rate_limit import RateLimiter
from app.resolvers import NameResolver
from app.services.store import store_api_snapshot

KEY = "k" * 32
TODAY = nba_today()
SEASON = season_for_date(TODAY)
LAL, BOS, GSW, OKC = 1610612747, 1610612738, 1610612744, 1610612760


class ForbiddenClient:
    def __getattr__(self, name):
        raise AssertionError(f"route needed the live NBA client: {name}")


def _provide(value):
    return lambda: value


@pytest_asyncio.fixture
async def api(postgres_url, monkeypatch):
    settings = Settings(
        _env_file=None, environment="production", api_key=KEY, database_url=postgres_url
    )
    database = DatabaseClient(settings)
    cache = InMemoryCacheBackend(settings)
    resolver = NameResolver(cache, database, allow_upstream=False)
    await resolver.initialize()
    limiter = RateLimiter(requests_per_minute=10_000)
    monkeypatch.setattr(app.state, "redis", None, raising=False)
    for dependency, value in {
        get_settings_dependency: settings,
        get_cache_backend: cache,
        get_database_client: database,
        get_nba_client: ForbiddenClient(),
        get_resolver: resolver,
        get_rate_limiter: limiter,
        get_shared_rate_limiter: limiter,
        get_service_rate_limiter: limiter,
    }.items():
        monkeypatch.setitem(app.dependency_overrides, dependency, _provide(value))
    monkeypatch.setitem(app.dependency_overrides, require_api_key, lambda: KEY)

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:

        async def get(path, expect=200, **params):
            response = await client.get(f"/v1/{path}", params=params or None)
            assert response.status_code == expect, response.text
            return response.json()

        yield SimpleNamespace(
            get=get, cache=cache, database=database, settings=settings, resolver=resolver
        )
    await database.close()


async def _ids(api, **params):
    return [row["game_id"] for row in (await api.get("games", **params))["data"]]


# --- games -----------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_latest_games_stop_at_today_and_skip_exhibitions(api):
    body = await api.get("games", season=SEASON, page_size=6)
    assert [row["game_id"] for row in body["data"]] == ["0022600003", "0022600002", "0022600001"]
    assert body["meta"]["pagination"]["total"] == 3
    tonight, yesterday, overtime = body["data"]
    assert (tonight["home_team_score"], tonight["status"]) == (None, "Scheduled")
    assert (yesterday["home_team_score"], yesterday["status"]) == (90, "Final")
    assert overtime["status"] == "Final/OT"
    assert overtime["location"] == "Crypto.com Arena"
    assert overtime["season"] == SEASON
    assert overtime["season_type"] == "Regular Season"
    assert (overtime["home_team_abbreviation"], overtime["away_team_abbreviation"]) == (
        "LAL",
        "BOS",
    )


@pytest.mark.asyncio
async def test_upcoming_schedule_is_soonest_first_without_undecided_matchups(api):
    body = await api.get("games", season=SEASON, status="upcoming")
    assert [row["game_id"] for row in body["data"]] == ["0022600003", "0022600004", "0022600005"]
    assert body["data"][1]["home_team_score"] is None
    assert await _ids(api, season=SEASON, status="final") == ["0022600002", "0022600001"]


@pytest.mark.asyncio
async def test_games_by_date_include_future_dates_and_ignore_a_wrong_season_cache_entry(api):
    day = str(TODAY + timedelta(days=6))
    # A mismatched season must not leave an empty slate in the shared per-date cache entry.
    assert await _ids(api, season="2003-04", date_from=day, date_to=day) == []
    assert await _ids(api, season=SEASON, date_from=day, date_to=day) == ["0022600004"]
    span = {"date_from": str(TODAY), "date_to": day}
    assert await _ids(api, season=SEASON, **span) == ["0022600004", "0022600003"]
    assert await _ids(api, season=SEASON, order="asc", **span) == ["0022600003", "0022600004"]


@pytest.mark.asyncio
async def test_games_filter_by_team_season_and_page(api):
    assert await _ids(api, season=SEASON, team_id=BOS) == ["0022600002", "0022600001"]
    assert await _ids(api, season=SEASON, team_abbr="gsw") == ["0022600003"]
    assert await _ids(api, season=SEASON, team_abbr="XXX") == []
    page = await api.get("games", season=SEASON, page=2, page_size=2)
    assert [row["game_id"] for row in page["data"]] == ["0022600001"]
    assert page["meta"]["pagination"]["prev"] == 1
    beyond = await api.get("games", season=SEASON, page=9, page_size=2)
    assert beyond["data"] == []
    assert beyond["meta"]["pagination"]["total"] == 3
    await api.get("games", expect=422, season="banana")


@pytest.mark.asyncio
async def test_historical_games_use_the_franchise_identity_of_that_season(api):
    rows = (await api.get("games", season="2003-04"))["data"]
    assert [row["season_type"] for row in rows] == ["Playoffs", "Regular Season", "Regular Season"]
    assert rows[0]["away_team_abbreviation"] == "SEA"
    assert rows[0]["season"] == "2003-04"


@pytest.mark.asyncio
async def test_per_team_games_come_from_the_database(api):
    rows = (await api.get("games", season="2003-04", per_team=True, team_id=OKC))["data"]
    assert [(row["matchup"], row["result"], row["points"]) for row in rows] == [
        ("SEA @ LAL", "L", 95.0),
        ("SEA @ LAL", "L", 100.0),
        ("SEA vs. LAL", "W", 100.0),
    ]
    both = (await api.get("games", season=SEASON, per_team=True))["data"]
    assert len(both) == 6
    assert next(row for row in both if row["game_id"] == "0022600003")["points"] is None


# --- players ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_player_list_includes_history_and_ignores_accents(api):
    body = await api.get("players", season=SEASON, page_size=3)
    assert body["meta"]["pagination"]["total"] == 12
    assert [row["full_name"] for row in body["data"]] == [
        "Gary Payton",
        "Kobe Bryant",
        "LeBron James",
    ]
    found = (await api.get("players", season=SEASON, search="jokic"))["data"]
    assert [row["id"] for row in found] == [203999]
    active = await api.get("players", season=SEASON, active=False)
    assert active["meta"]["pagination"]["total"] == 9
    assert (await api.get("players", season=SEASON, search="%"))["data"] == []


@pytest.mark.asyncio
async def test_a_search_is_never_served_as_the_full_player_list(api):
    async def total(**params):
        body = await api.get("players", season=SEASON, **params)
        return body["meta"]["pagination"]["total"]

    # Same cache throughout, in both orders.
    assert await total(search="all") == 1  # Ray Allen
    assert await total() == 12
    assert await total(search="all") == 1
    assert await total(search=" ") == 12
    for text in ("all:1x50", "a:b", "%", "100%", "%3A", "\0"):
        assert await total(search=text) == (12 if text == "\0" else 0), text
    assert await total(active=False, search="payton") == 1


@pytest.mark.asyncio
async def test_caller_values_are_bounded_before_the_cache_and_the_database(api):
    stored, queries = [], []
    cache_set, fetch = api.cache.set, api.database.fetch

    async def record_set(key, *args, **kwargs):
        stored.append(key)
        return await cache_set(key, *args, **kwargs)

    async def record_fetch(query, *args):
        queries.append(query)
        return await fetch(query, *args)

    api.cache.set, api.database.fetch = record_set, record_fetch
    huge = "9" * 4000
    rejected = {
        "players": [{"search": "x" * 81}, {"search": "\ufdfa" * 80}, {"page": huge}],
        "league_standings": [{"league_id": "00:x"}, {"season_type": "all"}],
        "games": [{"team_id": huge}, {"team_abbr": "L\0L"}, {"page": huge}],
        "players/stats": [{"team_id": huge}, {"page": huge}],
        "league/leaders": [{"season_type": "x:y"}, {"stat_category": "PTS:5"}],
        "teams/stats": [{"team_id": huge}, {"measure": "Base:x"}],
        f"players/{huge}/gamelog": [{}],
        "players/1/shots": [{"team_id": huge}, {"date_from": "all"}],
    }
    for path, queries_params in rejected.items():
        for params in queries_params:
            await api.get(path, expect=422, **{"season": SEASON, **params})
    for path in ("info", "bio", "awards", "career"):
        await api.get(f"players/{huge}/{path}", expect=422)
    for path in ("details", "history"):
        await api.get(f"teams/{huge}/{path}", expect=422)
    await api.get("teams", expect=422, season=f"{SEASON}\n")
    # Text after a real ID could otherwise name the box score's own cache metadata.
    for game_id in ("0022600001:observation:v1", "0022600001:stale", "0022600001:", huge):
        await api.get(f"boxscores/{game_id}", expect=404)
    assert (stored, queries) == ([], [])


@pytest.mark.asyncio
async def test_search_suggestions_match_names_typed_without_accents(api):
    data = (await api.get("search/suggestions", q="jokic"))["data"]
    assert [(row["id"], row["name"]) for row in data] == [(203999, "Nikola Jokić")]


@pytest.mark.asyncio
async def test_players_who_share_a_name_all_resolve_by_id(api):
    for player_id in (200766, 201173):
        data = (await api.get("resolve", player=str(player_id)))["data"]
        assert data["player"]["id"] == player_id
    assert (await api.get("resolve", player="nikola jokic"))["data"]["player"]["id"] == 203999
    assert (await api.get("resolve", player="999999999"))["data"]["player"] is None


@pytest.mark.asyncio
async def test_resolver_finds_a_player_added_after_startup(api):
    await api.database.upsert(
        "players", [{"player_id": "1649999", "full_name": "New Rookie"}], on_conflict="player_id"
    )
    try:
        data = (await api.get("resolve", player="1649999"))["data"]
        assert data["player"]["name"] == "New Rookie"
    finally:
        await api.database.fetch("DELETE FROM {schema}.players WHERE player_id = $1", "1649999")


@pytest.mark.asyncio
async def test_lookups_do_not_depend_on_the_preloaded_player_list(api):
    api.resolver.players, api.resolver.players_by_id, api.resolver.teams = {}, {}, {}
    queries = []
    fetch = api.database.fetch

    async def record(query, *args):
        rows = await fetch(query, *args)
        queries.append(len(rows))
        return rows

    api.database.fetch = record
    found = (await api.get("resolve", player="lebron jmes", team="lakers"))["data"]
    assert (found["player"]["id"], found["team"]["abbreviation"]) == (2544, "LAL")
    assert found["player"]["confidence"] < 1
    # Unknown names are answered by the database, with no rows loaded to decide it.
    queries.clear()
    unknown = (await api.get("resolve", player="zzyzx qwerty", team="nowhere"))["data"]
    assert unknown == {"player": None, "team": None}
    assert (await api.get("search/suggestions", q="zzyzx"))["data"] == []
    assert queries == [0, 0, 0]
    await api.get("resolve", expect=422, player="x" * 500)


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["resolve?player=lebron%20james", "search/suggestions?q=lebron"])
async def test_lookup_without_any_player_source_is_unavailable_not_unknown(api, path):
    async def broken(*_args, **_kwargs):
        raise OSError("connection refused")

    api.database.fetch = broken
    assert (await api.get(path))["data"]  # The loaded list still answers during an outage.
    api.resolver.players, api.resolver.players_by_id, api.resolver.teams = {}, {}, {}
    body = await api.get(path, expect=503)
    assert body["error"]["retryable"] is True


@pytest.mark.asyncio
async def test_career_returns_season_totals_with_per_game_values(api):
    rows = (await api.get("players/2544/career"))["data"]
    assert [row["season_id"] for row in rows] == [SEASON, "2003-04"]
    current, rookie = rows
    # Consumers divide by games played, as they do with NBA Stats career totals.
    assert current["points"] == 754
    assert round(current["points"] / current["games_played"], 1) == 35.9
    assert current["points_per_game"] == 35.9
    assert rookie["player_age"] == 19
    assert rookie["team_abbreviation"] == "LAL"
    playoffs = (await api.get("players/977/career", season_type="playoffs"))["data"]
    assert [(row["season_id"], row["points"]) for row in playoffs] == [("2003-04", 539.0)]


@pytest.mark.asyncio
async def test_career_uses_the_league_totals_and_age(api):
    (season,) = (await api.get("players/200/career"))["data"]
    assert (season["rebounds"], season["player_age"]) == (10, 27)
    totals = (await api.get("players/stats", season="2010-11", per_mode="Totals"))["data"]
    assert totals[0]["rebounds"] == 10


@pytest.mark.asyncio
async def test_career_covers_seasons_without_box_scores(api):
    (season,) = (await api.get("players/202/career"))["data"]
    # 50.4 a game over 80 games would round to 4,032 points.
    assert (season["season_id"], season["points"], season["minutes"]) == ("1961-62", 4029, 3882)
    assert season["points_per_game"] == 50.4
    assert season["games_started"] is None  # Unknown, which is not the same as none.
    assert (season["steals"], season["steals_per_game"], season["team_abbreviation"]) == (
        None,
        None,
        None,
    )


@pytest.mark.asyncio
async def test_statistics_the_league_did_not_record_stay_empty(api):
    (season,) = (await api.get("players/203/career"))["data"]
    assert (season["points"], season["minutes"], season["rebounds"]) == (1389, None, None)
    for per_mode in ("PerGame", "Totals"):
        rows = (await api.get("players/stats", season="1946-47", per_mode=per_mode))["data"]
        assert [(row["player_id"], row["rebounds"], row["minutes"]) for row in rows] == [
            (203, None, None)
        ]


@pytest.mark.asyncio
async def test_recent_slates_compare_players_with_their_average_before_that_day(api):
    data = (await api.get("slates/recent"))["data"]
    # Newer games in the seed have no player lines yet, so they are not offered.
    assert [slate["date"] for slate in data["slates"]] == ["2010-11-05", "2010-11-03", "2010-11-01"]
    (game,) = data["slates"][0]["games"]
    assert (game["away"], game["awayScore"], game["home"], game["homeScore"]) == (
        "Lakers",
        90,
        "Celtics",
        100,
    )
    (line,) = game["players"]
    assert (line["name"], line["team"], line["minutes"], line["points"]) == (
        "Zed Exact",
        "LAL",
        31,
        11,
    )
    assert (line["previousGames"], line["previousPoints"]) == (2, 20)
    (opener,) = data["slates"][2]["games"][0]["players"]
    assert (opener["previousGames"], opener["previousPoints"]) == (0, None)
    assert opener["minutes"] == 30  # 30:30 played


@pytest.mark.asyncio
async def test_totals_are_exact_when_every_game_has_a_box_score(api):
    # Three games of 10, 10, and 11 points: the stored 10.3 average stands for 31 points,
    # and 1.7 assists for 5. Minutes are 30:30 + 30:30 + 31:00.
    career = (await api.get("players/200/career"))["data"]
    assert (career[0]["points"], career[0]["assists"], career[0]["minutes"]) == (31, 5, 92)
    query = {"season": "2010-11", "per_mode": "Totals"}
    stats = (await api.get("players/stats", **query))["data"]
    assert [(row["player_id"], row["points"]) for row in stats] == [(200, 31), (201, 30)]
    leaders = (await api.get("league/leaders", stat_category="PTS", **query))["data"]
    assert [(row["player_id"], row["rank"], row["stat_value"]) for row in leaders] == [
        (200, 1, 31),
        (201, 2, 30),
    ]
    assert (leaders[0]["turnovers"], leaders[1]["turnovers"]) == (4, None)


@pytest.mark.asyncio
async def test_gamelog_separates_season_types_and_skips_games_not_played(api):
    regular = (await api.get("players/977/gamelog", season="2003-04"))["data"]
    assert [row["game_id"] for row in regular] == ["0020300020", "0020300010"]
    win, loss = regular
    assert (win["matchup"], win["result"], win["points"]) == ("LAL vs. SEA", "W", 40.0)
    assert (win["team_score"], win["opponent_score"]) == (120, 100)
    assert (loss["matchup"], loss["is_home"]) == ("LAL @ SEA", False)
    assert (loss["opponent_abbreviation"], loss["result"]) == ("SEA", "L")
    assert loss["free_throws_attempted"] == 6
    playoffs = (await api.get("players/977/gamelog", season="2003-04", season_type="Playoffs"))[
        "data"
    ]
    assert [row["game_id"] for row in playoffs] == ["0040300101"]
    # Payton did not play on Nov 1; on Dec 1 he played seconds that round to zero minutes.
    payton = (await api.get("players/56/gamelog", season="2003-04"))["data"]
    assert [row["game_id"] for row in payton] == ["0020300020"]
    november = {"date_from": "2003-11-01", "date_to": "2003-11-30"}
    rows = (await api.get("players/951/gamelog", season="2003-04", **november))["data"]
    assert [(row["game_id"], row["minutes"]) for row in rows] == [("0020300010", 40.5)]


@pytest.mark.asyncio
async def test_player_stats_page_from_the_database(api):
    body = await api.get("players/stats", season="2003-04", page_size=2)
    assert body["meta"]["pagination"]["total"] == 4
    assert [row["player_name"] for row in body["data"]] == ["Gary Payton", "Ray Allen"]
    kobe = (await api.get("players/stats", season="2003-04", page=2, page_size=2))["data"][0]
    assert (kobe["points"], kobe["games_played"], kobe["steals"]) == (24.0, 65, 1.7)
    assert kobe["field_goal_pct"] == 0.438
    totals = (await api.get("players/stats", season="2003-04", per_mode="Totals"))["data"]
    assert next(row for row in totals if row["player_id"] == 977)["points"] == 1560
    lakers = await api.get("players/stats", season="2003-04", team_id=LAL)
    assert lakers["meta"]["pagination"]["total"] == 3


@pytest.mark.asyncio
async def test_player_info_bio_and_awards(api):
    info = (await api.get("players/2544/info"))["data"]
    assert info["position"] == "F"
    assert info["age"] >= 41  # From the birth date, not the stale stored value.
    assert (info["team_name"], info["team_abbreviation"]) == ("Lakers", "LAL")
    assert (info["from_year"], info["to_year"]) == (2003, int(SEASON[:4]))
    # No player_info row: identity still comes from the player directory.
    kobe = (await api.get("players/977/info"))["data"]
    assert (kobe["display_name"], kobe["last_name"]) == ("Kobe Bryant", "Bryant")
    assert (kobe["country"], kobe["roster_status"]) == ("USA", "Inactive")
    assert (await api.get("players/1/info"))["data"] is None
    bio = (await api.get("players/977/bio"))["data"]
    assert (bio["height"], bio["weight"], bio["draft_pick"]) == ("6-6", 212, "13")
    awards = (await api.get("players/2544/awards"))["data"]
    assert [row["season"] for row in awards] == ["2011-12", "2003-04"]


# --- leaders ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_leaders_are_derived_with_a_minimum_games_rule(api):
    body = await api.get("league/leaders", season="2003-04", stat_category="PTS", limit=2)
    # Payton averages 40 in five games. Allen misses 58 games but clears 1,400 points.
    assert [(row["rank"], row["player_name"], row["stat_value"]) for row in body["data"]] == [
        (1, "Ray Allen", 25.5),
        (2, "Kobe Bryant", 24.0),
    ]
    assert "70%" in body["meta"]["note"]
    rebounds = (await api.get("league/leaders", season="2003-04", stat_category="REB"))["data"]
    assert {row["player_id"] for row in rebounds} == {977, 2544}
    assert [row["rank"] for row in rebounds] == [1, 1]
    totals = await api.get(
        "league/leaders", season="2003-04", stat_category="PTS", per_mode="Totals"
    )
    assert totals["data"][0]["player_id"] == 2544


@pytest.mark.asyncio
async def test_leaders_for_box_score_only_categories(api):
    turnovers = (
        await api.get(
            "league/leaders", season="2003-04", season_type="Playoffs", stat_category="TOV"
        )
    )["data"]
    assert [(row["player_id"], row["stat_value"]) for row in turnovers] == [(977, 4.0)]
    shooting = (
        await api.get(
            "league/leaders", season="2003-04", season_type="Playoffs", stat_category="FG_PCT"
        )
    )["data"]
    assert [(row["player_id"], row["stat_value"]) for row in shooting] == [(977, 0.5)]


@pytest.mark.asyncio
async def test_stored_leader_rows_win_over_derived_ones(api):
    row = {
        "season": "2003-04",
        "stat_category": "AST",
        "rank": 1,
        "player_id": "56",
        "player_name": "Gary Payton",
        "stat_value": 9.9,
        "games_played": 82,
    }
    await api.database.upsert(
        "league_leader_rows",
        [{**row, "season_type": "Regular Season", "per_mode": "PerGame"}],
        on_conflict="season,season_type,per_mode,stat_category,rank,player_id",
    )
    try:
        body = await api.get("league/leaders", season="2003-04", stat_category="AST")
        assert [item["stat_value"] for item in body["data"]] == [9.9]
        assert body["meta"]["note"] is None
    finally:
        await api.database.fetch("DELETE FROM {schema}.league_leader_rows WHERE rank >= $1", 0)


# --- teams -----------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_team_stats_are_derived_from_box_scores(api):
    rows = (await api.get("teams/stats", season="2003-04"))["data"]
    assert [row["team_abbreviation"] for row in rows] == ["LAL", "SEA"]
    lakers, seattle = rows
    assert seattle["team_name"] == "Seattle SuperSonics"
    assert (lakers["games_played"], lakers["wins"], lakers["losses"]) == (2, 1, 1)
    assert (lakers["points"], lakers["points_allowed"], lakers["plus_minus"]) == (105, 100, 5)
    assert lakers["field_goal_pct"] == pytest.approx(27 / 55, abs=0.0005)
    assert (lakers["rebounds"], lakers["assists"]) == (7, 6)
    # Published for the same two games, and added up from player lines otherwise.
    assert (lakers["turnovers"], seattle["turnovers"]) == (14.5, 2)
    assert lakers["offensive_rating"] == 105.5
    one = (await api.get(f"teams/{LAL}/stats", season="2003-04", per_mode="Totals"))["data"]
    assert [(row["team_id"], row["points"], row["turnovers"]) for row in one] == [(LAL, 210, 29)]


@pytest.mark.asyncio
async def test_team_stats_use_the_stored_snapshot_when_a_season_has_no_box_scores(api):
    payload = [
        {
            "team_id": LAL,
            "team_abbreviation": "LAL",
            "team_name": "Los Angeles Lakers",
            "games_played": 82,
            "wins": 67,
            "losses": 15,
            "win_pct": 0.817,
            "points": 100.8,
            "field_goal_pct": 0.459,
            "rebounds": 47.0,
            "assists": 23.4,
        }
    ]
    await store_api_snapshot(api.database, "team_stats:1999-00:Base:PerGame", payload)
    rows = (await api.get("teams/stats", season="1999-00"))["data"]
    assert [row["points"] for row in rows] == [100.8]


@pytest.mark.asyncio
async def test_standings_details_and_history(api):
    standings = (await api.get("league_standings", season="2003-04"))["data"]
    assert [(row["team_abbreviation"], row["team_name"]) for row in standings] == [
        ("LAL", "Lakers"),
        ("SEA", "SuperSonics"),
    ]
    details = (await api.get(f"teams/{LAL}/details"))["data"]
    assert details["championships"] == ["2010", "2020"]
    assert details["year_founded"] == 1948
    await api.get("teams/1/details", expect=404)
    # The running season is not in team_season_history yet, so standings supply it.
    history = (await api.get(f"teams/{LAL}/history", limit=8))["data"]
    assert [(row["season"], row["wins"]) for row in history] == [(SEASON, 2), ("2003-04", 56)]
    assert history[1]["finals_result"] == "FINALS APPEARANCE"
    seattle = (await api.get(f"teams/{OKC}/history"))["data"]
    assert [(row["season"], row["team_name"]) for row in seattle] == [("2003-04", "SuperSonics")]


@pytest.mark.asyncio
async def test_meta_lists_only_seasons_with_data(api):
    data = (await api.get("meta"))["data"]
    assert data["supported_seasons"] == ["2003-04", "2010-11", SEASON]
    assert data["current_season"] == SEASON


@pytest.mark.asyncio
async def test_boxscore_serves_starter_and_bench_totals(api):
    data = (await api.get("boxscores/0022600001"))["data"]
    assert data["home_team"]["score"] == 110
    await api.get("boxscores/0029900001", expect=404)


# --- failure behaviour -----------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "path",
    [
        f"teams?season={SEASON}",
        f"games?season={SEASON}",
        f"league_standings?season={SEASON}",
        f"players?season={SEASON}",
        f"players/stats?season={SEASON}",
        "players/2544/career",
        f"players/2544/gamelog?season={SEASON}",
        "players/2544/awards",
        "players/2544/info",
        "players/2544/bio",
        f"league/leaders?season={SEASON}",
        f"teams/stats?season={SEASON}",
        f"teams/{LAL}/details",
        f"teams/{LAL}/history",
    ],
)
async def test_database_failure_is_an_error_not_an_empty_result(api, path):
    async def broken(*_args, **_kwargs):
        raise OSError("connection refused")

    api.database.fetch = broken
    await api.get(path, expect=503)


@pytest.mark.asyncio
async def test_empty_results_are_cached_briefly(api):
    key_ttls = {}
    original = api.cache.set

    async def record(key, value, ttl):
        key_ttls[key] = ttl
        await original(key, value, ttl)

    api.cache.set = record
    await api.get("players/1/awards")
    await api.get("players/2544/awards")
    empty, filled = (ttl for key, ttl in key_ttls.items() if ":observation:" not in key)
    assert empty <= 60 < filled
