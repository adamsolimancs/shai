import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from nba_api.stats.static import players as static_players
from nba_api.stats.static import teams as static_teams

from app.api.routes import authenticate_and_rate_limit, router
from app.dependencies import get_database_client, get_resolver
from app.franchises import previous_season
from app.nicknames import PLAYERS, TEAMS, nickname_keys
from app.services.search import fetch_search_suggestions, search_resolver_catalog
from app.utils import fold_name


class DummySupabase:
    def __init__(self, payload):
        self.payload = payload
        self.calls = []

    async def fetch(self, _query, *args):
        self.calls.append(args)
        return self.payload


class DummyResolver:
    players = {
        "lebron james": {
            "id": 2544,
            "name": "LeBron James",
            "team_id": 1610612747,
        }
    }
    teams = {
        "los angeles lakers": {
            "id": 1610612747,
            "name": "Los Angeles Lakers",
            "abbreviation": "LAL",
        },
        "lakers": {
            "id": 1610612747,
            "name": "Los Angeles Lakers",
            "abbreviation": "LAL",
        },
        "lal": {
            "id": 1610612747,
            "name": "Los Angeles Lakers",
            "abbreviation": "LAL",
        },
    }


@pytest.mark.asyncio
async def test_fetch_search_suggestions_normalizes_canonical_urls():
    supabase = DummySupabase(
        [
            {
                "type": "player",
                "id": "2544",
                "name": "LeBron James",
                "subtitle": "LAL",
                "match": "fuzzy",
            },
            {
                "type": "team",
                "id": "1610612747",
                "name": "Los Angeles Lakers",
                "subtitle": "LAL",
                "match": "fuzzy",
            },
        ]
    )

    result = await fetch_search_suggestions(supabase, query=" Lak%rs", limit=8)

    # Accents and case are folded, and wildcards typed by a visitor stay literal.
    assert supabase.calls[0][:3] == ("lak%rs", "lak\\%rs", 8)
    assert [item.url for item in result] == [
        "/players/2544",
        "/teams/los-angeles-lakers",
    ]


def test_search_resolver_catalog_deduplicates_team_aliases():
    result = search_resolver_catalog(DummyResolver(), query="la", limit=8)

    assert [(item.type, item.id) for item in result] == [
        ("team", 1610612747),
    ]
    assert result[0].url == "/teams/los-angeles-lakers"


def test_search_suggestions_endpoint_enforces_minimum_and_returns_envelope():
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[authenticate_and_rate_limit] = lambda: None
    app.dependency_overrides[get_database_client] = lambda: None
    app.dependency_overrides[get_resolver] = DummyResolver

    client = TestClient(app)
    too_short = client.get("/v1/search/suggestions", params={"q": "l"})
    response = client.get("/v1/search/suggestions", params={"q": "le", "limit": 8})

    assert too_short.status_code == 422
    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    assert body["data"][0]["id"] == 2544
    assert body["data"][0]["url"] == "/players/2544"


def test_every_nickname_belongs_to_the_named_player_or_team():
    """nba_api ships the league's own list of IDs and names, so this needs no network."""
    known = {row["id"]: fold_name(row["full_name"]) for row in static_players.get_players()}
    assert {key: fold_name(name) for key, name, _ in PLAYERS}.items() <= known.items()
    teams = {row["id"]: row["full_name"] for row in static_teams.get_teams()}
    assert {key: name for key, name, _ in TEAMS}.items() <= teams.items()
    # One nickname must not name two people.
    nicknames = [name for _, _, names in PLAYERS + TEAMS for name in names]
    assert len(nicknames) == len(set(nicknames))


def test_nicknames_match_whole_or_from_their_third_letter():
    assert nickname_keys("wemby") == (["player:1641705"], [])
    assert nickname_keys("six") == ([], ["team:1610612755"])
    assert nickname_keys("si") == ([], [])


# Seeded in the database too, to check that both searches give one order.
CROWD = [
    # player_id, name, career points, points per game last season, All-Star games
    ("9201", "Zadell Quorry", 13000, None, 0),
    ("9202", "Stefen Quorry", 25000, 25.0, 11),
    ("9203", "Zeth Quorry", 6000, 6.0, 0),
    ("9204", "Quorry Vantz", 9000, 14.0, 0),
    ("9205", "Mikel Quorryson", 15000, 20.0, 3),
    ("9206", "Ab McQuorry", 30000, 30.0, 9),
    ("9207", "Shaq O'Quorrin-Vantz", 500, None, 0),
]
# Whole words first among equally known players, and a name inside a word last.
QUORRY = ["Stefen Quorry", "Mikel Quorryson", "Quorry Vantz", "Zadell Quorry", "Zeth Quorry"]


async def _add_crowd(database):
    previous = previous_season()
    await database.upsert(
        "players",
        [{"player_id": key, "full_name": name, "is_active": "false"} for key, name, *_ in CROWD],
        on_conflict="player_id",
    )
    seasons, awards = [], []
    for key, _, points, recent, stars in CROWD:
        season = previous if recent else "1990-91"
        # Two smallint seasons, because a career does not fit in one.
        for year, share in ((season, points // 2), ("1989-90", points - points // 2)):
            seasons.append(
                {
                    "season": year,
                    "player_id": key,
                    "season_type": "Regular Season",
                    "games_played": 80,
                    "points": share,
                    "points_pg": recent or 1.0,
                }
            )
        awards += [
            {"player_id": key, "season": f"{1990 + n}-x", "description": "NBA All-Star"}
            for n in range(stars)
        ]
    await database.upsert(
        "player_season_stats", seasons, on_conflict="season, player_id, season_type"
    )
    await database.upsert("player_awards", awards, on_conflict="player_id, season, description")


async def _remove_crowd(database):
    keys = [key for key, *_ in CROWD]
    for table in ("player_awards", "player_season_stats", "players"):
        await database.fetch(f"DELETE FROM {{schema}}.{table} WHERE player_id = ANY($1)", keys)


@pytest.mark.asyncio
async def test_the_player_people_mean_comes_first_with_or_without_the_database(api):
    await _add_crowd(api.database)
    try:

        async def names(query, limit=20):
            data = (await api.get("search/suggestions", q=query, limit=limit))["data"]
            return [(row["name"], row["match"]) for row in data]

        async def check():
            found = await names("quorry")
            assert [name for name, _ in found] == [*QUORRY, "Ab McQuorry"]
            assert dict(found)["Quorry Vantz"] == "prefix"
            assert dict(found)["Stefen Quorry"] == "word"
            assert found[-1][1] == "partial"
            assert await names("quorry", limit=1) == [("Stefen Quorry", "word")]
            assert await names("Zeth Quorry") == [("Zeth Quorry", "exact")]
            # Punctuation is optional, and a hyphen separates words.
            assert await names("oquorrin") == [("Shaq O'Quorrin-Vantz", "word")]
            assert ("Shaq O'Quorrin-Vantz", "word") in await names("vantz")
            assert (await names("stefn quory"))[0] == ("Stefen Quorry", "fuzzy")
            # A real nickname of a seeded player, and of a seeded team.
            assert (await names("bron"))[0] == ("LeBron James", "nickname")
            assert await names("dubs") == [("Golden State Warriors", "nickname")]
            assert (await names("lal"))[0] == ("Los Angeles Lakers", "exact")
            assert await names("who scored the most points this season") == []
            resolved = (await api.get("resolve", player="quorry", team="the dubs"))["data"]
            assert resolved["player"]["name"] == "Stefen Quorry"
            assert resolved["team"]["abbreviation"] == "GSW"

        await check()
        body = (await api.get("resolve", player="quorry"))["data"]["player"]
        assert (body["match"], body["confidence"]) == ("word", 0.95)

        await api.resolver.refresh()

        async def broken(*_args, **_kwargs):
            raise OSError("connection refused")

        working, api.database.fetch = api.database.fetch, broken
        try:
            await check()
        finally:
            api.database.fetch = working
    finally:
        await _remove_crowd(api.database)
