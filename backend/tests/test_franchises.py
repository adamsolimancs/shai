"""Clubs keep the name they had in each season."""

import pytest

from app.franchises import _FORMER_IDENTITIES, former_team_id, season_label, team_identity

WARRIORS, HAWKS, KINGS, WIZARDS = 1610612744, 1610612737, 1610612758, 1610612764
NOW = {"abbreviation": "NOW", "city": "Current", "name": "Name"}


@pytest.mark.parametrize(
    ("team_id", "season", "expected"),
    [
        (WARRIORS, "1946-47", ("PHW", "Philadelphia", "Warriors")),
        (WARRIORS, "1961-62", ("PHW", "Philadelphia", "Warriors")),
        (WARRIORS, "1962-63", ("SFW", "San Francisco", "Warriors")),
        (WARRIORS, "1971-72", ("NOW", "Current", "Name")),
        (HAWKS, "1950-51", ("TCB", "Tri-Cities", "Blackhawks")),
        (HAWKS, "1957-58", ("STL", "St. Louis", "Hawks")),
        (KINGS, "1961-62", ("CIN", "Cincinnati", "Royals")),
        (KINGS, "1973-74", ("KCK", "Kansas City-Omaha", "Kings")),
        (KINGS, "1984-85", ("KCK", "Kansas City", "Kings")),
        (WIZARDS, "1961-62", ("CHP", "Chicago", "Packers")),
        (WIZARDS, "1962-63", ("CHZ", "Chicago", "Zephyrs")),
        (WIZARDS, "1972-73", ("BAL", "Baltimore", "Bullets")),
        (WIZARDS, "1973-74", ("CAP", "Capital", "Bullets")),
        (WIZARDS, "1996-97", ("WAS", "Washington", "Bullets")),
        (WIZARDS, "1997-98", ("NOW", "Current", "Name")),
    ],
)
def test_a_club_has_the_name_it_used_that_season(team_id, season, expected):
    assert tuple(team_identity(team_id, season, NOW).values()) == expected


def test_no_two_clubs_share_an_abbreviation_in_one_season():
    for year in range(1946, 2027):
        names = [
            team_identity(team_id, season_label(year), NOW)["abbreviation"]
            for team_id in _FORMER_IDENTITIES
        ]
        former = [name for name in names if name != "NOW"]
        assert len(former) == len(set(former)), year


def test_an_old_abbreviation_finds_its_club():
    assert former_team_id("PHW", "1961-62") == WARRIORS
    assert former_team_id("PHW", "1962-63") is None
