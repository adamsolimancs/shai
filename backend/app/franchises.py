"""Season labels, NBA game types, and franchise identities for historical seasons."""

from __future__ import annotations

from datetime import date, datetime
from typing import Any
from zoneinfo import ZoneInfo

NBA_TIMEZONE = ZoneInfo("America/New_York")

# The third digit of an official NBA game ID identifies the competition. Reading the
# type from the ID keeps every query independent of a games.season_type column.
GAME_TYPE_DIGITS: dict[str, str] = {
    "Pre Season": "1",
    "Regular Season": "2",
    "All Star": "3",
    "Playoffs": "4",
    "PlayIn": "5",
    "NBA Cup": "6",  # Only the championship game, which the NBA excludes from season stats.
}
# Names shown for a game, matching games.season_type. NBA Stats spells its query "PlayIn".
SEASON_TYPE_BY_DIGIT = {
    **{digit: name for name, digit in GAME_TYPE_DIGITS.items()},
    GAME_TYPE_DIGITS["PlayIn"]: "Play-In",
}
_SEASON_TYPES = {
    **{name.lower().replace(" ", ""): name for name in GAME_TYPE_DIGITS},
    "preseason": "Pre Season",
    "postseason": "Playoffs",
    "play-in": "PlayIn",
}

# (last season start year, abbreviation, city, name) by team ID, oldest identity first, from
# the NBA's team history and career pages. The NBA keeps one team ID through a relocation, so
# `teams` holds current names only.
_FORMER_IDENTITIES: dict[int, tuple[tuple[int, str, str, str], ...]] = {
    1610612737: (
        (1950, "TCB", "Tri-Cities", "Blackhawks"),
        (1954, "MIH", "Milwaukee", "Hawks"),
        (1967, "STL", "St. Louis", "Hawks"),
    ),
    1610612740: (
        (2004, "NOH", "New Orleans", "Hornets"),
        (2006, "NOK", "New Orleans/Oklahoma City", "Hornets"),
        (2012, "NOH", "New Orleans", "Hornets"),
    ),
    1610612744: (
        (1961, "PHW", "Philadelphia", "Warriors"),
        (1970, "SFW", "San Francisco", "Warriors"),
    ),
    1610612745: ((1970, "SDR", "San Diego", "Rockets"),),
    1610612746: ((1977, "BUF", "Buffalo", "Braves"), (1983, "SDC", "San Diego", "Clippers")),
    1610612747: ((1959, "MNL", "Minneapolis", "Lakers"),),
    1610612751: ((1976, "NYN", "New York", "Nets"), (2011, "NJN", "New Jersey", "Nets")),
    1610612755: ((1962, "SYR", "Syracuse", "Nationals"),),
    1610612758: (
        (1956, "ROC", "Rochester", "Royals"),
        (1971, "CIN", "Cincinnati", "Royals"),
        (1974, "KCK", "Kansas City-Omaha", "Kings"),
        (1984, "KCK", "Kansas City", "Kings"),
    ),
    1610612760: ((2007, "SEA", "Seattle", "SuperSonics"),),
    1610612762: ((1978, "NOJ", "New Orleans", "Jazz"),),
    1610612763: ((2000, "VAN", "Vancouver", "Grizzlies"),),
    1610612764: (
        (1961, "CHP", "Chicago", "Packers"),
        (1962, "CHZ", "Chicago", "Zephyrs"),
        (1972, "BAL", "Baltimore", "Bullets"),
        (1973, "CAP", "Capital", "Bullets"),
        (1996, "WAS", "Washington", "Bullets"),
    ),
    1610612765: ((1956, "FTW", "Ft. Wayne Zollner", "Pistons"),),
    1610612766: ((2001, "CHH", "Charlotte", "Hornets"), (2013, "CHA", "Charlotte", "Bobcats")),
}


def nba_today() -> date:
    """Today's date on the NBA schedule, which follows New York time."""
    return datetime.now(NBA_TIMEZONE).date()


def season_year(season: str) -> int:
    return int(season[:4])


def season_label(start_year: int) -> str:
    return f"{start_year}-{(start_year + 1) % 100:02d}"


def season_for_date(value: date) -> str:
    return season_label(value.year if value.month >= 10 else value.year - 1)


def previous_season() -> str:
    return season_label(season_year(season_for_date(nba_today())) - 1)


def canonical_season_type(value: str | None) -> str | None:
    """Return the stored season type name, or None when it is not a known one."""
    return _SEASON_TYPES.get((value or "Regular Season").strip().lower().replace(" ", ""))


def team_identity(team_id: int | None, season: str | None, team: dict[str, Any]) -> dict[str, Any]:
    """Return the abbreviation, city, and name a franchise used in one season."""
    if team_id is not None and season:
        year = season_year(season)
        for last_year, abbreviation, city, name in _FORMER_IDENTITIES.get(team_id, ()):
            if year <= last_year:
                return {"abbreviation": abbreviation, "city": city, "name": name}
    return {key: team.get(key) for key in ("abbreviation", "city", "name")}


def former_team_id(abbreviation: str, season: str) -> int | None:
    """Return the franchise that used an abbreviation in a season when `teams` has another one."""
    year = season_year(season)
    for team_id, identities in _FORMER_IDENTITIES.items():
        current = next((item for item in identities if year <= item[0]), None)
        if current and current[1] == abbreviation:
            return team_id
    return None
