import pytest

from app.cache import InMemoryCacheBackend
from app.config import Settings
from app.resolvers import NameResolver


@pytest.mark.asyncio
async def test_resolver_uses_cache(monkeypatch):
    cache = InMemoryCacheBackend(Settings())
    resolver = NameResolver(cache)
    resolver.players = {"lebron james": {"id": 2544, "name": "LeBron James"}}
    lakers = {"id": 1610612747, "name": "Los Angeles Lakers", "abbreviation": "LAL"}
    resolver.teams = {"los angeles lakers": lakers, "lakers": lakers, "lal": lakers}
    assert resolver.resolve_player("LeBron James").id == 2544
    assert resolver.resolve_team("lal").abbreviation == "LAL"
    assert resolver.resolve_team("los angeles laker").abbreviation == "LAL"
    assert resolver.resolve_team("nowhere") is None


@pytest.mark.asyncio
async def test_resolver_skips_upstream_refresh_when_disabled(monkeypatch):
    cache = InMemoryCacheBackend(
        Settings(
            _env_file=None,
            environment="production",
            api_key="a" * 32,
            database_url="postgresql://localhost/test",
        )
    )
    resolver = NameResolver(cache, supabase=object(), allow_upstream=False)

    async def fake_fetch_from_db():
        return {
            "players": {"lebron james": {"id": 2544, "name": "LeBron James"}},
            "teams": {},
        }

    def fail_fetch_latest():
        raise AssertionError("resolver should not call upstream")

    monkeypatch.setattr(resolver, "_fetch_from_db", fake_fetch_from_db)
    monkeypatch.setattr(resolver, "_fetch_latest", fail_fetch_latest)

    await resolver.refresh()

    assert resolver.resolve_player("LeBron James").id == 2544


JOKIC = {"id": 203999, "name": "Nikola Jokić", "team_id": 1610612743, "prominence": 55.5}


def _resolver(cache, database=None):
    return NameResolver(cache, database, allow_upstream=False)


@pytest.mark.asyncio
async def test_names_still_resolve_from_the_saved_list_when_the_database_is_down():
    cache = InMemoryCacheBackend(Settings(_env_file=None))
    first = _resolver(cache, _NameTables())
    await first.initialize()

    class Down:
        async def fetch(self, *_args):
            raise OSError("connection refused")

    restarted = _resolver(cache, Down())
    await restarted.initialize()
    assert restarted.last_refreshed == first.last_refreshed
    assert restarted.resolve_player("nikola jokic").id == 203999
    assert restarted.resolve_player("203999").name == "Nikola Jokić"
    assert restarted.resolve_team("DEN").id == 1610612743


@pytest.mark.asyncio
async def test_without_a_database_or_live_calls_the_list_stays_empty():
    resolver = _resolver(InMemoryCacheBackend(Settings(_env_file=None)))
    await resolver.initialize()
    assert (resolver.players, resolver.teams, resolver.last_refreshed) == ({}, {}, None)
    assert resolver.resolve_player("LeBron James") is None
    assert resolver.resolve_team("") is None


class _NameTables:
    async def fetch(self, query, *_args):
        if ".players" in query:
            return [
                {
                    "player_id": "203999",
                    "full_name": "Nikola Jokić",
                    "current_team_id": 1610612743,
                    "prominence": 55.5,
                },
                {"player_id": "not-a-number", "full_name": "Odd Id", "current_team_id": None},
                {"player_id": "5", "full_name": None, "current_team_id": None},
            ]
        return [
            {"team_id": 1610612743, "city": "Denver", "name": "Nuggets", "abbreviation": "DEN"},
            {"team_id": None, "city": "Nowhere", "name": "Club", "abbreviation": None},
        ]


@pytest.mark.asyncio
async def test_unusable_rows_do_not_break_the_name_list():
    resolver = _resolver(InMemoryCacheBackend(Settings(_env_file=None)), _NameTables())
    await resolver.refresh()
    assert set(resolver.players_by_id) == {203999}
    assert resolver.players["nikola jokic"] == JOKIC
    names = ("denver nuggets", "nuggets", "den")
    assert {resolver.teams[name]["id"] for name in names} == {1610612743}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("typed", "found"),
    [
        ("Nikola Jokić", 203999),
        ("jokic", 203999),
        ("nikola j", 203999),
        ("nikola jokick", 203999),
        ("The Joker", 203999),
        ("zzzz qqqq", None),
        ("999999", None),
        ("", None),
    ],
)
async def test_the_saved_list_tolerates_accents_parts_and_typos(typed, found):
    resolver = _resolver(InMemoryCacheBackend(Settings(_env_file=None)), _NameTables())
    await resolver.refresh()
    match = resolver.resolve_player(typed)
    assert (match.id if match else None) == found
