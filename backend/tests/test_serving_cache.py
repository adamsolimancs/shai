from datetime import date
from fnmatch import fnmatchcase
from itertools import product

import pytest

from app.cache_helpers import CACHE_METADATA_SUFFIX
from app.config import Settings
from app.serving_cache import (
    DAILY_FRESHNESS_SECONDS,
    LIVE_FRESHNESS_SECONDS,
    boxscore_key,
    cache_key,
    cache_prefix,
    derived_team_stats_key,
    game_freshness,
    league_leaders_key,
    player_awards_key,
    player_bio_key,
    player_career_key,
    player_gamelog_key,
    player_info_key,
    player_shots_key,
    player_stats_key,
    players_key,
    scoreboard_key,
    standings_key,
    supported_seasons_key,
    team_details_key,
    team_history_key,
    team_stats_key,
    teams_key,
)


def test_cache_prefix_strips_trailing_colon():
    settings = Settings(cache_key_prefix="nba:serve:")
    assert cache_prefix(settings) == "nba:serve"


def test_cache_key_handles_empty_parts():
    settings = Settings(cache_key_prefix="nba:serve")
    assert cache_key(settings) == "nba:serve"
    assert cache_key(settings, "scoreboard", "2024-10-10") == "nba:serve:scoreboard:2024-10-10"


def test_scoreboard_key_accepts_date_objects():
    settings = Settings(cache_key_prefix="nba:serve")
    assert scoreboard_key(settings, date(2024, 10, 10)) == "nba:serve:scoreboard:2024-10-10"


def test_keys_build_expected_paths():
    settings = Settings(cache_key_prefix="nba:serve")
    assert boxscore_key(settings, "001") == "nba:serve:boxscore:v2:001"
    assert standings_key(settings, "2024-25", "00", "Regular Season") == (
        "nba:serve:standings:2024-25:00:Regular Season"
    )
    assert teams_key(settings, "2024-25") == "nba:serve:teams:2024-25"


def test_player_gamelog_key_defaults_season_type():
    settings = Settings(cache_key_prefix="nba:serve")
    key = player_gamelog_key(settings, 99, "2024-25", "")
    assert key.endswith(":Regular Season")


def test_additional_keys_build_expected_paths():
    settings = Settings(cache_key_prefix="nba:serve")
    assert player_info_key(settings, 7) == "nba:serve:player_info:7"
    assert player_career_key(settings, 7, "Playoffs") == "nba:serve:player_career:v2:7:Playoffs"
    assert (
        team_history_key(settings, 3, "Regular Season", "Totals")
        == "nba:serve:team_history:3:Regular Season:Totals"
    )
    assert (
        league_leaders_key(settings, "2024-25", "Regular Season", "PerGame", "PTS", 10)
        == "nba:serve:league_leaders:v2:2024-25:Regular Season:PerGame:PTS:10"
    )
    assert (
        player_shots_key(settings, 7, "2024-25", None, "2024-10-01", None)
        == "nba:serve:player_shots:v2:7:2024-25:all:q=2024-10-01:all"
    )
    assert team_stats_key("2024-25", "Base", "PerGame") == "team_stats:2024-25:Base:PerGame"


@pytest.mark.parametrize(
    "statuses, expected",
    [
        (["Final", "Final/OT"], None),
        (["Final", "Q3 04:12"], LIVE_FRESHNESS_SECONDS),
        (["Final", "Scheduled"], DAILY_FRESHNESS_SECONDS),
        (["7:30 pm ET", None], DAILY_FRESHNESS_SECONDS),
    ],
)
def test_game_freshness_follows_the_least_settled_game(statuses, expected):
    assert game_freshness([{"status": status} for status in statuses]) == expected


SETTINGS = Settings(_env_file=None, cache_key_prefix="nba:serve")


@pytest.mark.parametrize(
    "search, segment",
    [
        (None, "all"),
        ("  ", "all"),
        ("all", "q=all"),
        ("q=all", "q=q=all"),
        ("jokić", "q=jokic"),
        ("a:active:b", "q=a%3Aactive%3Ab"),
        ("100%", "q=100%25"),
        ("a%3Ab", "q=a%253ab"),
        ("*", "q=%2A"),
    ],
)
def test_search_text_cannot_imitate_a_sentinel_or_a_separator(search, segment):
    key = players_key(SETTINGS, "2026-27", None, search, 1, 50)
    assert key == f"nba:serve:players:2026-27:v2:all:{segment}:1x50"


def test_different_inputs_never_share_a_key():
    # Text that imitates sentinels, separators, other parts, or the suffixes the cache adds.
    text = ["all", "q=all", "a", "a:b", "a%3Ab", "a%b", ":a", "a:", "1x50", "v2", "active:all"]
    text += [f"0022600001{suffix}" for suffix in ("", ":stale", ":lock", CACHE_METADATA_SUFFIX)]
    optional = [None, *text]
    seasons, ids = ["2025-26", "2026-27"], [1, 11]
    types, modes = ["Regular Season", "Playoffs", *text], ["PerGame", "Totals"]
    teams, pages = [None, 1, 11], ["1x50", "11x50", None]
    cases = [
        (supported_seasons_key, []),
        (scoreboard_key, [["2026-12-24", "2026-12-25", *text]]),
        (boxscore_key, [text]),
        (standings_key, [seasons, ["00", "10", *text], types]),
        (teams_key, [seasons]),
        (team_details_key, [ids]),
        (player_gamelog_key, [ids, seasons, types]),
        (players_key, [seasons, [None, True, False], optional, [1, 11], [50, 150]]),
        (player_bio_key, [ids, seasons]),
        (player_awards_key, [ids]),
        (player_info_key, [ids]),
        (player_career_key, [ids, types]),
        (player_shots_key, [ids, seasons, teams, optional, optional]),
        (team_history_key, [ids, types, modes]),
        (league_leaders_key, [seasons, types, modes, ["PTS", "FG_PCT"], [1, 11]]),
        (derived_team_stats_key, [seasons, ["Base", "Advanced"], modes]),
        (player_stats_key, [seasons, types, ["Base", "Usage"], modes, teams, pages]),
    ]
    inputs = {}
    for builder, options in cases:
        for args in product(*options):
            key = builder(SETTINGS, *args)
            call = (builder.__name__, args)
            assert inputs.setdefault(key, call) == call
    for suffix in (":stale", ":lock", CACHE_METADATA_SUFFIX):
        assert not any(f"{key}{suffix}" in inputs for key in inputs)


def test_worker_invalidation_patterns_match_the_keys_they_target():
    season, other = "2026-27", "2025-26"

    def keys(year):
        return {
            "players": players_key(SETTINGS, year, True, "all:x", 2, 50),
            "player_bio": player_bio_key(SETTINGS, 7, year),
            "player_stats": player_stats_key(
                SETTINGS, year, "Regular Season", "Base", "PerGame", 3, "1x50"
            ),
            "player_gamelog": player_gamelog_key(SETTINGS, 7, year, "Playoffs"),
            "standings": standings_key(SETTINGS, year, "00", "Regular Season"),
        }

    patterns = {
        # workers/worker-live.js CachePatterns
        f"nba:serve:players:{season}:*": "players",
        f"nba:serve:player_bio:*:{season}": "player_bio",
        f"nba:serve:player_stats:{season}:*": "player_stats",
    }
    for pattern, target in patterns.items():
        assert [name for name, key in keys(season).items() if fnmatchcase(key, pattern)] == [target]
        assert not any(fnmatchcase(key, pattern) for key in keys(other).values())
    # workers/ingest.js clears a response by name, for every season.
    for name in keys(season):
        for year in (season, other):
            matched = [
                target
                for target, key in keys(year).items()
                if fnmatchcase(key, f"nba:serve:{name}*")
            ]
            assert matched == [name]
    # workers/bootstrap.js clears every key of the season.
    current = [
        *keys(season).values(),
        teams_key(SETTINGS, season),
        player_shots_key(SETTINGS, 7, season, None, None, None),
        league_leaders_key(SETTINGS, season, "Regular Season", "PerGame", "PTS", 5),
        derived_team_stats_key(SETTINGS, season, "Base", "PerGame"),
    ]
    assert all(fnmatchcase(key, f"nba:serve:*{season}*") for key in current)
    # Keys the workers write or delete by name.
    assert boxscore_key(SETTINGS, "0022600001") == "nba:serve:boxscore:v2:0022600001"
    assert scoreboard_key(SETTINGS, "2026-12-24") == "nba:serve:scoreboard:2026-12-24"
    assert keys(season)["standings"] == "nba:serve:standings:2026-27:00:Regular Season"
