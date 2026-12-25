"""Write mapped rows to PostgreSQL. Reruns change nothing unless the data changed."""

import json
from datetime import datetime, timezone

from psycopg import sql

from .mapping import ArchiveError
from .sources import season_label

SOURCE = "nba_archive"
MAPPING_VERSION = 3  # Raise this to make `backfill` rewrite seasons it already imported.
KEYS = {
    "players": ["player_id"],
    "player_info": ["player_id"],
    "player_awards": ["player_id", "season", "description"],
    "team_details": ["team_id"],
    "games": ["game_id"],
    "boxscores": ["game_id"],
    "boxscore_players": ["game_id", "player_id"],
    "league_standings": ["season", "team_id"],
    "player_season_stats": ["season", "player_id", "season_type"],
    "team_season_history": ["season", "team_id", "season_type", "per_mode"],
    "team_advanced_stats": ["season", "team_id"],
    "league_leader_rows": ["season", "season_type", "per_mode", "stat_category", "rank",
                           "player_id"],
    "api_snapshots": ["cache_key"],
}
# Rows the new data no longer has are removed, but only inside these groups.
REPLACES = {"boxscore_players": ["game_id"], "league_leader_rows": ["season"]}
# These record when a row was written. On their own they are no reason to write it again.
STAMPS = {"updated_at": KEYS.keys(), "observed_at": {"boxscores", "api_snapshots"}}


def names(columns):
    return sql.SQL(", ").join(map(sql.Identifier, columns))


def equal(left, right, columns):
    return sql.SQL(" AND ").join(
        sql.SQL("{} = {}").format(sql.Identifier(left, column), sql.Identifier(right, column))
        for column in columns)


def stage(cursor, table, rows):
    """Copy rows into a temporary table shaped like the real one."""
    temporary = sql.Identifier(f"new_{table}")
    cursor.execute(sql.SQL("DROP TABLE IF EXISTS {}").format(temporary))
    cursor.execute(sql.SQL("CREATE TEMP TABLE {} ON COMMIT DROP AS SELECT {} FROM {} WITH NO DATA")
                   .format(temporary, names(rows.columns), sql.Identifier(table)))
    with cursor.copy(sql.SQL("COPY {} ({}) FROM STDIN")
                     .format(temporary, names(rows.columns))) as copy:
        for row in rows.rows:
            copy.write_row(row)
    return temporary


def upsert(cursor, table, rows):
    """Insert or update rows, never replacing a stored value with an empty or fallback one.

    Returns how many rows changed.
    """
    if not rows:
        return 0
    keys = KEYS[table]
    target = sql.Identifier(table)
    temporary = stage(cursor, table, rows)
    if table in REPLACES:
        group = REPLACES[table]
        cursor.execute(sql.SQL("""DELETE FROM {target} t
            USING (SELECT DISTINCT {group} FROM {new}) g
            WHERE {in_group} AND NOT EXISTS (SELECT 1 FROM {new} n WHERE {matches})""").format(
                target=target, new=temporary, group=names(group),
                in_group=equal("t", "g", group), matches=equal("n", "t", keys)))
    values = [column for column in rows.columns if column not in keys]
    merged = {column: sql.SQL("COALESCE(t.{0}, EXCLUDED.{0})" if column in rows.fallback
                              else "COALESCE(EXCLUDED.{0}, t.{0})").format(sql.Identifier(column))
              for column in values}
    compared = [column for column in values if table not in STAMPS.get(column, ())]
    cursor.execute(sql.SQL("""INSERT INTO {target} AS t ({columns})
        SELECT {columns} FROM {new}
        ON CONFLICT ({keys}) DO UPDATE SET {updates}
        WHERE ({old}) IS DISTINCT FROM ({new_values})""").format(
            target=target, columns=names(rows.columns), new=temporary, keys=names(keys),
            updates=sql.SQL(", ").join(
                sql.SQL("{} = {}").format(sql.Identifier(c), merged[c]) for c in values),
            old=sql.SQL(", ").join(sql.SQL("t.{}").format(sql.Identifier(c)) for c in compared),
            new_values=sql.SQL(", ").join(merged[c] for c in compared)))
    return cursor.rowcount


def lock(cursor):
    # Settings last for one transaction, which also suits Neon's connection pooler.
    cursor.execute("SET LOCAL statement_timeout = '5min'")
    cursor.execute("SET LOCAL lock_timeout = '30s'")
    cursor.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", [SOURCE])


def guard(cursor, season):
    """Hold back truncated files, and keep stored totals that are ahead of the archive."""
    label = season_label(season.year)
    start = season.year - 1
    for table, together, statement, value in (
        ("games", (), "SELECT count(*) FROM games WHERE season = %s", start),
        ("boxscores", ("boxscore_players",), """SELECT count(*) FROM boxscores
            JOIN games USING (game_id) WHERE season = %s""", start),
        ("player_season_stats", ("league_leader_rows",),
         "SELECT count(*) FROM player_season_stats WHERE season = %s", label),
    ):
        if table not in season.tables:
            continue
        stored = cursor.execute(statement, [value]).fetchone()[0]
        incoming = len(season.tables[table])
        if stored - incoming > max(30, stored // 10):
            message = f"{label} {table} has {incoming} rows but {stored} are stored"
            if table == "games":
                raise ArchiveError(message)
            season.errors.append(message)
            for name in (table, *together):
                season.tables.pop(name, None)
    for table, together, played, statement in (
        ("league_standings", ("team_season_history",), ("wins", "losses"),
         "SELECT coalesce(sum(wins + losses), 0) FROM league_standings WHERE season = %s"),
        ("player_season_stats", ("league_leader_rows",), ("games_played",),
         "SELECT coalesce(sum(games_played), 0) FROM player_season_stats WHERE season = %s"),
        ("team_season_history", ("team_advanced_stats", "api_snapshots"), ("games_played",),
         "SELECT coalesce(sum(games_played), 0) FROM team_season_history WHERE season = %s"),
    ):
        rows = season.tables.get(table)
        if not rows:
            continue
        incoming = sum(row[key] for row in rows.dicts() for key in played)
        stored = cursor.execute(statement, [label]).fetchone()[0]
        if incoming < stored:
            for name in (table, *together):
                season.tables.pop(name, None)
            season.warnings.append(f"Kept stored {table}: the archive is behind "
                                   f"({incoming} games against {stored})")


def insert_players(cursor, rows):
    """Add new players. Names already stored stay as they are."""
    cursor.execute(sql.SQL("""INSERT INTO players (player_id, full_name)
        SELECT player_id, full_name FROM {} ON CONFLICT (player_id) DO UPDATE
        SET full_name = EXCLUDED.full_name WHERE coalesce(players.full_name, '') = ''""")
        .format(stage(cursor, "players", rows)))


def publish_season(connection, season, files):
    """Write one season in one transaction and return what changed."""
    label = season_label(season.year)
    now = datetime.now(timezone.utc).isoformat()
    changed = {}
    with connection.transaction(), connection.cursor() as cursor:
        lock(cursor)
        guard(cursor, season)
        tables = dict(season.tables)
        if "players" in tables:
            insert_players(cursor, tables.pop("players"))
        if "api_snapshots" in tables:
            rows = tables["api_snapshots"]
            rows.columns = [*rows.columns, "observed_at", "updated_at"]
            stamp = files["team_stats"].observed_at
            rows.rows = [(*row, stamp, stamp.isoformat()) for row in rows.rows]
        changed["games"] = upsert(cursor, "games", tables.pop("games"))
        # Cancelled games, and games moved to a new id, were stored without a score.
        cursor.execute("""DELETE FROM games g WHERE season = %s
            AND home_team_score IS NULL AND away_team_score IS NULL
            AND NOT EXISTS (SELECT 1 FROM new_games n WHERE n.game_id = g.game_id)
            AND NOT EXISTS (SELECT 1 FROM boxscores b WHERE b.game_id = g.game_id)""",
            [season.year - 1])
        changed["games"] += cursor.rowcount
        for table, rows in tables.items():
            changed[table] = upsert(cursor, table, rows)
        # A corrected player line is a changed box score too.
        changed["boxscores"] = changed.get("boxscores", 0) + changed.pop("boxscore_players", 0)
        cursor.execute("""INSERT INTO ingestion_state
              (id, source, entity, status, last_success_at, last_attempt_at, last_cursor,
               last_error)
            VALUES (%(id)s, %(source)s, %(entity)s, %(status)s, %(success)s, %(now)s,
                    %(cursor)s, %(error)s)
            ON CONFLICT (source, entity) DO UPDATE SET status = EXCLUDED.status,
              last_success_at = coalesce(EXCLUDED.last_success_at, ingestion_state.last_success_at),
              last_attempt_at = EXCLUDED.last_attempt_at, last_cursor = EXCLUDED.last_cursor,
              last_error = EXCLUDED.last_error""", {
            "id": f"{SOURCE}:{label}", "source": SOURCE, "entity": label,
            "status": "partial" if season.errors else "ok", "now": now,
            "success": None if season.errors else now,
            "cursor": json.dumps(version_of(files)),
            "error": "; ".join(season.errors) or None})
    return changed


def version_of(files):
    return {"mapping": MAPPING_VERSION,
            "files": {name: file.observed_at.isoformat() for name, file in sorted(files.items())}}


def is_imported(connection, year, files):
    row = connection.execute("""SELECT last_cursor FROM ingestion_state
        WHERE source = %s AND entity = %s AND status = 'ok'""",
        [SOURCE, season_label(year)]).fetchone()
    return bool(row and row[0]) and json.loads(row[0]) == version_of(files)


def has_games(connection, year):
    return connection.execute("SELECT EXISTS (SELECT 1 FROM games WHERE season = %s)",
                              [year - 1]).fetchone()[0]


def without_box(connection, games):
    """The (game id, day) pairs that have no stored box score."""
    stored = {row[0] for row in connection.execute(
        "SELECT game_id FROM boxscores WHERE game_id = ANY(%s)",
        [[game_id for game_id, _ in games]]).fetchall()}
    return [game for game in games if game[0] not in stored]


def past_games(connection, year, today):
    """Stored games from before today, for a run that has no schedule to go by."""
    return connection.execute("""SELECT game_id, date::date FROM games
        WHERE season = %s AND date < %s ORDER BY game_id""",
        [year - 1, today.isoformat()]).fetchall()


def publish_directory(connection, tables, rostered, label):
    """Write bios, awards and team facts, then refresh who is on a roster."""
    changed = {}
    with connection.transaction(), connection.cursor() as cursor:
        lock(cursor)
        for table, rows in tables.items():
            changed[table] = upsert(cursor, table, rows)
        if rostered:
            # A player who was released has no team, so this is the one place a value is cleared.
            cursor.execute("""UPDATE players SET current_team_id = NULL
                WHERE current_team_id IS NOT NULL AND NOT player_id = ANY(%s)""",
                [list(rostered)])
            cursor.execute("""UPDATE player_info SET team_id = NULL, roster_status = 'Inactive'
                WHERE team_id IS NOT NULL AND NOT player_id = ANY(%s)""", [list(rostered)])
            cursor.execute("""UPDATE player_info i SET team_name = t.name,
                  team_abbreviation = t.abbreviation
                FROM player_info p LEFT JOIN teams t USING (team_id)
                WHERE p.player_id = i.player_id
                  AND (i.team_name, i.team_abbreviation) IS DISTINCT FROM (t.name, t.abbreviation)
                """)
            # Active means on a roster now, or already played this season.
            cursor.execute("""UPDATE players p SET is_active = wanted.active
                FROM (SELECT player_id, CASE WHEN player_id = ANY(%s) OR EXISTS (
                        SELECT 1 FROM player_season_stats s
                        WHERE s.player_id = players.player_id AND s.season = %s)
                      THEN 'true' ELSE 'false' END AS active FROM players) wanted
                WHERE wanted.player_id = p.player_id
                  AND p.is_active IS DISTINCT FROM wanted.active""", [list(rostered), label])
            changed["active_flags"] = cursor.rowcount
    return changed
