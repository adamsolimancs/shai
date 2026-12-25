"""Name resolution utilities for players and teams."""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from rapidfuzz import fuzz, process

from .cache import CacheBackend
from .database import DatabaseClient
from .franchises import previous_season
from .nicknames import nickname_keys
from .services.store import PROMINENCE
from .utils import fold_name, search_words

logger = logging.getLogger(__name__)


@dataclass
class Resolution:
    """Represents a fuzzy lookup result."""

    id: int | None
    name: str | None
    abbreviation: str | None = None
    confidence: float = 0.0


class NameResolver:
    """Resolves free-form player or team names into canonical IDs."""

    CACHE_KEY = "resolver:data"
    MIN_PLAYER_ROWS = 2000

    def __init__(
        self,
        cache: CacheBackend,
        supabase: DatabaseClient | None = None,
        *,
        allow_upstream: bool = True,
    ):
        self.cache = cache
        self.supabase = supabase
        self.allow_upstream = allow_upstream
        self.players: dict[str, dict[str, Any]] = {}
        self.players_by_id: dict[int, dict[str, Any]] = {}
        self.teams: dict[str, dict[str, Any]] = {}
        self.last_refreshed: datetime | None = None
        self._fallback_attempted = False

    def _apply_data(self, data: dict[str, dict[str, Any]]) -> None:
        self.players = data["players"]
        self.players_by_id = {}
        for record in self.players.values():
            try:
                player_id = int(record["id"])
            except (TypeError, ValueError, KeyError):
                continue
            self.players_by_id[player_id] = record
        self.teams = data["teams"]

    def _merge_data(
        self,
        fallback: dict[str, dict[str, Any]],
        primary: dict[str, dict[str, Any]],
    ) -> dict[str, dict[str, Any]]:
        return {
            "players": {**fallback["players"], **primary["players"]},
            "teams": {**fallback["teams"], **primary["teams"]},
        }

    async def initialize(self) -> None:
        cached = await self.cache.get_stale(self.CACHE_KEY)
        if cached:
            self._apply_data(
                {"players": cached.get("players", {}), "teams": cached.get("teams", {})}
            )
            ts = cached.get("last_refreshed")
            if ts:
                self.last_refreshed = datetime.fromisoformat(ts)
        await self.refresh()

    async def refresh(self) -> None:
        self._fallback_attempted = False
        data: dict[str, dict[str, Any]] | None = None
        if self.supabase:
            try:
                data = await self._fetch_from_db()
            except Exception:
                logger.exception("resolver db refresh failed; attempting nba_api fallback")
        if data:
            if len(data["players"]) < self.MIN_PLAYER_ROWS:
                logger.warning(
                    "resolver player list seems incomplete; merging nba_api fallback",
                    extra={"player_count": len(data["players"])},
                )
                if self.allow_upstream:
                    try:
                        fallback = await asyncio.get_running_loop().run_in_executor(
                            None, self._fetch_latest
                        )
                        data = self._merge_data(fallback, data)
                        self._fallback_attempted = True
                    except Exception:
                        logger.exception("resolver nba_api fallback failed; using db results")
                else:
                    logger.warning(
                        "resolver upstream fallback disabled; using db results only",
                        extra={"player_count": len(data["players"])},
                    )
        if data is None:
            if not self.allow_upstream:
                logger.warning("resolver refresh has no db data and upstream is disabled")
                return
            try:
                data = await asyncio.get_running_loop().run_in_executor(None, self._fetch_latest)
                self._fallback_attempted = True
            except Exception:
                logger.exception("resolver refresh failed; falling back to cached data")
                return
        self._apply_data(data)
        self.last_refreshed = datetime.now(tz=UTC)
        payload = {
            "players": self.players,
            "teams": self.teams,
            "last_refreshed": self.last_refreshed.isoformat(),
        }
        await self.cache.set(self.CACHE_KEY, payload, ttl=60 * 60 * 24)

    def _fetch_latest(self) -> dict[str, dict[str, Any]]:
        # Imported on use: nba_api loads pandas, which production never needs.
        from nba_api.stats.endpoints import commonallplayers, franchisehistory

        players_endpoint = commonallplayers.CommonAllPlayers(is_only_current_season=0)
        teams_endpoint = franchisehistory.FranchiseHistory()
        players_df = players_endpoint.get_data_frames()[0]
        teams_df = teams_endpoint.get_data_frames()[0]
        players = {}
        for row in players_df.to_dict("records"):
            key = fold_name(row.get("DISPLAY_FIRST_LAST", ""))
            players[key] = {
                "id": int(row.get("PERSON_ID")),
                "name": row.get("DISPLAY_FIRST_LAST"),
                "team_id": row.get("TEAM_ID"),
            }
        teams = {}
        for row in teams_df.to_dict("records"):
            display = f"{row.get('TEAM_CITY', '')} {row.get('TEAM_NAME', '')}".strip()
            key = fold_name(display)
            abbreviation = (
                row.get("TEAM_ABBREVIATION") or row.get("TRICODE") or row.get("ABBREVIATION")
            )
            teams[key] = {
                "id": int(row.get("TEAM_ID")),
                "name": display,
                "abbreviation": abbreviation,
            }
            if row.get("TEAM_NAME"):
                teams[fold_name(row["TEAM_NAME"])] = teams[key]
            if abbreviation:
                teams[fold_name(abbreviation)] = teams[key]
        return {"players": players, "teams": teams}

    async def _fetch_from_db(self) -> dict[str, dict[str, Any]]:
        if not self.supabase:
            raise RuntimeError("Supabase client unavailable")
        # Least known first, so that a name shared by two players keeps the better known one.
        players_rows = await self.supabase.fetch(
            f"""
            SELECT p.player_id, p.full_name, p.current_team_id, known.prominence::float8
            FROM {{schema}}.players p
            CROSS JOIN LATERAL ({PROMINENCE.format(player="p.player_id", season="$1")}) known
            ORDER BY known.prominence, p.full_name
            """,
            previous_season(),
        )
        teams_rows = await self.supabase.fetch(
            "SELECT team_id, city, name, abbreviation FROM {schema}.teams ORDER BY name"
        )
        players = {}
        for row in players_rows:
            name = row.get("full_name") or ""
            key = fold_name(str(name))
            if not key:
                continue
            try:
                player_id = int(row["player_id"])
            except (TypeError, ValueError, KeyError):
                player_id = None
            players[key] = {
                "id": player_id,
                "name": name,
                "team_id": row.get("current_team_id"),
                "prominence": row.get("prominence") or 0.0,
            }
        teams = {}
        for row in teams_rows:
            display = f"{row.get('city', '')} {row.get('name', '')}".strip()
            key = fold_name(display)
            abbreviation = row.get("abbreviation")
            try:
                team_id = int(row["team_id"])
            except (TypeError, ValueError, KeyError):
                team_id = None
            teams[key] = {
                "id": team_id,
                "name": display,
                "abbreviation": abbreviation,
            }
            if row.get("name"):
                teams[fold_name(str(row["name"]))] = teams[key]
            if abbreviation:
                teams[fold_name(str(abbreviation))] = teams[key]
        return {"players": players, "teams": teams}

    def resolve_player(self, query: str) -> Resolution | None:
        return self._resolve_player(query, allow_fallback=True)

    def _resolve_player(self, query: str, allow_fallback: bool) -> Resolution | None:
        if not query:
            return None
        raw = query.strip()
        if raw.isdigit():
            player_id = int(raw)
            record = self.players_by_id.get(player_id)
            if record:
                return Resolution(id=player_id, name=record["name"], confidence=1.0)
            return None
        normalized = fold_name(query)
        if normalized in self.players:
            record = self.players[normalized]
            return Resolution(id=record["id"], name=record["name"], confidence=1.0)
        for nickname in nickname_keys(search_words(query))[0]:
            kind, _, entity_id = nickname.partition(":")
            if kind == "player" and (known := self.players_by_id.get(int(entity_id))):
                return Resolution(id=int(entity_id), name=known["name"], confidence=1.0)
        normalized = search_words(query)
        tokens = [token for token in normalized.split() if token]
        if tokens:
            best: tuple[tuple[float, float], dict[str, Any]] | None = None
            for name, record in self.players.items():
                key = search_words(name)
                name_tokens = key.split()
                if normalized in name_tokens:
                    score = 0.95
                elif all(token in name_tokens for token in tokens):
                    score = 0.9
                elif key.startswith(normalized):
                    score = 0.85
                elif normalized in key:
                    score = 0.75
                else:
                    continue
                rank = (score, float(record.get("prominence") or 0))
                if not best or rank > best[0]:
                    best = (rank, record)
            if best:
                return Resolution(
                    id=best[1]["id"],
                    name=best[1]["name"],
                    confidence=best[0][0],
                )
        choices = list(self.players.keys())
        match = process.extractOne(normalized, choices, scorer=fuzz.WRatio)
        if not match:
            return self._fallback_player(query, allow_fallback)
        best_key, score, _ = match
        if score < 70:
            return self._fallback_player(query, allow_fallback)
        record = self.players[best_key]
        return Resolution(id=record["id"], name=record["name"], confidence=score / 100.0)

    def _fallback_player(self, query: str, allow_fallback: bool) -> Resolution | None:
        if not allow_fallback:
            return None
        if not self.allow_upstream:
            return None
        static_resolution = self._resolve_from_static_players(query)
        if static_resolution:
            return static_resolution
        if self._fallback_attempted:
            return None
        try:
            fallback = self._fetch_latest()
        except Exception:
            logger.exception("resolver nba_api fallback failed for player search")
            self._fallback_attempted = True
            return None
        self._fallback_attempted = True
        if self.players:
            merged = self._merge_data(fallback, {"players": self.players, "teams": self.teams})
            self._apply_data(merged)
        else:
            self._apply_data(fallback)
        return self._resolve_player(query, allow_fallback=False)

    def _resolve_from_static_players(self, query: str) -> Resolution | None:
        try:
            from nba_api.stats.static import players as static_players

            matches = static_players.find_players_by_full_name(query)
        except Exception:
            logger.exception("static player lookup failed")
            return None
        if not matches:
            return None
        match = matches[0]
        player_id = match.get("id")
        full_name = match.get("full_name")
        if player_id is None or not full_name:
            return None
        return Resolution(id=int(player_id), name=str(full_name), confidence=0.95)

    def resolve_team(self, query: str) -> Resolution | None:
        if not query:
            return None
        normalized = fold_name(query)
        if normalized in self.teams:
            record = self.teams[normalized]
            return Resolution(
                id=record["id"],
                name=record["name"],
                abbreviation=record.get("abbreviation"),
                confidence=1.0,
            )
        for nickname in nickname_keys(search_words(query))[0]:
            for record in self.teams.values():
                if nickname == f"team:{record['id']}":
                    return Resolution(
                        id=record["id"],
                        name=record["name"],
                        abbreviation=record.get("abbreviation"),
                        confidence=1.0,
                    )
        choices = list(self.teams.keys())
        match = process.extractOne(normalized, choices, scorer=fuzz.WRatio)
        if not match:
            return None
        best_key, score, _ = match
        if score < 70:
            return None
        record = self.teams[best_key]
        return Resolution(
            id=record["id"],
            name=record["name"],
            abbreviation=record.get("abbreviation"),
            confidence=score / 100.0,
        )
