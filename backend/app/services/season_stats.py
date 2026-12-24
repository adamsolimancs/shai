"""League leaders and team averages computed from stored games and season stats."""

from __future__ import annotations

from typing import Any

from ..database import DatabaseClient
from ..franchises import GAME_TYPE_DIGITS, season_year, team_identity
from ..serving_cache import team_stats_key
from ..utils import round_half_up
from .store import BOX_MINUTES, GAME_TYPE, PLAYED, SCORED, fetch_observed_api_snapshot

# NBA leader minimums: 70% of the team's games, or a total over an 82-game season.
MINIMUM_GAMES_SHARE = 0.7
_MINIMUM_TOTALS: dict[str, tuple[int, str]] = {
    "PTS": (1400, "points"),
    "REB": (800, "rebounds"),
    "AST": (400, "assists"),
    "STL": (125, "steals"),
    "BLK": (100, "blocks"),
    "MIN": (2000, "minutes"),
}
# Percentages qualify on makes alone.
_MINIMUM_MAKES: dict[str, tuple[int, str]] = {
    "FG_PCT": (300, "field goals made"),
    "FG3_PCT": (82, "three-pointers made"),
    "FT_PCT": (125, "free throws made"),
}
_STAT_COLUMNS = {
    "PTS": "points",
    "REB": "rebounds",
    "AST": "assists",
    "STL": "steals",
    "BLK": "blocks",
    "MIN": "minutes",
    "TOV": "turnovers",
    "EFF": "efficiency",
}
_SHOT_COLUMNS = {
    "FG_PCT": ("field_goals_made", "field_goals_attempted"),
    "FG3_PCT": ("three_point_made", "three_point_attempted"),
    "FT_PCT": ("free_throws_made", "free_throws_attempted"),
}

# Both sources give one row per player: games and per-game averages.
_SHOTS = tuple(column for pair in _SHOT_COLUMNS.values() for column in pair)
_BOX_SUMS = ", ".join(
    f"COALESCE(sum(p.{column}), 0)::float8 AS {column}"
    for column in ("points", "rebounds", "assists", "steals", "blocks", "turnovers", *_SHOTS)
)
_FROM_BOX_SCORES = f"""
  SELECT player_id, team_id, games, minutes / games AS minutes, points / games AS points,
    rebounds / games AS rebounds, assists / games AS assists, steals / games AS steals,
    blocks / games AS blocks, turnovers / games AS turnovers,
    (points + rebounds + assists + steals + blocks - turnovers
      - (field_goals_attempted - field_goals_made)
      - (free_throws_attempted - free_throws_made)) / games AS efficiency,
    {", ".join(_SHOTS)}
  FROM (
    SELECT p.player_id, (array_agg(p.team_id ORDER BY g.date DESC))[1] AS team_id,
      count(*)::float8 AS games,
      sum({BOX_MINUTES}) AS minutes,
      {_BOX_SUMS}
    FROM {{schema}}.games g JOIN {{schema}}.boxscore_players p USING (game_id)
    WHERE g.season = $3 AND {GAME_TYPE} = $4 AND {PLAYED}
    GROUP BY p.player_id
  ) sums
"""
# Official games and team. Averages are stored to one decimal, too coarse to order totals or
# break ties, so box scores replace them for a player who has one for every game.
_FROM_SEASON_STATS = f"""
  SELECT s.player_id, s.team_id, s.games_played::float8 AS games,
    {", ".join(f"COALESCE(b.{stat}, s.{stat}_pg)::float8 AS {stat}"
      for stat in ("minutes", "points", "rebounds", "assists", "steals", "blocks"))},
    b.turnovers, b.efficiency
  FROM {{schema}}.player_season_stats s
  LEFT JOIN ({_FROM_BOX_SCORES}) b ON b.player_id = s.player_id AND b.games = s.games_played
  WHERE s.season = $1 AND s.season_type = $2 AND s.games_played > 0
"""


def leader_note(category: str, per_mode: str) -> str | None:
    """The minimum applied to derived leaders, for display next to the table."""
    if category in _MINIMUM_MAKES:
        minimum, label = _MINIMUM_MAKES[category]
        return f"Minimum: {minimum} {label} over 82 games, prorated to games played."
    if per_mode == "Totals":
        return None
    note = "Minimum: 70% of the team's games"
    if category in _MINIMUM_TOTALS:
        minimum, label = _MINIMUM_TOTALS[category]
        note += f", or {minimum:,} {label} over 82 games, prorated to games played"
    return note + "."


async def _derive_leaders(
    database: DatabaseClient,
    source: str,
    *,
    season: str,
    season_type: str,
    per_mode: str,
    category: str,
    limit: int,
) -> list[dict[str, Any]]:
    totals = per_mode == "Totals"
    if category in _SHOT_COLUMNS:
        made, attempted = _SHOT_COLUMNS[category]
        value = f"{made} / NULLIF({attempted}, 0)"
        qualified = f"{made} >= {_MINIMUM_MAKES[category][0]} * team_games / 82.0"
    else:
        column = _STAT_COLUMNS[category]
        value = f"{column} * games" if totals else column
        qualified = "true" if totals else f"games >= {MINIMUM_GAMES_SHARE} * team_games"
        if category in _MINIMUM_TOTALS and not totals:
            minimum = _MINIMUM_TOTALS[category][0]
            qualified += f" OR {column} * games >= {minimum} * team_games / 82.0"
    rows = await database.fetch(
        f"""
        WITH scheduled AS (
          -- Standings know how many games a team has played even when some games are missing.
          SELECT team_id, max(games) AS team_games FROM (
            SELECT side.team_id, count(*) AS games
            FROM {{schema}}.games g
            CROSS JOIN LATERAL (VALUES (g.home_team_id), (g.away_team_id)) side(team_id)
            WHERE g.season = $3 AND {GAME_TYPE} = $4 AND {SCORED}
            GROUP BY side.team_id
            UNION ALL
            SELECT team_id, wins + losses FROM {{schema}}.league_standings
            WHERE season = $1 AND $2 = 'Regular Season'
          ) counted GROUP BY team_id
        ), players AS (
          SELECT stats.*,
            COALESCE(s.team_games, (SELECT max(team_games) FROM scheduled)) AS team_games
          FROM ({source}) stats LEFT JOIN scheduled s USING (team_id)
        ), ranked AS (
          SELECT *, ({value})::float8 AS stat_value,
            rank() OVER (ORDER BY round(({value})::numeric, 4) DESC) AS rank
          FROM players WHERE ({value}) IS NOT NULL AND ({qualified})
        )
        SELECT r.*, t.abbreviation, p.full_name AS player_name
        FROM ranked r
        LEFT JOIN {{schema}}.teams t ON t.team_id = r.team_id
        LEFT JOIN {{schema}}.players p ON p.player_id = r.player_id
        ORDER BY r.rank, p.full_name LIMIT $5
        """,
        season,
        season_type,
        season_year(season),
        GAME_TYPE_DIGITS[season_type],
        limit,
    )
    leaders = []
    for row in rows:
        games = int(row["games"])
        scale, digits = (games, 0) if totals else (1, 1)
        stats = {
            stat: None if row[stat] is None else round_half_up(row[stat] * scale, digits)
            for stat in _STAT_COLUMNS.values()
        }
        leaders.append(
            {
                **stats,
                "player_id": int(row["player_id"]),
                "rank": row["rank"],
                "player_name": row["player_name"] or f"Player {row['player_id']}",
                "team_id": row["team_id"],
                "team_abbreviation": team_identity(row["team_id"], season, row)["abbreviation"],
                "games_played": games,
                "stat_value": round_half_up(
                    row["stat_value"], 3 if category in _SHOT_COLUMNS else digits
                ),
                "stat_category": category,
            }
        )
    return leaders


async def fetch_league_leaders(
    database: DatabaseClient,
    *,
    season: str,
    season_type: str,
    per_mode: str,
    stat_category: str,
    limit: int,
) -> dict[str, Any]:
    """Published leader rows when stored, otherwise leaders derived from player stats."""
    stored = await database.fetch(
        """
        SELECT * FROM {schema}.league_leader_rows
        WHERE season = $1 AND season_type = $2 AND per_mode = $3 AND stat_category = $4
          AND stat_value IS NOT NULL
        ORDER BY rank, player_name LIMIT $5
        """,
        season,
        season_type,
        per_mode,
        stat_category,
        limit,
    )
    if stored:
        rows = [
            {
                **row,
                "player_id": int(row["player_id"]),
                "player_name": row["player_name"] or f"Player {row['player_id']}",
                "games_played": row["games_played"] or 0,
            }
            for row in stored
        ]
        return {"rows": rows, "total": len(rows), "note": None}
    query: dict[str, Any] = {
        "season": season,
        "season_type": season_type,
        "per_mode": per_mode,
        "category": stat_category,
        "limit": limit,
    }
    rows = []
    if stat_category in _MINIMUM_TOTALS:
        rows = await _derive_leaders(database, _FROM_SEASON_STATS, **query)
    if not rows:
        rows = await _derive_leaders(database, _FROM_BOX_SCORES, **query)
    return {"rows": rows, "total": len(rows), "note": leader_note(stat_category, per_mode)}


_TEAM_SUMS = {
    "fgm": "field_goals_made",
    "fga": "field_goals_attempted",
    "tpm": "three_point_made",
    "tpa": "three_point_attempted",
    "ftm": "free_throws_made",
    "fta": "free_throws_attempted",
    "oreb": "offensive_rebounds",
    "reb": "rebounds",
    "ast": "assists",
    "stl": "steals",
    "blk": "blocks",
    "tov": "turnovers",
}
_TEAM_STATS_SQL = f"""
  WITH played AS (
    SELECT g.game_id, g.home_team_id, g.away_team_id, g.home_team_score, g.away_team_score
    FROM {{schema}}.games g
    WHERE g.season = $1 AND {GAME_TYPE} = '{GAME_TYPE_DIGITS["Regular Season"]}' AND {SCORED}
  ), box AS (
    SELECT p.game_id, p.team_id,
      {", ".join(f"sum(p.{column}) AS {name}" for name, column in _TEAM_SUMS.items())}
    FROM played JOIN {{schema}}.boxscore_players p USING (game_id)
    GROUP BY p.game_id, p.team_id
  ), possession AS (
    SELECT *, fga - oreb + tov + 0.44 * fta AS possessions FROM box
  ), sides AS (
    SELECT game_id, side.* FROM played CROSS JOIN LATERAL (VALUES
      (home_team_id, away_team_id, home_team_score, away_team_score),
      (away_team_id, home_team_id, away_team_score, home_team_score)
    ) side(team_id, opponent_id, points, allowed)
  ), totals AS (
    SELECT s.team_id, count(*)::float8 AS games,
      count(*) FILTER (WHERE s.points > s.allowed) AS wins,
      sum(s.points)::float8 AS points, sum(s.allowed)::float8 AS allowed,
      count(b.game_id)::float8 AS box_games,
      {", ".join(f"sum(b.{name})::float8 AS {name}" for name in _TEAM_SUMS)},
      sum((b.possessions + o.possessions) / 2)::float8 AS possessions,
      sum(s.points) FILTER (WHERE o.possessions IS NOT NULL)::float8 AS rated_points,
      sum(s.allowed) FILTER (WHERE o.possessions IS NOT NULL)::float8 AS rated_allowed
    FROM sides s
    LEFT JOIN possession b ON b.game_id = s.game_id AND b.team_id = s.team_id
    LEFT JOIN possession o ON o.game_id = s.game_id AND o.team_id = s.opponent_id
      AND b.game_id IS NOT NULL
    GROUP BY s.team_id
  )
  SELECT totals.*, t.abbreviation, t.city, t.name, adv.ortg, adv.drtg, adv.netrtg,
    EXISTS (
      SELECT 1 FROM {{schema}}.team_advanced_stats WHERE season = $2 AND ortg IS NOT NULL
    ) AS has_ratings
  FROM totals
  JOIN {{schema}}.teams t USING (team_id)
  LEFT JOIN {{schema}}.team_advanced_stats adv
    ON adv.team_id = totals.team_id AND adv.season = $2
  WHERE totals.box_games > 0
  ORDER BY wins / games DESC, points - allowed DESC, t.city
"""


def _ratio(numerator: float | None, denominator: float | None) -> float | None:
    return numerator / denominator if numerator is not None and denominator else None


def _rounded(value: float | None, digits: int) -> float | None:
    return None if value is None else round_half_up(value, digits)


async def fetch_team_stats(
    database: DatabaseClient, *, season: str, measure: str, per_mode: str
) -> Any:
    """Regular-season team stats from games and box scores, best record first.

    Ratings come from team_advanced_stats when the season has them. Otherwise they are
    the usual estimate: points per 100 possessions, with FGA - OREB + TOV + 0.44 * FTA
    possessions averaged over both teams. Seasons without box scores, and four factors,
    fall back to the snapshot the ingestion workers store.
    """
    rows = []
    if measure != "FourFactors":
        rows = await database.fetch(_TEAM_STATS_SQL, season_year(season), season)
    if not rows:
        return await fetch_observed_api_snapshot(
            database, team_stats_key(season, measure, per_mode)
        )
    # Player lines miss the turnovers charged to a team, such as shot clock violations, so use
    # the published average for a team whose snapshot covers the same games.
    base_key = team_stats_key(season, "Base", "PerGame")
    snapshot = (await fetch_observed_api_snapshot(database, base_key)).data
    published = {
        (line.get("team_id"), line.get("games_played")): line.get("turnovers")
        for line in snapshot or []
    }
    for row in rows:
        turnovers = published.get((row["team_id"], int(row["games"])))
        if turnovers is not None:
            row["tov"] = round(turnovers * row["box_games"])
    return [_team_stats_row(row, season, totals=per_mode == "Totals") for row in rows]


def _team_stats_row(row: dict[str, Any], season: str, *, totals: bool) -> dict[str, Any]:
    games, box_games = row["games"], row["box_games"]
    team = team_identity(row["team_id"], season, row)

    def shown(value: float | None, over: float) -> float | None:
        return value if totals else _rounded(_ratio(value, over), 1)

    ratings = (row["ortg"], row["drtg"], row["netrtg"])
    if not row["has_ratings"]:
        offense = _ratio(row["rated_points"], row["possessions"])
        defense = _ratio(row["rated_allowed"], row["possessions"])
        if offense is not None and defense is not None:
            ratings = (offense * 100, defense * 100, (offense - defense) * 100)
    return {
        "team_id": row["team_id"],
        "team_abbreviation": team["abbreviation"] or "",
        "team_name": f"{team['city'] or ''} {team['name'] or ''}".strip(),
        "games_played": int(games),
        "wins": row["wins"],
        "losses": int(games) - row["wins"],
        "win_pct": round_half_up(row["wins"] / games, 3),
        "points": shown(row["points"], games),
        "points_allowed": shown(row["allowed"], games),
        "plus_minus": shown(row["points"] - row["allowed"], games),
        "field_goal_pct": _rounded(_ratio(row["fgm"], row["fga"]), 3) or 0.0,
        "three_point_pct": _rounded(_ratio(row["tpm"], row["tpa"]), 3),
        "free_throw_pct": _rounded(_ratio(row["ftm"], row["fta"]), 3),
        "rebounds": shown(row["reb"], box_games) or 0.0,
        "assists": shown(row["ast"], box_games) or 0.0,
        "steals": shown(row["stl"], box_games),
        "blocks": shown(row["blk"], box_games),
        "turnovers": shown(row["tov"], box_games),
        "offensive_rating": _rounded(ratings[0], 1),
        "defensive_rating": _rounded(ratings[1], 1),
        "net_rating": _rounded(ratings[2], 1),
    }
