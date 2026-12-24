from datetime import date

import pytest

from app.config import Settings
from app.serving_cache import (
    DAILY_FRESHNESS_SECONDS,
    LIVE_FRESHNESS_SECONDS,
    boxscore_key,
    cache_key,
    cache_prefix,
    game_freshness,
    league_leaders_key,
    player_career_key,
    player_gamelog_key,
    player_info_key,
    player_shots_key,
    scoreboard_key,
    standings_key,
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
        == "nba:serve:player_shots:7:2024-25:all:2024-10-01:all"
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
