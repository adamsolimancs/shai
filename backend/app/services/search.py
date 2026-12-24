"""Search suggestion helpers backed by PostgreSQL or the warm resolver catalog."""

from __future__ import annotations

import re
import unicodedata
from typing import Any, Literal

from rapidfuzz import fuzz

from ..database import DatabaseClient
from ..franchises import nba_today, season_for_date
from ..resolvers import NameResolver
from ..schemas import ResolutionPayload, SearchSuggestion
from ..utils import fold_name, like_literal
from .store import FOLDED_NAME

SearchEntity = Literal["player", "team"]


def _coerce_id(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str):
        try:
            return int(value)
        except ValueError:
            return None
    return None


def _slugify(value: str) -> str:
    normalized = (
        unicodedata.normalize("NFKD", value).encode("ascii", "ignore").decode("ascii").lower()
    )
    return re.sub(r"^-+|-+$", "", re.sub(r"[^a-z0-9]+", "-", normalized))


def _suggestion(
    entity_type: SearchEntity,
    entity_id: int,
    name: str,
    subtitle: str | None = None,
) -> SearchSuggestion:
    url = f"/players/{entity_id}" if entity_type == "player" else f"/teams/{_slugify(name)}"
    return SearchSuggestion(
        type=entity_type,
        id=entity_id,
        name=name,
        subtitle=subtitle or None,
        url=url,
    )


async def fetch_search_suggestions(
    supabase: DatabaseClient,
    *,
    query: str,
    limit: int,
) -> list[SearchSuggestion]:
    """Players and teams whose name contains the query, accents ignored, best match first."""
    rows = await supabase.fetch(
        f"""
        WITH candidates AS (
          SELECT 'player' AS type, player_id AS id, full_name AS name,
            {FOLDED_NAME.format("full_name")} AS folded, current_team_id AS team_id,
            CASE WHEN lower(is_active) = 'true' THEN 0.05 ELSE 0 END AS bonus
          FROM {{schema}}.players WHERE {FOLDED_NAME.format("full_name")} LIKE '%' || $2 || '%'
          UNION ALL
          SELECT 'team', team_id::text, concat_ws(' ', city, name),
            lower(concat_ws(' ', city, name)), team_id,
            CASE WHEN lower(abbreviation) = $1 THEN 2 ELSE 0 END
          FROM {{schema}}.teams
          WHERE lower(concat_ws(' ', city, name)) LIKE '%' || $2 || '%'
            OR lower(abbreviation) LIKE '%' || $2 || '%'
        ), best AS (
          SELECT *, bonus + length($1)::float8 / length(folded)
            + CASE WHEN folded = $1 THEN 3 WHEN folded LIKE $2 || '%' THEN 1.5
              WHEN folded LIKE '% ' || $2 || '%' THEN 0.75 ELSE 0 END AS relevance
          FROM candidates WHERE folded <> ''
          ORDER BY relevance DESC, name, id LIMIT $3
        )
        SELECT best.type, best.id, best.name, t.abbreviation AS subtitle
        FROM best
        LEFT JOIN {{schema}}.player_season_stats s ON best.type = 'player'
          AND s.player_id = best.id AND s.season = $4 AND s.season_type = 'Regular Season'
        LEFT JOIN {{schema}}.teams t ON t.team_id = COALESCE(best.team_id, s.team_id)
        ORDER BY best.relevance DESC, best.name, best.id
        """,
        fold_name(query),
        like_literal(fold_name(query)),
        limit,
        season_for_date(nba_today()),
    )
    return [
        _suggestion(row["type"], entity_id, row["name"], row["subtitle"])
        for row in rows
        if (entity_id := _coerce_id(row["id"])) is not None
    ]


# Below this, a trigram match is a different name rather than a misspelled one.
MINIMUM_SIMILARITY = 0.5


async def resolve_player(supabase: DatabaseClient, query: str) -> ResolutionPayload | None:
    """Find one player by ID or name; misspellings match with a lower confidence."""
    text = query.strip()
    if text.isdecimal():
        rows = await supabase.fetch(
            "SELECT player_id AS id, full_name AS name, 1.0::float8 AS confidence "
            "FROM {schema}.players WHERE player_id = $1",
            str(int(text)),
        )
    else:
        folded = FOLDED_NAME.format("p.full_name")
        rows = await supabase.fetch(
            f"""
            SELECT id, name, confidence FROM (
              SELECT p.player_id AS id, p.full_name AS name, lower(p.is_active) = 'true' AS active,
                CASE WHEN {folded} = $1 THEN 1.0
                  WHEN ' ' || {folded} || ' ' LIKE '% ' || $2 || ' %' THEN 0.95
                  WHEN {folded} LIKE $2 || '%' THEN 0.85
                  WHEN {folded} LIKE '%' || $2 || '%' THEN 0.75
                  ELSE round(extensions.similarity({folded}, $1)::numeric, 3)
                END::float8 AS confidence
              FROM {{schema}}.players p
              WHERE {folded} LIKE '%' || $2 || '%' OR {folded} OPERATOR(extensions.%) $1
            ) matches
            WHERE confidence >= $3
            ORDER BY confidence DESC, active DESC NULLS LAST, name, id LIMIT 1
            """,
            fold_name(text),
            like_literal(fold_name(text)),
            MINIMUM_SIMILARITY,
        )
    return ResolutionPayload(**rows[0]) if rows else None


async def resolve_team(supabase: DatabaseClient, query: str) -> ResolutionPayload | None:
    """Find one team by ID, abbreviation, nickname, or full name."""
    rows = await supabase.fetch(
        """
        SELECT id, name, abbreviation, confidence FROM (
          SELECT team_id AS id, concat_ws(' ', city, name) AS name, abbreviation,
            CASE WHEN $1 IN (team_id::text, lower(abbreviation), lower(name),
                lower(concat_ws(' ', city, name))) THEN 1.0
              ELSE round(GREATEST(extensions.similarity(lower(concat_ws(' ', city, name)), $1),
                extensions.similarity(lower(name), $1))::numeric, 3) END::float8 AS confidence
          FROM {schema}.teams
        ) matches
        WHERE confidence >= $2 ORDER BY confidence DESC, name LIMIT 1
        """,
        fold_name(query),
        MINIMUM_SIMILARITY,
    )
    return ResolutionPayload(**rows[0]) if rows else None


def _match_score(query: str, candidate: str) -> float:
    normalized = candidate.strip().lower()
    if not normalized:
        return 0.0
    if normalized == query:
        return 4.0
    if normalized.startswith(query):
        return 3.0
    if any(token.startswith(query) for token in normalized.split()):
        return 2.5
    if query in normalized:
        return 2.0
    fuzzy_score = fuzz.WRatio(query, normalized) / 100
    return fuzzy_score if fuzzy_score >= 0.7 else 0.0


def search_resolver_catalog(
    resolver: NameResolver,
    *,
    query: str,
    limit: int,
) -> list[SearchSuggestion]:
    """Search the resolver's warm catalog when the database is unavailable."""

    normalized_query = query.strip().lower()
    ranked: dict[tuple[SearchEntity, int], tuple[float, SearchSuggestion]] = {}

    teams_by_id: dict[int, dict[str, Any]] = {}
    for team in resolver.teams.values():
        team_id = _coerce_id(team.get("id"))
        if team_id is None:
            continue
        teams_by_id[team_id] = team

    for player in resolver.players.values():
        player_id = _coerce_id(player.get("id"))
        if player_id is None:
            continue
        name = str(player.get("name") or "").strip()
        score = _match_score(normalized_query, name)
        if score <= 0:
            continue
        player_team_id = _coerce_id(player.get("team_id"))
        team = teams_by_id.get(player_team_id, {}) if player_team_id is not None else {}
        subtitle = str(team.get("abbreviation") or "").strip() or None
        ranked[("player", player_id)] = (
            score,
            _suggestion("player", player_id, name, subtitle),
        )

    for alias, team in resolver.teams.items():
        team_id = _coerce_id(team.get("id"))
        if team_id is None:
            continue
        name = str(team.get("name") or "").strip()
        score = max(_match_score(normalized_query, name), _match_score(normalized_query, alias))
        if score <= 0:
            continue
        subtitle = str(team.get("abbreviation") or "").strip() or None
        key: tuple[SearchEntity, int] = ("team", team_id)
        previous = ranked.get(key)
        if previous is None or score > previous[0]:
            ranked[key] = (score, _suggestion("team", team_id, name, subtitle))

    ordered = sorted(ranked.values(), key=lambda item: (-item[0], item[1].name.lower()))
    return [suggestion for _, suggestion in ordered[:limit]]
