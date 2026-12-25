"""Find players and teams by name, in PostgreSQL or in the resolver's list during an outage.

Matches rank by how well the name fits, then by how prominent the player is, so "curry" is
Stephen and "jordan" is Michael.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Any, Literal

from rapidfuzz import fuzz

from ..database import DatabaseClient
from ..franchises import nba_today, previous_season, season_for_date
from ..nicknames import nickname_keys
from ..resolvers import NameResolver
from ..schemas import MatchKind, ResolutionPayload, SearchSuggestion
from ..utils import like_literal, search_words
from .store import FOLDED_NAME, PROMINENCE

SearchEntity = Literal["player", "team"]

# SQL twin of utils.search_words.
_WORDS = f"translate({FOLDED_NAME}, '-.''’', ' ')"

# A team ranks with the best players: "dal" is Dallas before Dalton Knecht.
TEAM_PROMINENCE = 40.0
# "jordan" means a player called Jordan more than one called Jordanson.
WHOLE_WORD_WEIGHT = 1.5
# Below this, a trigram match is a different name rather than a misspelled one.
MINIMUM_SIMILARITY = 0.5
# Longer text is a sentence, not a misspelled name, and comparing it is slow.
LONGEST_NAME = 32
MINIMUM_CATALOG_SPELLING = 0.75
# Guesses this much worse than the best one are noise beside it.
SIMILARITY_SPREAD = 0.15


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
    subtitle: str | None,
    match: MatchKind,
) -> SearchSuggestion:
    url = f"/players/{entity_id}" if entity_type == "player" else f"/teams/{_slugify(name)}"
    return SearchSuggestion(
        type=entity_type,
        id=entity_id,
        name=name,
        subtitle=subtitle or None,
        url=url,
        match=match,
    )


# One pass over about 5,000 names. The spelling check only runs when no name has a word that
# starts with the query, and only the names that match have their prominence looked up.
_SEARCH = f"""
  WITH named AS MATERIALIZED (
    SELECT 'player' AS type, player_id AS id, full_name AS name,
      {_WORDS.format("full_name")} AS words,
      NULL AS short, NULL AS abbreviation, current_team_id AS team_id,
      lower(is_active) = 'true' AS active
    FROM {{schema}}.players WHERE $7 <> 'team' AND full_name <> ''
    UNION ALL
    SELECT 'team', team_id::text, concat_ws(' ', city, name), lower(concat_ws(' ', city, name)),
      lower(name), lower(abbreviation), team_id, true
    FROM {{schema}}.teams WHERE $7 <> 'player'
  ), fitted AS MATERIALIZED (
    SELECT *, CASE
        WHEN $1 IN (words, short, abbreviation) THEN 'exact'
        WHEN type || ':' || id = ANY($5::text[]) THEN 'nickname'
        WHEN words LIKE $2 || '%' OR abbreviation LIKE $2 || '%' THEN 'prefix'
        WHEN words LIKE '% ' || $2 || '%' THEN 'word'
        WHEN type || ':' || id = ANY($6::text[]) THEN 'nickname'
        WHEN words LIKE '%' || $2 || '%' THEN 'partial' END AS match,
      $1 IN (words, short, abbreviation) OR type || ':' || id = ANY($5::text[]) AS whole_name,
      ' ' || words || ' ' LIKE '% ' || $2 || ' %' AS whole_word
    FROM named
  ), guessed AS MATERIALIZED (
    SELECT fitted.*, GREATEST(extensions.similarity(words, $1),
      extensions.word_similarity($1, words),
      extensions.similarity(COALESCE(short, ''), $1))::float8 AS similarity
    FROM fitted
    WHERE match IS NULL AND length($1) <= {LONGEST_NAME}
      AND NOT EXISTS (SELECT 1 FROM fitted WHERE match <> 'partial')
  ), matched AS (
    SELECT *, CASE WHEN whole_name THEN 4 WHEN match = 'partial' THEN 1
        WHEN match = 'nickname' THEN 2 ELSE 3 END AS tier,
      NULL::float8 AS similarity
    FROM fitted WHERE match IS NOT NULL
    UNION ALL
    SELECT type, id, name, words, short, abbreviation, team_id, active, 'fuzzy', false, false,
      0, similarity
    FROM guessed WHERE similarity >=
      GREATEST({MINIMUM_SIMILARITY}, (SELECT max(similarity) FROM guessed) - {SIMILARITY_SPREAD})
  ), ranked AS (
    SELECT matched.*, row_number() OVER (
      -- Similarity to one decimal: between equally good guesses, the better known name wins.
      ORDER BY tier DESC, round(similarity::numeric, 1) DESC,
        CASE WHEN type = 'team' THEN {TEAM_PROMINENCE} ELSE known.prominence END
          * CASE WHEN whole_word THEN {WHOLE_WORD_WEIGHT} ELSE 1 END DESC,
        match = 'prefix' DESC, active DESC NULLS LAST, length(words), name, id
    ) AS position
    FROM matched
    LEFT JOIN LATERAL ({PROMINENCE.format(player="matched.id", season="$4")}) known
      ON matched.type = 'player'
    ORDER BY position LIMIT $3
  )
  SELECT r.type, r.id, r.name, r.match, r.similarity, r.whole_name, r.whole_word,
    t.abbreviation AS subtitle
  FROM ranked r
  LEFT JOIN {{schema}}.player_season_stats s ON r.type = 'player' AND r.team_id IS NULL
    AND s.player_id = r.id AND s.season = $8 AND s.season_type = 'Regular Season'
  LEFT JOIN {{schema}}.teams t ON t.team_id = COALESCE(r.team_id, s.team_id)
  ORDER BY r.position
"""


async def _search(
    database: DatabaseClient, query: str, limit: int, kind: SearchEntity | Literal["any"] = "any"
) -> list[dict[str, Any]]:
    words = search_words(query)
    if not words:
        return []
    exact, started = nickname_keys(words)
    return await database.fetch(
        _SEARCH,
        words,
        like_literal(words),
        limit,
        previous_season(),
        exact,
        started,
        kind,
        season_for_date(nba_today()),
    )


async def fetch_search_suggestions(
    supabase: DatabaseClient,
    *,
    query: str,
    limit: int,
) -> list[SearchSuggestion]:
    """Players and teams the query names, best match first."""
    return [
        _suggestion(row["type"], entity_id, row["name"], row["subtitle"], row["match"])
        for row in await _search(supabase, query, limit)
        if (entity_id := _coerce_id(row["id"])) is not None
    ]


def _confidence(row: dict[str, Any]) -> float:
    if row["similarity"] is not None:
        return min(round(float(row["similarity"]), 3), 0.95)
    if row["whole_name"]:
        return 1.0
    if row["whole_word"]:
        return 0.95
    return 0.75 if row["match"] == "partial" else 0.85


async def _resolve(
    database: DatabaseClient, query: str, kind: SearchEntity
) -> ResolutionPayload | None:
    rows = await _search(database, query, 1, kind)
    if not rows:
        return None
    row = rows[0]
    return ResolutionPayload(
        id=row["id"],
        name=row["name"],
        abbreviation=row["subtitle"] if kind == "team" else None,
        confidence=_confidence(row),
        match=row["match"],
    )


async def resolve_player(supabase: DatabaseClient, query: str) -> ResolutionPayload | None:
    """Find one player by ID or name; misspellings match with a lower confidence."""
    text = query.strip()
    if not text.isdecimal():
        return await _resolve(supabase, text, "player")
    rows = await supabase.fetch(
        "SELECT player_id AS id, full_name AS name FROM {schema}.players WHERE player_id = $1",
        str(int(text)),
    )
    return ResolutionPayload(**rows[0], confidence=1.0, match="exact") if rows else None


async def resolve_team(supabase: DatabaseClient, query: str) -> ResolutionPayload | None:
    """Find one team by ID, abbreviation, nickname, or full name."""
    text = query.strip()
    if not text.isdecimal():
        return await _resolve(supabase, text, "team")
    rows = await supabase.fetch(
        "SELECT team_id AS id, concat_ws(' ', city, name) AS name, abbreviation "
        "FROM {schema}.teams WHERE team_id::text = $1",
        str(int(text)),
    )
    return ResolutionPayload(**rows[0], confidence=1.0, match="exact") if rows else None


def _spelling(words: str, name: str) -> float:
    """How alike two names are, from 0 to 1; one typed word may match one word of the name."""
    candidates = [name] if " " in words else [name, *name.split()]
    return max(fuzz.token_sort_ratio(words, candidate) for candidate in candidates) / 100


def search_resolver_catalog(
    resolver: NameResolver,
    *,
    query: str,
    limit: int,
) -> list[SearchSuggestion]:
    """Search the resolver's list when the database is unavailable, in the same order.

    Only the spelling check differs, because it cannot use PostgreSQL's trigrams.
    """
    words = search_words(query)
    if not words:
        return []
    exact, started = nickname_keys(words)
    teams = {
        team_id: team for team in resolver.teams.values() if (team_id := _coerce_id(team["id"]))
    }
    # (type, ID, name, other whole names, abbreviation, prominence)
    named: list[tuple[SearchEntity, int, str, set[str], str | None, float]] = [
        ("team", team_id, str(team["name"]), set(), team.get("abbreviation"), TEAM_PROMINENCE)
        for team_id, team in teams.items()
    ]
    for alias, team in resolver.teams.items():
        for entry in named:
            if entry[1] == _coerce_id(team["id"]):
                entry[3].add(alias)
    for player in resolver.players.values():
        if (player_id := _coerce_id(player.get("id"))) is None:
            continue
        team = teams.get(_coerce_id(player.get("team_id")) or 0, {})
        prominence = float(player.get("prominence") or 0)
        name = str(player.get("name") or "").strip()
        named.append(("player", player_id, name, set(), team.get("abbreviation"), prominence))

    found: list[tuple[float, float, float, SearchSuggestion]] = []
    unmatched = []
    for kind, entity_id, name, aliases, abbreviation, prominence in named:
        folded, key = search_words(name), f"{kind}:{entity_id}"
        short = (abbreviation or "").lower() if kind == "team" else ""
        match: MatchKind
        if words == folded or words in aliases:
            tier, match = 4, "exact"
        elif key in exact:
            tier, match = 4, "nickname"
        elif folded.startswith(words) or short.startswith(words):
            tier, match = 3, "prefix"
        elif f" {words}" in folded:
            tier, match = 3, "word"
        elif key in started:
            tier, match = 2, "nickname"
        elif words in folded:
            tier, match = 1, "partial"
        else:
            unmatched.append((kind, entity_id, name, folded, abbreviation, prominence))
            continue
        weight = prominence * (WHOLE_WORD_WEIGHT if f" {words} " in f" {folded} " else 1)
        found.append((tier, 0, weight, _suggestion(kind, entity_id, name, abbreviation, match)))
    if len(words) <= LONGEST_NAME and not any(item[0] > 1 for item in found):
        for kind, entity_id, name, folded, abbreviation, prominence in unmatched:
            if (score := _spelling(words, folded)) >= MINIMUM_CATALOG_SPELLING:
                guess = _suggestion(kind, entity_id, name, abbreviation, "fuzzy")
                found.append((0, round(score, 1), prominence, guess))
    found.sort(
        key=lambda item: (
            *(-rank for rank in item[:3]),
            item[3].match != "prefix",
            len(item[3].name),
            item[3].name,
            item[3].id,
        )
    )
    return [item[3] for item in found[:limit]]
