"""Clubs keep the name they had in each season."""

from datetime import date

import pytest

from app.franchises import (
    _FORMER_IDENTITIES,
    former_team_id,
    season_for_date,
    season_label,
    team_identity,
)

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


# (club, first season under the next name, old abbreviation), from the NBA's team histories.
RENAMES = [
    (1610612737, 1951, "TCB"),
    (1610612737, 1955, "MIH"),
    (1610612737, 1968, "STL"),
    (1610612740, 2005, "NOH"),
    (1610612740, 2007, "NOK"),
    (1610612740, 2013, "NOH"),
    (1610612744, 1962, "PHW"),
    (1610612744, 1971, "SFW"),
    (1610612745, 1971, "SDR"),
    (1610612746, 1978, "BUF"),
    (1610612746, 1984, "SDC"),
    (1610612747, 1960, "MNL"),
    (1610612751, 1977, "NYN"),
    (1610612751, 2012, "NJN"),
    (1610612755, 1963, "SYR"),
    (1610612758, 1957, "ROC"),
    (1610612758, 1972, "CIN"),
    (1610612758, 1985, "KCK"),
    (1610612760, 2008, "SEA"),
    (1610612762, 1979, "NOJ"),
    (1610612763, 2001, "VAN"),
    (1610612764, 1962, "CHP"),
    (1610612764, 1963, "CHZ"),
    (1610612764, 1973, "BAL"),
    (1610612764, 1974, "CAP"),
    (1610612764, 1997, "WAS"),
    (1610612765, 1957, "FTW"),
    (1610612766, 2002, "CHH"),
    (1610612766, 2014, "CHA"),
]


@pytest.mark.parametrize(("team_id", "first_year", "old"), RENAMES)
def test_a_new_name_starts_in_the_right_season(team_id, first_year, old):
    before = team_identity(team_id, season_label(first_year - 1), NOW)
    after = team_identity(team_id, season_label(first_year), NOW)
    assert before["abbreviation"] == old
    assert after != before


def test_every_club_that_was_renamed_is_listed():
    assert {team_id for team_id, _, _ in RENAMES} == set(_FORMER_IDENTITIES)


@pytest.mark.parametrize(
    ("day", "season"),
    [
        (date(2026, 9, 30), "2025-26"),
        (date(2026, 10, 1), "2026-27"),
        (date(2026, 12, 31), "2026-27"),
        (date(2027, 1, 1), "2026-27"),
        (date(1999, 11, 2), "1999-00"),
    ],
)
def test_a_season_starts_in_october(day, season):
    assert season_for_date(day) == season
