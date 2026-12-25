"""Asynchronous PostgreSQL adapter used by the API service."""

from __future__ import annotations

import asyncio
import json
import os
import re
from collections import defaultdict
from collections.abc import Mapping
from datetime import date, datetime
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import asyncpg
import certifi

from .config import Settings

_IDENTIFIER = re.compile(r"^[a-z_][a-z0-9_]*$")


def _identifier(value: str) -> str:
    if not _IDENTIFIER.fullmatch(value):
        raise ValueError(f"Invalid SQL identifier: {value!r}")
    return value


def _json_value(value: Any) -> Any:
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, str):
        try:
            return json.loads(value)
        except json.JSONDecodeError:
            return value
    return value


def _with_trusted_root_certificates(
    database_url: str, environ: Mapping[str, str] | None = None
) -> str:
    """Use a public CA bundle when verified TLS has no configured root certificate.

    asyncpg otherwise requires ``~/.postgresql/root.crt`` for ``verify-ca`` and
    ``verify-full``. Explicit ``sslrootcert``, ``PGSSLROOTCERT``, service files,
    and an existing libpq root certificate keep precedence.
    """
    env = os.environ if environ is None else environ
    parts = urlsplit(database_url)
    query = parse_qsl(parts.query, keep_blank_values=True)
    params = dict(query)
    sslmode = params.get("sslmode") or env.get("PGSSLMODE")
    if sslmode not in {"verify-ca", "verify-full"}:
        return database_url
    if "sslrootcert" in params or "service" in params:
        return database_url
    if env.get("PGSSLROOTCERT") or env.get("PGSERVICE"):
        return database_url
    try:
        if (Path.home() / ".postgresql" / "root.crt").is_file():
            return database_url
    except (OSError, RuntimeError, KeyError):
        pass
    query.append(("sslrootcert", certifi.where()))
    return urlunsplit(parts._replace(query=urlencode(query)))


async def _keep_session(_connection: Any) -> None:
    """Skip asyncpg's reset round trip: the API never changes session state.

    asyncpg still rolls back an open transaction before calling this hook.
    """


async def _exact_reals(connection: asyncpg.Connection) -> None:
    """Read REAL columns as their shortest decimal: 0.438, not 0.43799999356269836."""
    await connection.set_type_codec(
        "float4", schema="pg_catalog", encoder=str, decoder=float, format="text"
    )


def _row_dict(row: asyncpg.Record) -> dict[str, Any]:
    # Text IDs and JSON-looking text must retain their PostgreSQL types.
    return {
        key: value.isoformat() if isinstance(value, (datetime, date)) else value
        for key, value in dict(row).items()
    }


class DatabaseClient:
    """Small, pooled Postgres client matching the application's storage needs."""

    def __init__(self, settings: Settings):
        if not settings.database_url:
            raise ValueError("DATABASE_URL is required for database access.")
        self._database_url = settings.database_url
        self._schema = _identifier(settings.database_schema)
        self._pool: asyncpg.Pool | None = None
        self._pool_lock = asyncio.Lock()

    async def _get_pool(self) -> asyncpg.Pool:
        if self._pool is None:
            async with self._pool_lock:
                if self._pool is None:
                    self._pool = await asyncpg.create_pool(
                        _with_trusted_root_certificates(self._database_url),
                        min_size=1,
                        max_size=10,
                        # Callers give up after ten seconds, so a longer query is wasted work.
                        command_timeout=10,
                        init=_exact_reals,
                        reset=_keep_session,
                    )
        return self._pool

    def _table(self, table: str) -> str:
        return f'"{self._schema}"."{_identifier(table)}"'

    @staticmethod
    def _where(filters: dict[str, str] | None, args: list[Any]) -> str:
        """Build equality filters on text columns.

        Columns are compared without a cast so their indexes stay usable. Queries on
        other column types, ranges, or joins belong in ``fetch`` with typed arguments.
        """
        clauses: list[str] = []
        for column, expression in (filters or {}).items():
            operator, separator, value = expression.partition(".")
            if operator != "eq" or not separator:
                raise ValueError(f"Unsupported filter expression: {expression!r}")
            args.append(value)
            clauses.append(f'"{_identifier(column)}" = ${len(args)}')
        return " WHERE " + " AND ".join(clauses) if clauses else ""

    async def fetch(self, query: str, *args: Any) -> list[dict[str, Any]]:
        """Run one read-only statement; ``{schema}`` expands to the application schema.

        A pooled connection can be closed by the server while idle (Neon suspends idle
        compute), so a lost connection is retried once on a new one.
        """
        pool = await self._get_pool()
        statement = query.replace("{schema}", f'"{self._schema}"')
        try:
            rows = await pool.fetch(statement, *args)
        except (asyncpg.PostgresConnectionError, ConnectionResetError):
            rows = await pool.fetch(statement, *args)
        return [_row_dict(row) for row in rows]

    async def select(
        self,
        table: str,
        *,
        filters: dict[str, str] | None = None,
        limit: int | None = None,
    ) -> list[dict[str, Any]]:
        args: list[Any] = []
        query = f"SELECT * FROM {self._table(table)}" + self._where(filters, args)
        if limit is not None:
            args.append(limit)
            query += f" LIMIT ${len(args)}"
        return await self.fetch(query, *args)

    async def select_one(
        self, table: str, *, filters: dict[str, str] | None = None
    ) -> dict[str, Any] | None:
        rows = await self.select(table, filters=filters, limit=1)
        return rows[0] if rows else None

    async def select_games(self, *, filters: dict[str, str]) -> list[dict[str, Any]]:
        """Read scores and their published status from one statement snapshot."""
        args: list[Any] = []
        query = (
            f"SELECT g.*, (SELECT b.status FROM {self._table('boxscores')} b "
            f"WHERE b.game_id=g.game_id) AS status FROM {self._table('games')} g"
        )
        return await self.fetch(query + self._where(filters, args) + ' ORDER BY "date" ASC', *args)

    async def upsert(self, table: str, rows: list[dict[str, Any]], *, on_conflict: str) -> None:
        if not rows:
            return
        conflict_columns = [_identifier(column.strip()) for column in on_conflict.split(",")]
        grouped: dict[tuple[str, ...], list[dict[str, Any]]] = defaultdict(list)
        for row in rows:
            grouped[tuple(sorted(row))].append(row)
        pool = await self._get_pool()
        async with pool.acquire() as connection, connection.transaction():
            for columns, group in grouped.items():
                safe_columns = [_identifier(column) for column in columns]
                updates = [column for column in safe_columns if column not in conflict_columns]
                update_sql = ", ".join(f'"{column}" = EXCLUDED."{column}"' for column in updates)
                conflict_sql = ", ".join(f'"{column}"' for column in conflict_columns)
                action = f"DO UPDATE SET {update_sql}" if update_sql else "DO NOTHING"
                column_sql = ", ".join(f'"{column}"' for column in safe_columns)
                query = (
                    f"INSERT INTO {self._table(table)} "
                    f"({column_sql}) "
                    f"SELECT {column_sql} FROM jsonb_populate_record("
                    f"NULL::{self._table(table)}, $1::jsonb) "
                    f"ON CONFLICT ({conflict_sql}) {action}"
                )
                values = [(json.dumps(row),) for row in group]
                await connection.executemany(query, values)

    async def update(
        self, table: str, values: dict[str, Any], *, filters: dict[str, str]
    ) -> list[dict[str, Any]]:
        if not values:
            raise ValueError("update requires at least one value")
        if not filters:
            raise ValueError("update requires filters")
        column_sql = ", ".join(f'"{_identifier(column)}"' for column in values)
        args: list[Any] = [json.dumps(values)]
        query = (
            f"UPDATE {self._table(table)} SET ({column_sql}) = "
            f"(SELECT {column_sql} FROM jsonb_populate_record("
            f"NULL::{self._table(table)}, $1::jsonb))"
        )
        query += self._where(filters, args)
        query += " RETURNING *"
        pool = await self._get_pool()
        return [_row_dict(row) for row in await pool.fetch(query, *args)]

    async def rpc(self, function_name: str, params: dict[str, Any] | None = None) -> Any:
        function_name = _identifier(function_name)
        params = params or {}
        safe_params = [_identifier(name) for name in params]
        args = [
            json.dumps(value) if isinstance(value, (dict, list)) else value
            for value in params.values()
        ]
        assignments = ", ".join(
            f'"{name}" := ${index}' for index, name in enumerate(safe_params, start=1)
        )
        if function_name == "publish_game_snapshot":
            assignments = ", ".join(
                f'"{name}" := ${index}::jsonb' for index, name in enumerate(safe_params, start=1)
            )
        query = f'SELECT "{self._schema}"."{function_name}"({assignments}) AS result'
        # Only reads go through fetch, which may repeat a statement after a lost connection.
        if function_name == "get_boxscore_snapshot":
            rows = await self.fetch(query, *args)
            return _json_value(rows[0]["result"]) if rows else None
        pool = await self._get_pool()
        row = await pool.fetchrow(query, *args)
        return _json_value(row["result"]) if row else None

    async def close(self) -> None:
        if self._pool is not None:
            await self._pool.close()
            self._pool = None

    async def check_readiness(self) -> None:
        """Check read privileges/schema and the required snapshot function without scanning data."""
        pool = await self._get_pool()
        tables = ("teams", "players", "games", "api_snapshots", "user_accounts")
        await pool.fetch("SELECT 1 FROM " + ", ".join(self._table(t) for t in tables) + " LIMIT 0")
        await pool.fetchval(f'SELECT "{self._schema}".get_boxscore_snapshot(NULL::text)')
