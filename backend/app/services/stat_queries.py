"""Answer questions such as "who averaged 25 and 10" and "who won MVP" with one bounded query.

Column names in SQL come from the fixed lists here; everything a caller sends is a parameter.
Each result carries a note on what it does and does not cover, so that an answer built from it
does not claim more than the data shows.
"""

from __future__ import annotations

import re
from collections.abc import Collection
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from ..database import DatabaseClient
from ..franchises import (
    GAME_TYPE_DIGITS,
    SEASON_TYPE_BY_DIGIT,
    nba_today,
    season_for_date,
    season_label,
    season_year,
    team_identity,
)
from .season_stats import MINIMUM_GAMES_SHARE, MINIMUM_MAKES, MINIMUM_TOTALS
from .store import BOX_MINUTES, GAME_TYPE, PLAYED

FIRST_NBA_SEASON = "1946-47"
SEASON_TYPES = ("Regular Season", "Playoffs")

# Stats per game, as the league publishes them: one decimal, or three for a percentage. Filters
# compare these numbers, so that a player shown at 25.0 did average 25.
_SEASON_COUNTS = ("minutes", "points", "rebounds", "assists", "steals", "blocks")
_SEASON_PERCENTAGES = {
    "field_goal_pct": "field_goals_made",
    "three_point_pct": "three_point_made",
    "free_throw_pct": "free_throws_made",
    # The league has no minimum of its own for true shooting, so it shares the field goal one.
    "true_shooting_pct": "field_goals_made",
}
SEASON_STATS = ("games_played", *_SEASON_COUNTS, "turnovers", *_SEASON_PERCENTAGES)
_GAME_COUNTS = (
    "points",
    "rebounds",
    "assists",
    "steals",
    "blocks",
    "turnovers",
    "field_goals_made",
    "field_goals_attempted",
    "three_point_made",
    "three_point_attempted",
    "free_throws_made",
    "free_throws_attempted",
)
GAME_STATS = ("minutes", *_GAME_COUNTS)

_LEADER_CATEGORIES = {
    "points": "PTS",
    "rebounds": "REB",
    "assists": "AST",
    "steals": "STL",
    "blocks": "BLK",
    "minutes": "MIN",
    "field_goal_pct": "FG_PCT",
    "three_point_pct": "FG3_PCT",
    "free_throw_pct": "FT_PCT",
    "true_shooting_pct": "FG_PCT",
}

_CONDITION = re.compile(r"([a-z_]+)\s*(>=|<=|>|<|=)\s*([0-9]{1,5}(?:\.[0-9]{1,4})?)")
MAX_CONDITIONS = 8


@dataclass(frozen=True)
class Condition:
    stat: str
    operator: str
    value: Decimal

    def __str__(self) -> str:
        return f"{self.stat}{self.operator}{self.value.normalize():f}"


def parse_where(text: str | None, allowed: Collection[str]) -> list[Condition]:
    """Read "points>=25,rebounds>=10". The ValueError says how to write a valid filter."""
    conditions: set[Condition] = set()
    for part in (text or "").split(","):
        if not part.strip():
            continue
        match = _CONDITION.fullmatch(part.strip().lower())
        if not match:
            raise ValueError(
                f"Cannot read '{part.strip()[:60]}' in where. Write comma-separated conditions "
                "such as points>=25,rebounds>=10, using >=, <=, >, < or = and a number."
            )
        stat, operator, number = match.groups()
        if stat not in allowed:
            raise ValueError(f"'{stat[:40]}' is not a stat in where. Use {', '.join(allowed)}.")
        value = Decimal(number)
        if stat.endswith("_pct") and value > Decimal("1.5"):
            raise ValueError(f"{stat} is a fraction, so write 40% as {stat}{operator}0.4.")
        conditions.add(Condition(stat, operator, value))
    if len(conditions) > MAX_CONDITIONS:
        raise ValueError(f"Use at most {MAX_CONDITIONS} conditions in where.")
    # Sorted, so that the same question in another order has the same cache entry.
    return sorted(conditions, key=str)


class _Arguments(list[Any]):
    def add(self, value: Any) -> str:
        self.append(value)
        return f"${len(self)}"


def _label(stat: str) -> str:
    return (
        stat.replace("_pct", " percentage").replace("three_point", "three-point").replace("_", " ")
    )


def _matches_note(count: int, conditions: list[Condition], noun: str) -> str | None:
    if not conditions:
        return None
    return f"{count:,} {noun}{'' if count == 1 else 's'} match{'es' if count == 1 else ''}."


def _qualifiers(stats: list[str], min_games: int | None) -> tuple[list[str], str]:
    """The league leader minimums as SQL, and in words. ``stats`` starts with the ranked one."""
    clauses, notes = [], []
    ranked = stats[0]
    if min_games is None and ranked != "games_played" and ranked not in _SEASON_PERCENTAGES:
        clause = f"games_played >= {MINIMUM_GAMES_SHARE} * team_games"
        note = "70% of the games"
        if category := _LEADER_CATEGORIES.get(ranked):
            minimum, label = MINIMUM_TOTALS[category]
            clause += f" OR total_{ranked} >= {minimum} * team_games / 82.0"
            note += f" or {minimum:,} {label} per 82"
        clauses.append(clause)
        notes.append(note)
    for made, (minimum, label) in {
        _SEASON_PERCENTAGES[stat]: MINIMUM_MAKES[_LEADER_CATEGORIES[stat]]
        for stat in stats
        if stat in _SEASON_PERCENTAGES
    }.items():
        clauses.append(f"{made} >= {minimum} * team_games / 82.0")
        notes.append(f"{minimum} {label} per 82")
    if not clauses:
        return [], ""
    note = f"Minimum, prorated to the team's games: {'; '.join(notes)}."
    if min_games is None and ranked not in _SEASON_PERCENTAGES:
        note += " Set min_games to use another."
    return clauses, note


async def fetch_player_seasons(
    database: DatabaseClient,
    *,
    stat: str,
    ascending: bool,
    season_from: str | None,
    season_to: str | None,
    season_type: str,
    team_id: int | None,
    player_id: int | None,
    min_games: int | None,
    where: list[Condition],
    limit: int,
) -> dict[str, Any]:
    """Player seasons ranked by one stat, as rows, a total, and a note on coverage.

    The table has one row per player and season that adds up every team he played for, so a
    trade neither repeats a player nor splits his season.
    """
    args = _Arguments()
    source = [f"s.season_type = {args.add(season_type)}", "s.games_played > 0"]
    if season_from:
        source.append(f"s.season >= {args.add(season_from)}")
    if season_to:
        source.append(f"s.season <= {args.add(season_to)}")
    stats = list(dict.fromkeys([stat, *(condition.stat for condition in where)]))
    clauses = [f"{stat} IS NOT NULL"]
    if team_id is not None:
        clauses.append(f"team_id = {args.add(team_id)}")
    if player_id is not None:
        clauses.append(f"player_id = {args.add(str(player_id))}")
    if min_games is not None:
        clauses.append(f"games_played >= {args.add(min_games)}")
    clauses += [f"{item.stat} {item.operator} {args.add(item.value)}::numeric" for item in where]
    minimum_note = ""
    if player_id is None:  # One player's own seasons need no minimum.
        minimums, minimum_note = _qualifiers(stats, min_games)
        clauses += minimums
    # Averages are rounded, so the totals behind them break ties.
    exact = f"total_{stat}::float8 / games_played" if stat in _SEASON_COUNTS else "NULL"
    direction = "ASC" if ascending else "DESC"
    rows = await database.fetch(
        f"""
        WITH seasons AS (
          SELECT s.season, s.season_type, s.player_id, s.team_id, s.games_played,
            {", ".join(f"s.{name}_pg::numeric AS {name}, s.{name} AS total_{name}"
              for name in _SEASON_COUNTS)},
            round(s.turnovers::numeric / s.games_played, 1) AS turnovers,
            {", ".join(f"s.{name}_pg::numeric AS {name}" for name in _SEASON_PERCENTAGES)},
            s.field_goals_made, s.three_point_made, s.free_throws_made,
            -- Standings know a team's games. Before they start, its busiest player does; a
            -- traded one can pass 82.
            LEAST(82, COALESCE(t.wins + t.losses, CASE WHEN s.team_id IS NULL
              THEN max(s.games_played) OVER (PARTITION BY s.season)
              ELSE max(s.games_played) OVER (PARTITION BY s.season, s.team_id) END)) AS team_games
          FROM {{schema}}.player_season_stats s
          LEFT JOIN {{schema}}.league_standings t ON s.season_type = 'Regular Season'
            AND t.season = s.season AND t.team_id = s.team_id
          WHERE {" AND ".join(source)}
        ), matched AS (
          SELECT *, count(*) OVER () AS total, {exact} AS exact
          FROM seasons WHERE {" AND ".join(f"({clause})" for clause in clauses)}
        ), top AS (
          SELECT * FROM matched
          ORDER BY {stat} {direction}, exact {direction}, games_played DESC, season DESC, player_id
          LIMIT {args.add(limit)}
        )
        SELECT top.total, top.season, top.season_type, top.player_id, top.team_id,
          top.games_played,
          {", ".join(f"top.{name}::float8 AS {name}" for name in SEASON_STATS[1:])},
          p.full_name AS player_name, t.abbreviation
        FROM top
        LEFT JOIN {{schema}}.players p USING (player_id)
        LEFT JOIN {{schema}}.teams t ON t.team_id = top.team_id
        ORDER BY top.{stat} {direction}, exact {direction}, top.games_played DESC,
          top.season DESC, top.player_id
        """,
        *args,
    )
    total = rows[0]["total"] if rows else 0
    notes = [
        _matches_note(total, where, "player season"),
        minimum_note,
        await _season_coverage(database, stats, season_type, season_from, season_to),
    ]
    if team_id is not None:
        notes.append("A traded player has his full season under one team, usually his last.")
    for row in rows:
        row["player_id"] = int(row["player_id"])
        row["player_name"] = row["player_name"] or f"Player {row['player_id']}"
        row["team_abbreviation"] = team_identity(row["team_id"], row["season"], row)["abbreviation"]
    return {"rows": rows, "total": total, "note": " ".join(filter(None, notes)) or None}


async def _season_coverage(
    database: DatabaseClient,
    stats: list[str],
    season_type: str,
    season_from: str | None,
    season_to: str | None,
) -> str | None:
    """Say where the records start, when a question reaches past that, and if they are growing."""
    columns = {
        name: name if name in ("games_played", "turnovers") else f"{name}_pg" for name in stats
    }
    recorded = (
        await database.fetch(
            f"""
            SELECT min(season) AS first, max(season) AS last, {", ".join(
              f"min(season) FILTER (WHERE {column} IS NOT NULL) AS {name}"
              for name, column in columns.items())}
            FROM {{schema}}.player_season_stats WHERE season_type = $1
            """,
            season_type,
        )
    )[0]
    first, last = recorded.pop("first"), recorded.pop("last")
    if first is None:
        return None
    # Some stats were not counted at first: no steals or blocks before 1973-74, for example.
    notes = [
        f"Records of {_label(name)} start in {season}."
        for name, season in recorded.items()
        if season and season > first and (not season_from or season_from < season)
    ]
    if not notes and (not season_from or season_from < first):
        notes.append(f"Records start in {first}.")
    if last == season_for_date(nba_today()) and (not season_to or season_to >= last):
        notes.append(f"{last} counts the games played so far.")
    return " ".join(notes) or None


async def fetch_player_games(
    database: DatabaseClient,
    *,
    stat: str,
    ascending: bool,
    season: str | None,
    season_type: str | None,
    date_from: date | None,
    date_to: date | None,
    team_id: int | None,
    opponent_id: int | None,
    player_id: int | None,
    where: list[Condition],
    limit: int,
) -> dict[str, Any]:
    """Single-game lines ranked by one stat, as rows, a total, and a note on coverage."""
    args = _Arguments()
    counted = [season_type] if season_type else ["Regular Season", "Playoffs", "PlayIn", "NBA Cup"]
    digits = [GAME_TYPE_DIGITS[name] for name in counted]
    clauses = [f"{GAME_TYPE} = ANY({args.add(digits)}::text[])", PLAYED]
    if season:
        clauses.append(f"g.season = {args.add(season_year(season))}")
    # Dates are ISO text, so a half-open range also covers values with a time of day.
    if date_from:
        clauses.append(f"g.date >= {args.add(date_from.isoformat())}")
    if date_to:
        clauses.append(f"g.date < {args.add((date_to + timedelta(days=1)).isoformat())}")
    if player_id is not None:
        clauses.append(f"p.player_id = {args.add(str(player_id))}")
    if team_id is not None:
        clauses.append(f"p.team_id = {args.add(team_id)}")
    opponent = (
        "CASE p.team_id WHEN g.home_team_id THEN g.away_team_id "
        "WHEN g.away_team_id THEN g.home_team_id END"
    )
    if opponent_id is not None:
        clauses.append(f"{opponent} = {args.add(opponent_id)}")

    def column(name: str) -> str:
        return f"({BOX_MINUTES})" if name == "minutes" else f"p.{name}"

    clauses += [
        f"{column(item.stat)} {item.operator} {args.add(float(item.value))}::float8"
        for item in where
    ]
    clauses.append(f"{column(stat)} IS NOT NULL")
    direction = "ASC" if ascending else "DESC"
    # Counting every match means reading them all, so only a filtered question gets a count.
    total = "count(*) OVER ()" if where else "NULL::bigint"
    rows = await database.fetch(
        f"""
        WITH top AS (
          SELECT p.game_id, p.player_id, {column(stat)} AS value, {total} AS total
          FROM {{schema}}.boxscore_players p JOIN {{schema}}.games g USING (game_id)
          WHERE {" AND ".join(clauses)}
          ORDER BY value {direction}, g.date DESC, p.player_id LIMIT {args.add(limit)}
        )
        SELECT top.total, g.game_id, left(g.date, 10) AS date, g.season AS season_year,
          p.player_id, p.team_id, o.team_id AS opponent_id,
          round(({BOX_MINUTES})::numeric, 1)::float8 AS minutes,
          {", ".join(f"p.{name}" for name in _GAME_COUNTS)},
          COALESCE(n.full_name, p.player_name) AS player_name,
          t.abbreviation, o.abbreviation AS opponent
        FROM top
        JOIN {{schema}}.boxscore_players p USING (game_id, player_id)
        JOIN {{schema}}.games g USING (game_id)
        LEFT JOIN {{schema}}.players n ON n.player_id = p.player_id
        LEFT JOIN {{schema}}.teams t ON t.team_id = p.team_id
        LEFT JOIN {{schema}}.teams o ON o.team_id = {opponent}
        ORDER BY top.value {direction}, g.date DESC, p.player_id
        """,
        *args,
    )
    count = (rows[0]["total"] if rows else 0) if where else None
    results = []
    for row in rows:
        label = season_label(row["season_year"])
        other = team_identity(row["opponent_id"], label, {"abbreviation": row["opponent"]})
        results.append(
            {
                **row,
                "season": label,
                "season_type": SEASON_TYPE_BY_DIGIT.get(row["game_id"][2:3]),
                "player_id": int(row["player_id"]),
                "player_name": row["player_name"] or f"Player {row['player_id']}",
                "team_abbreviation": team_identity(row["team_id"], label, row)["abbreviation"],
                "opponent_abbreviation": other["abbreviation"],
            }
        )
    starts = season or (season_for_date(date_from) if date_from else None)
    ends = season or (season_for_date(date_to) if date_to else None)
    notes = [
        None if count is None else _matches_note(count, where, "game"),
        await _game_coverage(database, starts, ends),
    ]
    if season_type is None:
        notes.append("Preseason and All-Star games are not counted.")
    return {
        "rows": results,
        "total": len(results) if count is None else count,
        "note": " ".join(filter(None, notes)) or None,
    }


async def _game_coverage(
    database: DatabaseClient, starts: str | None, ends: str | None
) -> str | None:
    has_box = "EXISTS (SELECT 1 FROM {schema}.boxscore_players p WHERE p.game_id = g.game_id)"
    query = f"""
        (SELECT g.season, left(g.date, 10) AS date FROM {{schema}}.games g WHERE {has_box}
          ORDER BY g.season, g.date LIMIT 1)
        UNION ALL
        (SELECT g.season, left(g.date, 10) FROM {{schema}}.games g WHERE {has_box}
          ORDER BY g.season DESC, g.date DESC LIMIT 1)
    """
    span = await database.fetch(query)
    if not span:
        return "There are no box scores on record."
    first, latest = season_label(span[0]["season"]), season_label(span[-1]["season"])
    notes = []
    if starts is None or starts < first:
        notes.append(f"Box scores start in {first}; earlier games are missing.")
    if ends is None or ends >= latest:
        notes.append(f"The latest box score is from {span[-1]['date']}.")
    return " ".join(notes) or None


# Slug to the descriptions the NBA uses for the award.
AWARDS: dict[str, tuple[str, ...]] = {
    "mvp": ("NBA Most Valuable Player",),
    "finals-mvp": ("NBA Finals Most Valuable Player",),
    "conference-finals-mvp": (
        "Eastern Conference Finals Most Valuable Player",
        "Western Conference Finals Most Valuable Player",
    ),
    "dpoy": ("NBA Defensive Player of the Year",),
    "roy": ("NBA Rookie of the Year",),
    "sixth-man": ("NBA Sixth Man of the Year",),
    "most-improved": ("NBA Most Improved Player",),
    "clutch-player": ("NBA Clutch Player of the Year",),
    "comeback-player": ("NBA Comeback Player of the Year",),
    "sportsmanship": ("NBA Sportsmanship",),
    "champion": ("NBA Champion",),
    "all-nba": ("All-NBA",),
    "all-defensive": ("All-Defensive Team",),
    "all-rookie": ("All-Rookie Team",),
    "all-star": ("NBA All-Star",),
    "all-star-mvp": ("NBA All-Star Most Valuable Player",),
    "cup-mvp": ("NBA Cup Most Valuable Player",),
    "cup-all-tournament": ("NBA Cup All-Tournament Team",),
}
_AWARD_SLUGS = {name: slug for slug, names in AWARDS.items() for name in names}
_TEAM_NUMBERS = {1: "First team", 2: "Second team", 3: "Third team"}


async def fetch_awards(
    database: DatabaseClient, *, award: str | None, season: str | None, limit: int
) -> dict[str, Any]:
    """Award winners, newest season first, as rows, a total, and a note on coverage."""
    names = list(AWARDS[award] if award else _AWARD_SLUGS)
    rows = await database.fetch(
        """
        WITH won AS (
          SELECT *, count(*) OVER () AS total FROM {schema}.player_awards
          WHERE description = ANY($1::text[]) AND ($2::text IS NULL OR season = $2)
        ), champions AS (
          -- Awards do not name a team. The one most of the champions played for is the winner.
          SELECT w.season, mode() WITHIN GROUP (ORDER BY s.team_id) AS team_id
          FROM won w JOIN {schema}.player_season_stats s
            ON s.player_id = w.player_id AND s.season = w.season AND s.season_type = 'Playoffs'
          WHERE w.description = 'NBA Champion' GROUP BY w.season
        )
        SELECT w.total, w.season, w.description, w.all_nba_team_number, w.player_id,
          p.full_name AS player_name, c.team_id, t.abbreviation, t.city, t.name
        FROM won w
        LEFT JOIN {schema}.players p USING (player_id)
        LEFT JOIN champions c ON c.season = w.season AND w.description = 'NBA Champion'
        LEFT JOIN {schema}.teams t ON t.team_id = c.team_id
        ORDER BY w.season DESC, array_position($1::text[], w.description),
          w.all_nba_team_number, p.full_name, w.player_id
        LIMIT $3
        """,
        names,
        season,
        limit,
    )
    winners = []
    for row in rows:
        detail = _TEAM_NUMBERS.get(row["all_nba_team_number"])
        if row["description"].endswith("Conference Finals Most Valuable Player"):
            detail = row["description"].split()[0] + " Conference"
        elif row["team_id"] is not None:
            team = team_identity(row["team_id"], row["season"], row)
            detail = f"{team['city'] or ''} {team['name'] or ''}".strip()
        winners.append(
            {
                "season": row["season"],
                "award": _AWARD_SLUGS[row["description"]],
                "player_id": int(row["player_id"]),
                "player_name": row["player_name"] or f"Player {row['player_id']}",
                "detail": detail,
            }
        )
    total = rows[0]["total"] if rows else 0
    notes = []
    if total > len(rows):
        notes.append(f"Showing the {len(rows)} most recent of {total:,}.")
    if award:
        span = (
            await database.fetch(
                "SELECT min(season) AS first, max(season) AS last FROM {schema}.player_awards "
                "WHERE description = ANY($1::text[])",
                names,
            )
        )[0]
        if span["first"]:
            notes.append(f"On record from {span['first']} to {span['last']}.")
    return {"rows": winners, "total": total, "note": " ".join(notes) or None}
