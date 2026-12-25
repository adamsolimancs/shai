"""DB-backed fetch helpers for serving cache endpoints."""

from __future__ import annotations

import json
import re
from datetime import UTC, date, datetime, timedelta
from typing import Any, Literal

from ..cache_helpers import ObservedData, source_observed_at
from ..database import DatabaseClient as SupabaseClient
from ..franchises import (
    GAME_TYPE_DIGITS,
    SEASON_TYPE_BY_DIGIT,
    former_team_id,
    nba_today,
    season_for_date,
    season_label,
    season_year,
    team_identity,
)
from ..serving_cache import is_tipoff_time
from ..utils import fold_name, round_half_up

# SQL twin of utils.fold_name.
FOLDED_NAME = (
    "translate(lower(regexp_replace(normalize({}, NFD), '[\\u0300-\\u036f]', '', 'g')), "
    "'đøłı', 'doli')"
)
# How well known a player is, for ranking people who match the same search:
# career points in thousands, two for each All-Star game, five for each MVP award, and the
# scoring average of anyone who has played since `season`. Pass last season for it, so that
# October does not make every player inactive.
PROMINENCE = """
  SELECT COALESCE(career.points, 0) / 1000.0 + COALESCE(career.recent, 0)
    + COALESCE(honors.value, 0) AS prominence
  FROM (
    SELECT sum(s.points) AS points, max(s.points_pg) FILTER (WHERE s.season >= {season}) AS recent
    FROM {{schema}}.player_season_stats s
    WHERE s.player_id = {player} AND s.season_type = 'Regular Season'
  ) career, (
    SELECT sum(CASE a.description WHEN 'NBA All-Star' THEN 2
      WHEN 'NBA Most Valuable Player' THEN 5 END) AS value
    FROM {{schema}}.player_awards a WHERE a.player_id = {player}
  ) honors
"""
# A row without minutes is a player who dressed but did not enter the game.
PLAYED = "NULLIF(p.minutes, '') IS NOT NULL"
GAME_TYPE = "substr(g.game_id, 3, 1)"
SCORED = "COALESCE(g.home_team_score, 0) + COALESCE(g.away_team_score, 0) > 0"


def _parse_json(value: Any, default: Any) -> Any:
    if value is None:
        return default
    if isinstance(value, (dict, list)):
        return value
    if isinstance(value, str):
        try:
            return json.loads(value)
        except ValueError:
            return default
    return default


def _parse_list(value: Any) -> list[str]:
    parsed = _parse_json(value, [])
    if isinstance(parsed, list):
        cleaned: list[str] = []
        for item in parsed:
            if item is None:
                continue
            text = str(item).strip()
            if text:
                cleaned.append(text)
        return cleaned
    if isinstance(parsed, str):
        text = parsed.strip()
        return [text] if text else []
    if parsed is None:
        return []
    return [str(parsed)]


def _parse_dict(value: Any) -> dict[str, str]:
    parsed = _parse_json(value, {})
    if not isinstance(parsed, dict):
        return {}
    cleaned: dict[str, str] = {}
    for key, item in parsed.items():
        if item is None:
            continue
        text = str(item).strip()
        if text:
            cleaned[str(key)] = text
    return cleaned


def _parse_game_date(value: Any) -> date | None:
    if isinstance(value, date):
        return value
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, str):
        cleaned = value.strip()
        if "T" in cleaned:
            cleaned = cleaned.split("T", maxsplit=1)[0]
        try:
            return date.fromisoformat(cleaned)
        except ValueError:
            return None
    return None


def _age_on(birthdate: date | None, day: date) -> int | None:
    if birthdate is None:
        return None
    years = day.year - birthdate.year - ((day.month, day.day) < (birthdate.month, birthdate.day))
    return years if years >= 0 else None


def _coerce_float(value: Any) -> float | None:
    try:
        if value is None or value == "":
            return None
        number = float(value)
    except (TypeError, ValueError):
        return None
    if number != number or number in (float("inf"), float("-inf")):
        return None
    return number


def _coerce_int(value: Any) -> int | None:
    try:
        if value is None or value == "":
            return None
        return int(value)
    except (TypeError, ValueError):
        return None


def _first_non_empty_text(*values: Any) -> str | None:
    for value in values:
        if value is None:
            continue
        text = str(value).strip()
        if text:
            return text
    return None


def _normalize_username(value: Any) -> str | None:
    text = _first_non_empty_text(value)
    return text.lower() if text else None


def _parse_minutes(value: Any) -> float:
    if value is None:
        return 0.0
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        trimmed = value.strip()
        if not trimmed:
            return 0.0
        if ":" in trimmed:
            parts = trimmed.split(":")
            if len(parts) >= 2:
                try:
                    minutes = int(parts[0])
                    seconds = int(parts[1])
                    if minutes < 0 or seconds < 0:
                        return 0.0
                    return minutes + seconds / 60.0
                except ValueError:
                    return 0.0
        try:
            return float(trimmed)
        except ValueError:
            return 0.0
    return 0.0


async def fetch_supported_seasons(supabase: SupabaseClient) -> list[int]:
    """Start years of the seasons with games, oldest first, without future schedules."""
    rows = await supabase.fetch(
        "SELECT DISTINCT season FROM {schema}.games WHERE season <= $1 ORDER BY season",
        season_year(season_for_date(nba_today())),
    )
    return [row["season"] for row in rows]


async def fetch_teams(supabase: SupabaseClient) -> list[dict[str, Any]]:
    return await supabase.fetch(
        "SELECT team_id AS id, abbreviation, city, name, conference, division "
        "FROM {schema}.teams ORDER BY city, name"
    )


async def fetch_league_standings(supabase: SupabaseClient, season: str) -> list[dict[str, Any]]:
    rows = await supabase.fetch(
        """
        SELECT s.*, t.abbreviation, t.city, t.name
        FROM {schema}.league_standings s LEFT JOIN {schema}.teams t USING (team_id)
        WHERE s.season = $1
        ORDER BY s.conference_rank, s.win_pct DESC, s.team_id
        """,
        season,
    )
    results = []
    for row in rows:
        team = team_identity(row["team_id"], season, row)
        results.append(
            {
                **row,
                "team_name": team["name"] or "",
                "team_city": team["city"] or "",
                "team_abbreviation": team["abbreviation"],
                "wins": row["wins"] or 0,
                "losses": row["losses"] or 0,
                "win_pct": row["win_pct"] or 0.0,
            }
        )
    return results


async def fetch_team_details(supabase: SupabaseClient, team_id: int) -> dict[str, Any] | None:
    rows = await supabase.fetch(
        """
        SELECT d.*, t.team_id, t.abbreviation, t.name, t.city
        FROM {schema}.teams t LEFT JOIN {schema}.team_details d USING (team_id)
        WHERE t.team_id = $1
        """,
        team_id,
    )
    if not rows:
        return None
    row = rows[0]
    return {
        "team_id": team_id,
        "abbreviation": row["abbreviation"],
        "nickname": row["name"],
        "city": row["city"],
        "year_founded": _coerce_int(row["year_founded"]),
        "arena": row["arena"],
        "arena_capacity": row["arena_capacity"],
        "owner": row["owner"],
        "general_manager": row["general_manager"],
        "head_coach": row["head_coach"],
        "dleague_affiliation": row["dleague_affiliation"],
        "championships": _parse_list(row["championships"]),
        "conference_titles": _parse_list(row["conference_titles"]),
        "division_titles": _parse_list(row["division_titles"]),
        "hall_of_famers": _parse_list(row["hall_of_famers"]),
        "retired_numbers": _parse_list(row["retired_numbers"]),
        "social_sites": _parse_dict(row["social_sites"]),
    }


async def fetch_observed_api_snapshot(supabase: SupabaseClient, cache_key: str) -> ObservedData:
    row = await supabase.select_one("api_snapshots", filters={"cache_key": f"eq.{cache_key}"})
    if not row:
        return ObservedData(None, None)
    payload = row.get("payload")
    if isinstance(payload, str):
        try:
            payload = json.loads(payload)
        except ValueError:
            payload = None
    return ObservedData(payload, source_observed_at(row))


async def fetch_news_articles(
    supabase: SupabaseClient,
    *,
    limit: int,
) -> list[dict[str, Any]]:
    rows = await supabase.fetch(
        "SELECT * FROM {schema}.news_articles ORDER BY published_at DESC NULLS LAST LIMIT $1",
        limit,
    )
    return [
        {
            "id": _first_non_empty_text(row.get("id")) or "",
            "source": _first_non_empty_text(row.get("source")) or "Unknown",
            "title": _first_non_empty_text(row.get("title")) or "Untitled",
            "summary": _first_non_empty_text(row.get("summary")) or "",
            "url": _first_non_empty_text(row.get("url")) or "",
            "published_at": _first_non_empty_text(row.get("published_at"))
            or datetime.utcnow().isoformat(),
            "image_url": _first_non_empty_text(row.get("image_url")),
        }
        for row in rows
        if _first_non_empty_text(row.get("id")) and _first_non_empty_text(row.get("url"))
    ]


_LEGACY_AUTH_USER_ID = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.IGNORECASE
)


def _user_account(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "auth_user_id": _first_non_empty_text(row.get("auth_user_id")) or "",
        "email": _first_non_empty_text(row.get("email")) or "",
        "name": _first_non_empty_text(row.get("name")),
        "username": _normalize_username(row.get("username")),
    }


async def fetch_user_account_by_auth_user_id(
    supabase: SupabaseClient,
    *,
    auth_user_id: str,
) -> dict[str, Any] | None:
    normalized_auth_user_id = _first_non_empty_text(auth_user_id)
    if not normalized_auth_user_id:
        return None
    row = await supabase.select_one(
        "user_accounts",
        filters={"auth_user_id": f"eq.{normalized_auth_user_id}"},
    )
    return _user_account(row) if row else None


async def fetch_user_account_by_username(
    supabase: SupabaseClient,
    *,
    username: str,
) -> dict[str, Any] | None:
    normalized_username = _normalize_username(username)
    if not normalized_username:
        return None
    row = await supabase.select_one(
        "user_accounts",
        filters={"username": f"eq.{normalized_username}"},
    )
    return _user_account(row) if row else None


async def _claim_legacy_user_account(
    supabase: SupabaseClient,
    *,
    auth_user_id: str,
    email: str,
) -> dict[str, Any] | None:
    row = await supabase.select_one("user_accounts", filters={"email": f"eq.{email}"})
    legacy_auth_user_id = _first_non_empty_text(row.get("auth_user_id")) if row else None
    if not legacy_auth_user_id or not _LEGACY_AUTH_USER_ID.fullmatch(legacy_auth_user_id):
        return None
    rows = await supabase.update(
        "user_accounts",
        {"auth_user_id": auth_user_id, "updated_at": datetime.now(UTC).isoformat()},
        filters={"auth_user_id": f"eq.{legacy_auth_user_id}"},
    )
    return _user_account(rows[0]) if rows else None


async def upsert_user_account(
    supabase: SupabaseClient,
    *,
    auth_user_id: str,
    email: str,
    email_verified: bool = False,
    name: str | None = None,
    username: str | None = None,
) -> dict[str, Any]:
    normalized_auth_user_id = _first_non_empty_text(auth_user_id)
    normalized_email = _first_non_empty_text(email)
    if not normalized_auth_user_id or not normalized_email:
        raise ValueError("auth_user_id and email are required")
    normalized_email = normalized_email.lower()

    existing = await fetch_user_account_by_auth_user_id(
        supabase,
        auth_user_id=normalized_auth_user_id,
    )
    if existing is None and email_verified:
        existing = await _claim_legacy_user_account(
            supabase,
            auth_user_id=normalized_auth_user_id,
            email=normalized_email,
        )

    row: dict[str, Any] = {
        "auth_user_id": normalized_auth_user_id,
        "email": normalized_email,
        "updated_at": datetime.now(UTC).isoformat(),
    }
    if not (existing and existing["name"]):
        row["name"] = _first_non_empty_text(name)
    if not (existing and existing["username"]):
        row["username"] = _normalize_username(username)
    await supabase.upsert("user_accounts", [row], on_conflict="auth_user_id")

    account = await fetch_user_account_by_auth_user_id(
        supabase,
        auth_user_id=normalized_auth_user_id,
    )
    return account or _user_account({**(existing or {}), **row})


async def update_user_account_profile(
    supabase: SupabaseClient,
    *,
    auth_user_id: str,
    name: str | None,
    username: str | None,
) -> dict[str, Any] | None:
    normalized_auth_user_id = _first_non_empty_text(auth_user_id)
    if not normalized_auth_user_id:
        return None
    rows = await supabase.update(
        "user_accounts",
        {
            "name": _first_non_empty_text(name),
            "username": _normalize_username(username),
            "updated_at": datetime.now(UTC).isoformat(),
        },
        filters={"auth_user_id": f"eq.{normalized_auth_user_id}"},
    )
    return _user_account(rows[0]) if rows else None


async def store_api_snapshot(supabase: SupabaseClient, cache_key: str, payload: Any) -> None:
    observed_at = source_observed_at(payload)
    await supabase.upsert(
        "api_snapshots",
        [
            {
                "cache_key": cache_key,
                "payload": json.dumps(payload, default=str),
                "updated_at": datetime.utcnow().isoformat(),
                "observed_at": observed_at.isoformat() if observed_at else None,
            }
        ],
        on_conflict="cache_key",
    )


def _split_name(full_name: str | None) -> tuple[str, str]:
    if not full_name:
        return "", ""
    parts = full_name.strip().split()
    if not parts:
        return "", ""
    if len(parts) == 1:
        return parts[0], ""
    return parts[0], " ".join(parts[1:])


async def fetch_players(
    supabase: SupabaseClient,
    *,
    active: bool | None = None,
    search: str | None = None,
    page: int = 1,
    page_size: int = 50,
) -> dict[str, Any]:
    """One page of the player directory as ``rows`` and ``total``."""
    rows = await supabase.fetch(
        f"""
        WITH filtered AS (
          SELECT p.player_id, p.full_name, p.current_team_id, lower(p.is_active) = 'true' AS active
          FROM {{schema}}.players p
          WHERE p.full_name <> ''
            AND ($1::boolean IS NULL OR (lower(COALESCE(p.is_active, '')) = 'true') = $1)
            AND ($2 = '' OR strpos({FOLDED_NAME.format("p.full_name")}, $2) > 0)
        ), page AS (
          SELECT * FROM filtered ORDER BY full_name, player_id LIMIT $4 OFFSET $5
        )
        SELECT n.total, page.*, t.team_id, t.abbreviation
        FROM (SELECT count(*) AS total FROM filtered) n
        LEFT JOIN page ON true
        LEFT JOIN {{schema}}.player_info i ON i.player_id = page.player_id
        LEFT JOIN {{schema}}.player_season_stats s ON s.player_id = page.player_id
          AND s.season = $3 AND s.season_type = 'Regular Season'
        LEFT JOIN {{schema}}.teams t ON page.active
          AND t.team_id = COALESCE(page.current_team_id, s.team_id, i.team_id)
        ORDER BY page.full_name, page.player_id
        """,
        active,
        fold_name(search or ""),
        season_for_date(nba_today()),
        page_size,
        (page - 1) * page_size,
    )
    players = []
    for row in rows:
        player_id = _coerce_int(row["player_id"])
        if player_id is None:
            continue
        first_name, last_name = _split_name(row["full_name"])
        players.append(
            {
                "id": player_id,
                "first_name": first_name,
                "last_name": last_name,
                "full_name": row["full_name"],
                "team_id": row["team_id"],
                "team_abbreviation": row["abbreviation"],
                "is_active": bool(row["active"]),
            }
        )
    return {"rows": players, "total": rows[0]["total"]}


async def fetch_player_bio(
    supabase: SupabaseClient,
    *,
    player_id: int,
) -> dict[str, Any] | None:
    rows = await supabase.fetch(
        """
        SELECT p.height, p.weight, p.draft_year, NULLIF(p.draft_pick, '') AS draft_pick,
          COALESCE(NULLIF(p.college, ''), NULLIF(i.school, '')) AS college,
          COALESCE(NULLIF(p.country, ''), NULLIF(i.country, '')) AS country
        FROM {schema}.players p LEFT JOIN {schema}.player_info i USING (player_id)
        WHERE p.player_id = $1
        """,
        str(player_id),
    )
    return rows[0] if rows else None


async def fetch_player_info(
    supabase: SupabaseClient,
    *,
    player_id: int,
) -> dict[str, Any] | None:
    """Biography first, then the player directory and season stats for whatever it lacks."""
    rows = await supabase.fetch(
        """
        SELECT i.*, p.player_id, p.full_name, p.draft_year,
          lower(p.is_active) = 'true' AS active,
          COALESCE(NULLIF(i.school, ''), NULLIF(p.college, '')) AS school,
          COALESCE(NULLIF(i.country, ''), NULLIF(p.country, '')) AS country,
          t.team_id, t.name AS team_name, t.abbreviation AS team_abbreviation,
          played.first_season, played.last_season,
          (SELECT min(season) FROM {schema}.player_season_stats) AS earliest_season
        FROM {schema}.players p
        LEFT JOIN {schema}.player_info i USING (player_id)
        LEFT JOIN LATERAL (
          SELECT min(season) AS first_season, max(season) AS last_season,
            max(team_id) FILTER (WHERE season = $2) AS team_id
          FROM {schema}.player_season_stats
          WHERE player_id = p.player_id AND season_type = 'Regular Season'
        ) played ON true
        LEFT JOIN {schema}.teams t ON lower(p.is_active) = 'true'
          AND t.team_id = COALESCE(p.current_team_id, played.team_id, i.team_id)
        WHERE p.player_id = $1
        """,
        str(player_id),
        season_for_date(nba_today()),
    )
    if not rows:
        return None
    row = rows[0]
    first_name, last_name = _split_name(row["full_name"])
    birthdate = _parse_game_date(row["birthdate"])
    first_year, last_year = (
        season_year(value) if value else None for value in (row["first_season"], row["last_season"])
    )
    # Stats start at some season for everyone, so that season only proves a debut for a
    # player who was drafted then.
    if row["first_season"] == row["earliest_season"] and first_year != row["draft_year"]:
        first_year = None
    active = row["active"]
    return {
        "player_id": player_id,
        "display_name": _first_non_empty_text(row["display_name"], row["full_name"]) or "Unknown",
        "first_name": _first_non_empty_text(row["first_name"], first_name),
        "last_name": _first_non_empty_text(row["last_name"], last_name),
        "position": _first_non_empty_text(row["position"]),
        "jersey": _first_non_empty_text(row["jersey"]),
        "birthdate": birthdate,
        "age": _age_on(birthdate, nba_today()) if birthdate else row["age"],
        "school": row["school"],
        "country": row["country"],
        "season_experience": row["season_experience"],
        "roster_status": _first_non_empty_text(
            row["roster_status"], None if active is None else "Active" if active else "Inactive"
        ),
        "from_year": _coerce_int(row["from_year"]) or first_year,
        "to_year": max(filter(None, (row["to_year"], last_year)), default=None),
        "team_id": row["team_id"],
        "team_name": row["team_name"],
        "team_abbreviation": row["team_abbreviation"],
    }


async def fetch_player_awards(
    supabase: SupabaseClient,
    *,
    player_id: int,
) -> list[dict[str, Any]]:
    return await supabase.fetch(
        """
        SELECT season, description, subtype1, month, all_nba_team_number
        FROM {schema}.player_awards WHERE player_id = $1 ORDER BY season DESC, description
        """,
        str(player_id),
    )


_SEASON_STAT_COLUMNS = """
  s.games_played, s.games_started, s.minutes_pg AS minutes, s.points_pg AS points,
  s.rebounds_pg AS rebounds, s.assists_pg AS assists, s.steals_pg AS steals,
  s.blocks_pg AS blocks, s.field_goal_pct_pg AS field_goal_pct,
  s.three_point_pct_pg AS three_point_pct, s.free_throw_pct_pg AS free_throw_pct,
  s.true_shooting_pct_pg AS true_shooting_pct
"""
_COUNTING_STATS = ("minutes", "points", "rebounds", "assists", "steals", "blocks")


# Minutes are "MM:SS" or whole minutes.
BOX_MINUTES = """
  CASE WHEN p.minutes ~ '^[0-9]+(:[0-9]+)?$' THEN split_part(p.minutes, ':', 1)::float8
    + COALESCE(NULLIF(split_part(p.minutes, ':', 2), '')::float8, 0) / 60 END
"""


_TOTAL_COLUMNS = ", ".join(f"s.{stat} AS total_{stat}" for stat in _COUNTING_STATS)


def _season_totals(row: dict[str, Any]) -> dict[str, float | None]:
    """The league's season totals, or an estimate from one-decimal averages without them."""

    def total(stat: str) -> float | None:
        exact, average = row[f"total_{stat}"], row[stat]
        if exact is None and average is None:
            return None
        return float(round(average * (row["games_played"] or 0) if exact is None else exact))

    return {stat: total(stat) for stat in _COUNTING_STATS}


async def fetch_player_career(
    supabase: SupabaseClient,
    *,
    player_id: int,
    season_type: str,
) -> list[dict[str, Any]]:
    rows = await supabase.fetch(
        f"""
        SELECT s.season AS season_id, s.team_id, t.abbreviation, s.player_age, i.birthdate,
          {_SEASON_STAT_COLUMNS}, {_TOTAL_COLUMNS}
        FROM {{schema}}.player_season_stats s
        LEFT JOIN {{schema}}.teams t USING (team_id)
        LEFT JOIN {{schema}}.player_info i ON i.player_id = s.player_id
        WHERE s.player_id = $1 AND s.season_type = $2
        ORDER BY s.season DESC
        """,
        str(player_id),
        season_type,
    )
    results = []
    for row in rows:
        season, games = row["season_id"], row["games_played"] or 0
        birthdate = _parse_game_date(row["birthdate"])
        averages = {f"{stat}_per_game": row[stat] for stat in _COUNTING_STATS}
        totals = _season_totals(row)
        results.append(
            {
                **row,
                **averages,
                **totals,
                "points": totals["points"] or 0.0,
                "team_abbreviation": team_identity(row["team_id"], season, row)["abbreviation"],
                "player_age": row["player_age"]
                or _age_on(birthdate, date(season_year(season) + 1, 2, 1)),
                "games_played": games,
            }
        )
    return results


async def fetch_player_stats(
    supabase: SupabaseClient,
    *,
    season: str,
    season_type: str,
    team_id: int | None,
    per_mode: str = "PerGame",
    page: int = 1,
    page_size: int = 50,
) -> dict[str, Any]:
    """One page of season averages (or totals), top scorers first, as rows and total."""
    totals = per_mode == "Totals"
    args = [season, season_type, team_id, page_size, (page - 1) * page_size]
    value = "COALESCE(s.points, s.points_pg * s.games_played)" if totals else "s.points_pg"
    rows = await supabase.fetch(
        f"""
        WITH filtered AS (
          SELECT s.*, {value} AS rank_value
          FROM {{schema}}.player_season_stats s
          WHERE s.season = $1 AND s.season_type = $2 AND ($3::bigint IS NULL OR s.team_id = $3)
        ), page AS (
          SELECT * FROM filtered ORDER BY rank_value DESC NULLS LAST, player_id
          LIMIT $4 OFFSET $5
        )
        SELECT n.total, s.player_id, s.team_id, t.abbreviation, {_SEASON_STAT_COLUMNS},
          {_TOTAL_COLUMNS},
          COALESCE(NULLIF(p.full_name, ''), NULLIF(i.display_name, '')) AS player_name
        FROM (SELECT count(*) AS total FROM filtered) n
        LEFT JOIN page s ON true
        LEFT JOIN {{schema}}.players p ON p.player_id = s.player_id
        LEFT JOIN {{schema}}.player_info i ON i.player_id = s.player_id
        LEFT JOIN {{schema}}.teams t ON t.team_id = s.team_id
        ORDER BY s.rank_value DESC NULLS LAST, s.player_id
        """,
        *args,
    )
    players = []
    for row in rows:
        player_id = _coerce_int(row["player_id"])
        if player_id is None:
            continue
        stats = _season_totals(row) if totals else {stat: row[stat] for stat in _COUNTING_STATS}
        players.append(
            {
                **row,
                **stats,
                "points": stats["points"] or 0.0,
                "player_id": player_id,
                "player_name": row["player_name"] or f"Player {player_id}",
                "team_abbreviation": team_identity(row["team_id"], season, row)["abbreviation"],
            }
        )
    return {"rows": players, "total": rows[0]["total"]}


async def fetch_recent_slates(supabase: SupabaseClient, days: int = 3) -> dict[str, Any]:
    """The last days with box scores, each player beside their average before that day.

    The average covers the regular season so far. A player has at most one game a day, so
    the rows before a line are the games before its date.
    """
    rows = await supabase.fetch(
        f"""
        WITH days AS (
          SELECT g.date, max(g.season) AS season FROM {{schema}}.games g
          WHERE {SCORED} AND {GAME_TYPE} NOT IN ('1', '3') AND EXISTS (
            SELECT 1 FROM {{schema}}.boxscore_players p WHERE p.game_id = g.game_id AND {PLAYED})
          GROUP BY g.date ORDER BY g.date DESC LIMIT $1
        ), lines AS (
          SELECT g.date, g.season, g.home_team_id, g.away_team_id, g.home_team_name,
            g.away_team_name, g.home_team_score, g.away_team_score, p.*,
            {PLAYED} AS played, floor({BOX_MINUTES})::int AS whole_minutes,
            count(*) FILTER (WHERE {GAME_TYPE} = '2' AND {PLAYED}) OVER before AS previous_games,
            sum(p.points) FILTER (WHERE {GAME_TYPE} = '2' AND {PLAYED}) OVER before
              AS previous_points
          FROM {{schema}}.games g JOIN {{schema}}.boxscore_players p USING (game_id)
          WHERE g.season IN (SELECT season FROM days) AND {SCORED}
          WINDOW before AS (PARTITION BY g.season, p.player_id ORDER BY g.date
            ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)
        )
        SELECT l.*, COALESCE(NULLIF(l.player_name, ''), n.full_name) AS name,
          t.abbreviation, h.name AS home_name, a.name AS away_name
        FROM lines l
        LEFT JOIN {{schema}}.players n USING (player_id)
        LEFT JOIN {{schema}}.teams t ON t.team_id = l.team_id
        LEFT JOIN {{schema}}.teams h ON h.team_id = l.home_team_id
        LEFT JOIN {{schema}}.teams a ON a.team_id = l.away_team_id
        WHERE l.date IN (SELECT date FROM days)
        ORDER BY l.date DESC, l.game_id, l.points DESC NULLS LAST, l.player_id
        """,
        days,
    )
    slates: dict[str, dict[str, Any]] = {}
    for row in rows:
        season = season_label(row["season"])
        games = slates.setdefault(row["date"][:10], {})
        if row["game_id"] not in games:
            home, away = (
                row[f"{side}_team_name"]
                or team_identity(row[f"{side}_team_id"], season, {"name": row[f"{side}_name"]})[
                    "name"
                ]
                for side in ("home", "away")
            )
            games[row["game_id"]] = {
                "id": row["game_id"],
                "away": away,
                "awayScore": row["away_team_score"],
                "home": home,
                "homeScore": row["home_team_score"],
                "players": [],
                "didNotPlay": [],
            }
        game = games[row["game_id"]]
        player = {
            "id": row["player_id"],
            "name": row["name"] or f"Player {row['player_id']}",
            "team": team_identity(row["team_id"], season, row)["abbreviation"],
        }
        if not row["played"]:
            game["didNotPlay"].append(player)
            continue
        game["players"].append(
            {
                **player,
                "minutes": row["whole_minutes"],
                **{stat: row[stat] for stat in _COUNTING_STATS if stat != "minutes"},
                "fg": [row["field_goals_made"], row["field_goals_attempted"]],
                "three": [row["three_point_made"], row["three_point_attempted"]],
                "ft": [row["free_throws_made"], row["free_throws_attempted"]],
                "previousGames": row["previous_games"],
                "previousPoints": row["previous_points"],
            }
        )
    return {
        "slates": [{"date": day, "games": list(games.values())} for day, games in slates.items()]
    }


def _game_row(row: dict[str, Any], season: str) -> dict[str, Any]:
    home_score, away_score, status = (
        row["home_team_score"],
        row["away_team_score"],
        row["status"],
    )
    played = bool((home_score or 0) + (away_score or 0))
    if not played and (not status or is_tipoff_time(status)):
        # The schedule stores 0-0 before tipoff; an unplayed game has no score.
        home_score = away_score = None
    if not status:
        upcoming = row["date"] >= nba_today().isoformat()
        status = "Final" if played else "Scheduled" if upcoming else None
    home, away = (
        team_identity(
            row[f"{side}_team_id"],
            season,
            {"abbreviation": row[f"{side}_abbreviation"], "name": row[f"{side}_name"]},
        )
        for side in ("home", "away")
    )
    return {
        "game_id": row["game_id"],
        "date": row["date"][:10],
        "start_time": row["start_time"],
        "home_team_id": row["home_team_id"],
        "home_team_name": row["home_team_name"] or home["name"] or "",
        "home_team_abbreviation": home["abbreviation"],
        "home_team_score": home_score,
        "away_team_id": row["away_team_id"],
        "away_team_name": row["away_team_name"] or away["name"] or "",
        "away_team_abbreviation": away["abbreviation"],
        "away_team_score": away_score,
        "season": season,
        "season_type": SEASON_TYPE_BY_DIGIT.get(row["game_id"][2:3]),
        "location": row["location"],
        "status": status,
        "observed_at": row["observed_at"],
    }


def _result(points: int | None, opponent_points: int | None) -> str | None:
    if points is None or opponent_points is None or points == opponent_points:
        return None
    return "W" if points > opponent_points else "L"


def _team_game_row(row: dict[str, Any], season: str) -> dict[str, Any]:
    game = _game_row(row, season)
    is_home = row["team_id"] == row["home_team_id"]
    own, other = ("home", "away") if is_home else ("away", "home")
    team = game[f"{own}_team_abbreviation"] or game[f"{own}_team_name"]
    opponent = game[f"{other}_team_abbreviation"] or game[f"{other}_team_name"]
    points = game[f"{own}_team_score"]
    return {
        "game_id": game["game_id"],
        "date": game["date"],
        "team_id": row["team_id"],
        "team_abbreviation": team,
        "opponent_team_id": game[f"{other}_team_id"],
        "matchup": f"{team} {'vs.' if is_home else '@'} {opponent}",
        "result": _result(points, game[f"{other}_team_score"]),
        "points": points,
        "observed_at": game["observed_at"],
    }


async def fetch_games(
    supabase: SupabaseClient,
    *,
    season: str,
    date_from: date | None = None,
    date_to: date | None = None,
    team_id: int | None = None,
    team_abbr: str | None = None,
    per_team: bool = False,
    status: Literal["final", "upcoming"] | None = None,
    ascending: bool = False,
    page: int = 1,
    page_size: int = 200,
) -> dict[str, Any]:
    """One page of a season's games (or one row per team and game) as rows and total.

    Without dates or a status the list ends today, so a published schedule does not bury
    the latest results, and it leaves out preseason games. Matchups that are not decided
    yet and all-star games, which have no NBA teams, are never listed.
    """
    args: list[Any] = []

    def arg(value: Any) -> str:
        args.append(value)
        return f"${len(args)}"

    today = nba_today()
    where = [
        f"g.season = {arg(season_year(season))}",
        "g.home_team_id IS NOT NULL AND g.away_team_id IS NOT NULL",
        f"{GAME_TYPE} <> '{GAME_TYPE_DIGITS['All Star']}'",
    ]
    if date_from is None and date_to is None:
        where.append(f"{GAME_TYPE} <> '{GAME_TYPE_DIGITS['Pre Season']}'")
        if status != "upcoming":
            date_to = today
    if status == "upcoming":
        where.append(f"NOT ({SCORED})")
        date_from = max(date_from, today) if date_from else today
    elif status == "final":
        where.append(SCORED)
        where.append(
            "NOT EXISTS (SELECT 1 FROM {schema}.boxscores live WHERE live.game_id = g.game_id "
            "AND live.status <> '' AND live.status NOT ILIKE '%final%')"
        )
    # Dates are ISO text, so a half-open range also covers values with a time of day.
    if date_from:
        where.append(f"g.date >= {arg(date_from.isoformat())}")
    if date_to:
        where.append(f"g.date < {arg((date_to + timedelta(days=1)).isoformat())}")
    team = None
    if team_id is not None:
        team = arg(team_id)
    elif team_abbr:
        name = team_abbr.strip().upper()
        if former := former_team_id(name, season):
            team = arg(former)
        else:
            team = f"(SELECT team_id FROM {{schema}}.teams WHERE abbreviation = {arg(name)})"
    sides, side_columns = "", ""
    if per_team:
        sides = "CROSS JOIN LATERAL (VALUES (g.home_team_id), (g.away_team_id)) side(team_id)"
        side_columns = ", side.team_id"
    if team:
        columns = "side.team_id" if per_team else "g.home_team_id, g.away_team_id"
        where.append(f"{team} IN ({columns})")
    direction = "ASC" if ascending else "DESC"
    order = f"date {direction}, NULLIF(start_time, '') {direction}, game_id {direction}"
    if per_team:
        order += ", (team_id = home_team_id) DESC"
    rows = await supabase.fetch(
        f"""
        WITH filtered AS (
          SELECT g.*{side_columns} FROM {{schema}}.games g {sides}
          WHERE {" AND ".join(where)}
        ), page AS (
          SELECT *, row_number() OVER (ORDER BY {order}) AS position
          FROM filtered ORDER BY position
          LIMIT {arg(page_size)} OFFSET {arg((page - 1) * page_size)}
        )
        SELECT n.total, page.*, NULLIF(page.start_time, '') AS start_time,
          NULLIF(b.status, '') AS status, NULLIF(b.arena, '') AS location,
          h.abbreviation AS home_abbreviation, h.name AS home_name,
          a.abbreviation AS away_abbreviation, a.name AS away_name
        FROM (SELECT count(*) AS total FROM filtered) n
        LEFT JOIN page ON true
        LEFT JOIN {{schema}}.boxscores b ON b.game_id = page.game_id
        LEFT JOIN {{schema}}.teams h ON h.team_id = page.home_team_id
        LEFT JOIN {{schema}}.teams a ON a.team_id = page.away_team_id
        ORDER BY page.position
        """,
        *args,
    )
    build = _team_game_row if per_team else _game_row
    return {
        "rows": [build(row, season) for row in rows if row["game_id"]],
        "total": rows[0]["total"],
    }


_BOX_COUNTS = (
    "field_goals_made",
    "field_goals_attempted",
    "three_point_made",
    "three_point_attempted",
    "free_throws_made",
    "free_throws_attempted",
    "offensive_rebounds",
    "defensive_rebounds",
    "rebounds",
    "assists",
    "steals",
    "blocks",
    "turnovers",
    "fouls",
    "points",
)
_BOX_PERCENTAGES = {
    "field_goal_pct": ("field_goals_made", "field_goals_attempted"),
    "three_point_pct": ("three_point_made", "three_point_attempted"),
    "free_throw_pct": ("free_throws_made", "free_throws_attempted"),
}


def _starter_bench(
    teams: list[dict[str, Any]], players: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """Add up starters and bench for each team that has its five starters marked."""
    results = []
    for team in teams:
        lines = [row for row in players if row.get("team_id") == team.get("team_id")]
        starters = [row for row in lines if row.get("start_position")]
        if len(starters) != 5:
            continue
        for label, group in (
            ("Starters", starters),
            ("Bench", [row for row in lines if not row.get("start_position")]),
        ):
            sums = {stat: sum(row.get(stat) or 0 for row in group) for stat in _BOX_COUNTS}
            seconds = round(sum(_parse_minutes(row.get("minutes")) for row in group) * 60)
            results.append(
                {
                    "team_id": team["team_id"],
                    "team_name": team.get("team_name"),
                    "team_abbreviation": team.get("team_abbreviation"),
                    "label": label,
                    "minutes": f"{seconds // 60}:{seconds % 60:02d}",
                    **sums,
                    **{
                        name: (
                            round_half_up(sums[made] / sums[attempted], 3)
                            if sums[attempted]
                            else None
                        )
                        for name, (made, attempted) in _BOX_PERCENTAGES.items()
                    },
                }
            )
    return results


def _build_boxscore_payload(
    row: dict[str, Any] | None,
    players: list[dict[str, Any]],
) -> dict[str, Any] | None:
    if not row:
        return None
    payload = dict(row)
    traditional = []
    advanced = []
    advanced_fields = (
        "offensive_rating",
        "defensive_rating",
        "net_rating",
        "usage_pct",
        "true_shooting_pct",
        "effective_fg_pct",
        "assist_pct",
        "assist_to_turnover",
        "rebound_pct",
        "offensive_rebound_pct",
        "defensive_rebound_pct",
        "pace",
        "pace_per40",
        "possessions",
        "pie",
    )
    for player in players:
        traditional.append(
            {
                "player_id": player.get("player_id"),
                "player_name": player.get("player_name"),
                "team_id": player.get("team_id"),
                "team_abbreviation": player.get("team_abbreviation"),
                "team_city": None,
                "start_position": player.get("start_position"),
                "comment": None,
                "minutes": player.get("minutes"),
                "field_goals_made": player.get("field_goals_made"),
                "field_goals_attempted": player.get("field_goals_attempted"),
                "field_goal_pct": player.get("field_goal_pct"),
                "three_point_made": player.get("three_point_made"),
                "three_point_attempted": player.get("three_point_attempted"),
                "three_point_pct": player.get("three_point_pct"),
                "free_throws_made": player.get("free_throws_made"),
                "free_throws_attempted": player.get("free_throws_attempted"),
                "free_throw_pct": player.get("free_throw_pct"),
                "offensive_rebounds": player.get("offensive_rebounds"),
                "defensive_rebounds": player.get("defensive_rebounds"),
                "rebounds": player.get("rebounds"),
                "assists": player.get("assists"),
                "steals": player.get("steals"),
                "blocks": player.get("blocks"),
                "turnovers": player.get("turnovers"),
                "fouls": player.get("fouls"),
                "points": player.get("points"),
                "plus_minus": player.get("plus_minus"),
            }
        )
        if any(player.get(field) is not None for field in advanced_fields):
            advanced.append(
                {
                    "player_id": player.get("player_id"),
                    "player_name": player.get("player_name"),
                    "team_id": player.get("team_id"),
                    "team_abbreviation": player.get("team_abbreviation"),
                    "minutes": player.get("minutes"),
                    "offensive_rating": player.get("offensive_rating"),
                    "defensive_rating": player.get("defensive_rating"),
                    "net_rating": player.get("net_rating"),
                    "usage_pct": player.get("usage_pct"),
                    "true_shooting_pct": player.get("true_shooting_pct"),
                    "effective_fg_pct": player.get("effective_fg_pct"),
                    "assist_pct": player.get("assist_pct"),
                    "assist_to_turnover": player.get("assist_to_turnover"),
                    "rebound_pct": player.get("rebound_pct"),
                    "offensive_rebound_pct": player.get("offensive_rebound_pct"),
                    "defensive_rebound_pct": player.get("defensive_rebound_pct"),
                    "pace": player.get("pace"),
                    "pace_per40": player.get("pace_per40"),
                    "possessions": player.get("possessions"),
                    "pie": player.get("pie"),
                }
            )
    payload["officials"] = _parse_json(payload.get("officials"), [])
    payload["home_team"] = _parse_json(
        payload.get("home_team"),
        {"team_id": 0, "score": 0, "is_home": True, "leaders": []},
    )
    payload["away_team"] = _parse_json(
        payload.get("away_team"),
        {"team_id": 0, "score": 0, "is_home": False, "leaders": []},
    )
    payload["line_score"] = _parse_json(payload.get("line_score"), [])
    payload["team_totals"] = _parse_json(payload.get("team_totals"), [])
    payload["starter_bench"] = payload.get("starter_bench") or _starter_bench(
        [payload["home_team"], payload["away_team"]], players
    )
    payload["traditional_players"] = traditional
    payload["advanced_players"] = advanced
    return payload


async def fetch_boxscore(supabase: SupabaseClient, game_id: str) -> dict[str, Any] | None:
    snapshot = await supabase.rpc("get_boxscore_snapshot", {"p_game_id": game_id})
    if snapshot is None:
        return None
    if not isinstance(snapshot, dict) or not isinstance(snapshot.get("boxscore"), dict):
        raise ValueError("Invalid boxscore snapshot response")
    row = snapshot["boxscore"]
    players = snapshot.get("players")
    if not isinstance(players, list):
        raise ValueError("Invalid boxscore snapshot players")
    return _build_boxscore_payload(row, players)


async def fetch_ingestion_state(
    supabase: SupabaseClient, *, source: str, entity: str
) -> dict[str, Any] | None:
    return await supabase.select_one(
        "ingestion_state", filters={"source": f"eq.{source}", "entity": f"eq.{entity}"}
    )


async def fetch_team_history(
    supabase: SupabaseClient,
    *,
    team_id: int,
    season_type: str,
    per_mode: str,
) -> list[dict[str, Any]]:
    """Season records, newest first; standings supply seasons the history lacks or lags."""
    rows = await supabase.fetch(
        """
        SELECT h.*, COALESCE(h.season, s.season) AS season, t.city, t.name, t.abbreviation,
          s.wins AS standing_wins, s.losses AS standing_losses, s.win_pct AS standing_pct,
          s.conference_rank AS standing_rank, s.division_rank AS standing_division_rank
        FROM (
          SELECT * FROM {schema}.team_season_history
          WHERE team_id = $1 AND season_type = $2 AND per_mode = $3
        ) h
        FULL JOIN (
          SELECT * FROM {schema}.league_standings WHERE team_id = $1 AND $2 = 'Regular Season'
        ) s ON s.season = h.season
        LEFT JOIN {schema}.teams t ON t.team_id = $1
        ORDER BY COALESCE(h.season, s.season) DESC
        """,
        team_id,
        season_type,
        per_mode,
    )
    results = []
    for row in rows:
        team = team_identity(team_id, row["season"], row)
        record = {
            **row,
            "team_id": team_id,
            "team_city": _first_non_empty_text(row["team_city"], team["city"]),
            "team_name": _first_non_empty_text(row["team_name"], team["name"]),
            "games_played": row["games_played"] or 0,
            "wins": row["wins"] or 0,
            "losses": row["losses"] or 0,
            "win_pct": row["win_pct"] or 0.0,
        }
        standing_games = (row["standing_wins"] or 0) + (row["standing_losses"] or 0)
        if standing_games > record["games_played"]:
            record.update(
                games_played=standing_games,
                wins=row["standing_wins"] or 0,
                losses=row["standing_losses"] or 0,
                win_pct=row["standing_pct"] or 0.0,
                conference_rank=row["standing_rank"],
                division_rank=row["standing_division_rank"],
            )
        results.append(record)
    return results


async def fetch_player_gamelog(
    supabase: SupabaseClient,
    *,
    player_id: int,
    season: str,
    season_type: str,
) -> list[dict[str, Any]]:
    """Games the player appeared in, newest first."""
    rows = await supabase.fetch(
        f"""
        SELECT p.*, g.date, g.home_team_id, g.away_team_id, g.home_team_score, g.away_team_score,
          h.abbreviation AS home_abbreviation, a.abbreviation AS away_abbreviation
        FROM {{schema}}.boxscore_players p
        JOIN {{schema}}.games g USING (game_id)
        LEFT JOIN {{schema}}.teams h ON h.team_id = g.home_team_id
        LEFT JOIN {{schema}}.teams a ON a.team_id = g.away_team_id
        WHERE p.player_id = $1 AND g.season = $2 AND {GAME_TYPE} = $3 AND {PLAYED}
        ORDER BY g.date DESC, g.game_id DESC
        """,
        str(player_id),
        season_year(season),
        GAME_TYPE_DIGITS[season_type],
    )
    logs = []
    for row in rows:
        is_home = row["team_id"] == row["home_team_id"]
        own, other = ("home", "away") if is_home else ("away", "home")
        team, opponent = (
            team_identity(
                row[f"{side}_team_id"], season, {"abbreviation": row[f"{side}_abbreviation"]}
            )["abbreviation"]
            or ""
            for side in (own, other)
        )
        team_score, opponent_score = row[f"{own}_team_score"], row[f"{other}_team_score"]
        logs.append(
            {
                **row,
                "game_date": row["date"][:10],
                "matchup": f"{team} {'vs.' if is_home else '@'} {opponent}",
                "team_abbreviation": team,
                "opponent_abbreviation": opponent,
                "is_home": is_home,
                "result": _result(team_score, opponent_score),
                "team_score": team_score,
                "opponent_score": opponent_score,
                "minutes": _parse_minutes(row["minutes"]),
                "points": row["points"] or 0,
                "rebounds": row["rebounds"] or 0,
                "assists": row["assists"] or 0,
            }
        )
    return logs
