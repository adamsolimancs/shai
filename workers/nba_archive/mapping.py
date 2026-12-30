"""Turn one season of archive files into rows for the app's tables.

The archive carries NBA ids and NBA numbers. ESPN's schedule only adds what the NBA
files lack: tip-off times, attendance, quarter scores and the current arena names.
"""

import json
import re
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

import duckdb

from .sources import EASTERN, FIRST_SEASON, season_end_year, season_label

# NBA game ids start with the kind of game. Preseason (001) and All-Star (003) are left out.
GAME_TYPES = {"002": "Regular Season", "004": "Playoffs", "005": "Play-In", "006": "NBA Cup"}
# What ESPN says of a game that is not played on its day. It keeps saying so on that day after
# the league has given the game a new one.
CALLED_OFF = "('STATUS_POSTPONED', 'STATUS_CANCELED')"
STAT_TYPES = {"regular-season": "Regular Season", "playoffs": "Playoffs"}
BOX_STARTERS_FROM = 2018  # Older box scores do not mark who started.
LEADER_LIMIT = 50

ESPN_TEAMS = {
    1: 1610612737, 2: 1610612738, 3: 1610612740, 4: 1610612741, 5: 1610612739, 6: 1610612742,
    7: 1610612743, 8: 1610612765, 9: 1610612744, 10: 1610612745, 11: 1610612754, 12: 1610612746,
    13: 1610612747, 14: 1610612748, 15: 1610612749, 16: 1610612750, 17: 1610612751,
    18: 1610612752, 19: 1610612753, 20: 1610612755, 21: 1610612756, 22: 1610612757,
    23: 1610612758, 24: 1610612759, 25: 1610612760, 26: 1610612762, 27: 1610612764,
    28: 1610612761, 29: 1610612763, 30: 1610612766,
}


def rounded(top, bottom, digits=1):
    """SQL for top / bottom as the NBA prints it, with an exact half rounded up.

    Multiplying first keeps the half exact. 1389 / 60 is stored as 23.149..., so rounding the
    quotient would give 23.1 for an average of 23.15.
    """
    return f"floor({10 ** digits} * {top} / {bottom} + 0.5) / {10 ** digits}"


# One row per player, season and season type, from a table of totals. A traded player has one
# row for the whole season, under his last team.
PLAYER_SEASONS = f"""
    SELECT season, CAST(player_id AS TEXT) AS player_id, team_id, gp AS games_played,
           gs AS games_started,
           {rounded("min", "gp")} AS minutes_pg, {rounded("pts", "gp")} AS points_pg,
           {rounded("reb", "gp")} AS rebounds_pg, {rounded("ast", "gp")} AS assists_pg,
           {rounded("stl", "gp")} AS steals_pg, {rounded("blk", "gp")} AS blocks_pg,
           fg_pct AS field_goal_pct_pg, fg3_pct AS three_point_pct_pg,
           ft_pct AS free_throw_pct_pg, ts_pct AS true_shooting_pct_pg, season_type,
           age AS player_age, CAST(round(min) AS INTEGER) AS minutes,
           CAST(pts AS INTEGER) AS points, CAST(oreb AS INTEGER) AS offensive_rebounds,
           CAST(dreb AS INTEGER) AS defensive_rebounds, CAST(reb AS INTEGER) AS rebounds,
           CAST(ast AS INTEGER) AS assists, CAST(stl AS INTEGER) AS steals,
           CAST(blk AS INTEGER) AS blocks, CAST(tov AS INTEGER) AS turnovers,
           CAST(pf AS INTEGER) AS fouls, CAST(fgm AS INTEGER) AS field_goals_made,
           CAST(fga AS INTEGER) AS field_goals_attempted,
           CAST(fg3m AS INTEGER) AS three_point_made,
           CAST(fg3a AS INTEGER) AS three_point_attempted,
           CAST(ftm AS INTEGER) AS free_throws_made,
           CAST(fta AS INTEGER) AS free_throws_attempted
    FROM season_totals ORDER BY season, season_type, player_id"""


class ArchiveError(ValueError):
    """A file is missing, incomplete or inconsistent."""


@dataclass
class Rows:
    columns: list
    rows: list
    # Columns that hold second-best values this time. They fill gaps and replace nothing.
    fallback: frozenset = frozenset()

    def __len__(self):
        return len(self.rows)

    def dicts(self):
        return [dict(zip(self.columns, row, strict=True)) for row in self.rows]


@dataclass
class Season:
    year: int
    tables: dict = field(default_factory=dict)
    warnings: list = field(default_factory=list)
    errors: list = field(default_factory=list)  # Tables held back because their file is bad.
    pending: list = field(default_factory=list)  # Played games without a verified box score.


def espn_team_id(espn_id, year):
    # The original Charlotte Hornets moved to New Orleans in 2002. ESPN keeps one id for both.
    if espn_id == 3 and year <= 2002:
        return 1610612766
    return ESPN_TEAMS.get(espn_id)


def line_score(home, away, home_score, away_score):
    """Quarter scores, or None unless they add up to the final score."""
    if len(home) < 4 or len(home) != len(away):
        return None
    if sum(home) != home_score or sum(away) != away_score:
        return None
    labels = [f"Q{n}" for n in range(1, 5)] + ["OT"] + [f"OT{n}" for n in range(2, 12)]
    periods = [{"label": label, "home": h, "away": a}
               for label, h, a in zip(labels, home, away, strict=False)]
    return json.dumps(periods, separators=(",", ":"))


def espn_games(connection):
    """Read the archived ESPN schedule into the shape parse_scoreboard returns."""
    relation = connection.execute("SELECT * FROM espn_schedule")
    columns = [column[0] for column in relation.description]
    games = []
    for values in relation.fetchall():
        row = dict(zip(columns, values, strict=True))
        start = datetime.fromisoformat(row["date"].replace("Z", "+00:00"))
        final = row["status_type_name"] == "STATUS_FINAL"
        game = {
            "game_date": start.astimezone(EASTERN).date(),
            "status": row["status_type_name"],
            "start_time": start if row["time_valid"] else None,
            "arena": row["venue_full_name"],
            "attendance": int(row["attendance"] or 0) or None,
        }
        for side in ("home", "away"):
            game[f"{side}_espn_id"] = row[f"{side}_id"]
            game[f"{side}_score"] = row[f"{side}_score"] if final else None
            game[f"{side}_periods"] = [
                int(float(value)) for value in
                re.findall(r"'value': ([\d.]+)", row.get(f"{side}_linescores") or "")
            ] if final else []
        games.append(game)
    return games


def load_espn(connection, year, games):
    """Later entries win, so live results go after the archived schedule."""
    unique = {}
    for game in games:
        home = espn_team_id(game["home_espn_id"], year)
        away = espn_team_id(game["away_espn_id"], year)
        if not home or not away:
            continue
        start = game["start_time"]
        unique[game["game_date"], home, away] = (
            game["game_date"], home, away, game["status"],
            start.astimezone(timezone.utc).isoformat(timespec="seconds") if start else None,
            game["arena"], game["attendance"], game["home_score"], game["away_score"],
            line_score(game["home_periods"], game["away_periods"],
                       game["home_score"], game["away_score"]),
        )
    connection.execute("""CREATE TABLE espn (game_date DATE, home_team_id BIGINT,
        away_team_id BIGINT, status TEXT, start_time TEXT, arena TEXT, attendance INTEGER,
        home_score INTEGER, away_score INTEGER, line_score TEXT)""")
    if unique:
        connection.executemany("INSERT INTO espn VALUES (?,?,?,?,?,?,?,?,?,?)",
                               list(unique.values()))


def load_espn_turnovers(connection, season):
    """A team's turnovers include some no player is charged with, such as shot-clock
    violations. The NBA archive leaves those out of its box scores and ESPN has both counts.
    """
    connection.execute("CREATE TABLE espn_ids (espn_id BIGINT, team_id BIGINT)")
    connection.executemany("INSERT INTO espn_ids VALUES (?,?)",
                           [(key, espn_team_id(key, season.year)) for key in ESPN_TEAMS])
    connection.execute("""
        INSERT INTO espn_turnovers
        SELECT CAST(b.game_date AS DATE), i.team_id, max(CAST(b.turnovers AS INTEGER)),
               max(CAST(b.total_turnovers AS INTEGER))
        FROM espn_team_boxes b JOIN espn_ids i ON i.espn_id = CAST(b.team_id AS BIGINT)
        GROUP BY ALL HAVING count(*) = 1""")


def reason(error):
    return str(error).splitlines()[0]


def open_files(connection, season, files):
    """Make a view of each file and return the readable ones."""
    readable = {}
    for name, file in files.items():
        escaped = str(file.path).replace("'", "''")
        try:
            connection.execute(f"CREATE VIEW {name} AS SELECT * FROM read_parquet('{escaped}')")
        except duckdb.Error as error:
            if name == "schedule":
                raise ArchiveError(f"The schedule cannot be read: {reason(error)}") from error
            season.errors.append(f"{name} cannot be read: {reason(error)}")
            continue
        readable[name] = file
    return readable


def query(connection, sql, parameters=None):
    result = connection.execute(sql, parameters or [])
    return Rows([column[0] for column in result.description], result.fetchall())


def map_season(year, files, *, starts=None, live=(), today=None, now=None):
    """Map one season.

    Raises ArchiveError without a usable schedule. Any other bad file only costs its own
    tables, which are named in `errors`.
    """
    now = now or datetime.now(timezone.utc)
    today = today or now.astimezone(EASTERN).date()
    if year < FIRST_SEASON:
        raise ArchiveError(f"The archive has no schedule before {season_label(FIRST_SEASON)}")
    if "schedule" not in files:
        raise ArchiveError(f"No schedule file for {season_label(year)}")
    season = Season(year)
    connection = duckdb.connect()
    connection.execute("SET TimeZone = 'UTC'")
    files = open_files(connection, season, files)
    espn = []
    if "espn_schedule" in files:
        try:
            espn = espn_games(connection)
        except (LookupError, TypeError, ValueError, AttributeError) as error:
            season.errors.append(f"espn_schedule has an unknown shape: {error!r}")
    load_espn(connection, year, [*espn, *live])
    if not espn:
        season.warnings.append("ESPN schedule is missing, so tip-off times were not refreshed")

    map_games(connection, season, files, today, now)
    connection.execute("""CREATE TABLE espn_turnovers (game_date DATE, team_id BIGINT,
        player_turnovers INTEGER, all_turnovers INTEGER)""")
    counted = "espn_team_boxes" in files and attempt(
        season, load_espn_turnovers, connection, season)
    if {"team_boxes", "player_boxes"} <= files.keys():
        attempt(season, map_boxes, connection, season, files, today)
    if "boxscores" in season.tables and not counted:
        # The players' turnovers stand in for the team's, so keep a stored count.
        season.tables["boxscores"].fallback = frozenset({"team_totals"})
    # Still missing: results without a verified box score, and past games nobody has a result for.
    connection.execute("CREATE TABLE IF NOT EXISTS verified (game_id TEXT)")
    season.pending = connection.execute(f"""
        SELECT s.game_id, s.game_date FROM slate s ANTI JOIN verified v USING (game_id)
        WHERE s.in_archive OR s.espn_final
          OR (s.game_date < ? AND coalesce(s.espn_status, '') NOT IN {CALLED_OFF})
        ORDER BY s.game_id""", [today]).fetchall()
    if "standings" in files:
        attempt(season, map_standings, connection, season)
    if "player_stats" in files:
        attempt(season, map_player_stats, connection, season, starts or [], files)
    map_players(connection, season)
    if "player_season_stats" in season.tables:
        attempt(season, map_leaders, connection, season)
    if "team_stats" in files and "league_standings" in season.tables:
        attempt(season, map_team_stats, connection, season)
    connection.close()
    return season


def attempt(season, mapper, *arguments):
    """Run one step. If its file is bad, report that and return False."""
    try:
        mapper(*arguments)
    except (ArchiveError, duckdb.Error) as error:
        season.errors.append(f"{mapper.__name__}: {reason(error)}")
        return False
    return True


def map_names(connection, source, priority):
    connection.execute(f"INSERT INTO names SELECT team_id, team_name, {priority} "
                       f"FROM {source} WHERE team_id > 0 AND team_name <> ''")


def map_games(connection, season, files, today, now):
    kinds = " ".join(f"WHEN '{prefix}' THEN '{name}'" for prefix, name in GAME_TYPES.items())
    # Before opening night the points columns are empty and carry no usable type.
    connection.execute(f"""
        CREATE TABLE slate AS
        SELECT s.game_id, CAST(s.game_date AS DATE) AS game_date,
               CASE left(s.game_id, 3) {kinds} END AS season_type,
               s.home_team_id, s.away_team_id, s.home_team_name, s.away_team_name,
               CAST(s.home_pts AS INTEGER) AS home_pts, CAST(s.away_pts AS INTEGER) AS away_pts,
               CAST(s.home_pts AS INTEGER) > 0 AND CAST(s.away_pts AS INTEGER) > 0 AS in_archive,
               coalesce(e.status = 'STATUS_FINAL' AND e.home_score > 0 AND e.away_score > 0,
                        false) AS espn_final,
               e.status AS espn_status, e.start_time, e.arena, e.attendance, e.line_score,
               e.home_score AS espn_home, e.away_score AS espn_away
        FROM schedule s
        LEFT JOIN espn e ON e.game_date = CAST(s.game_date AS DATE)
          AND e.home_team_id = s.home_team_id AND e.away_team_id = s.away_team_id
        WHERE left(s.game_id, 3) IN ({", ".join(f"'{prefix}'" for prefix in GAME_TYPES)})
          AND s.home_team_id IS NOT NULL AND s.away_team_id IS NOT NULL""")
    total, distinct = connection.execute(
        "SELECT count(*), count(DISTINCT game_id) FROM slate").fetchone()
    if total == 0 or total != distinct:
        raise ArchiveError(f"Schedule for {season_label(season.year)} has {total} rows "
                           f"and {distinct} distinct games")
    # A nickname per team, as used that season.
    connection.execute("CREATE TABLE names (team_id BIGINT, name TEXT, priority INTEGER)")
    for priority, source in enumerate(("team_boxes", "standings")):
        if source in files:
            attempt(season, map_names, connection, source, priority)
    connection.execute("""CREATE TABLE nicknames AS
        SELECT team_id, arg_min(name, priority) AS name FROM names GROUP BY team_id""")
    # An unplayed game that is called off or days old was cancelled, or is waiting for a new date.
    season.tables["games"] = query(connection, f"""
        SELECT CASE WHEN espn_final AND NOT coalesce(in_archive, false) THEN ?::TIMESTAMPTZ
                    ELSE ?::TIMESTAMPTZ END AS observed_at,
               game_id, CAST(game_date AS TEXT) AS date, start_time,
               home_team_id, coalesce(h.name, home_team_name) AS home_team_name,
               CASE WHEN in_archive THEN home_pts WHEN espn_final THEN espn_home
                    END AS home_team_score,
               away_team_id, coalesce(a.name, away_team_name) AS away_team_name,
               CASE WHEN in_archive THEN away_pts WHEN espn_final THEN espn_away
                    END AS away_team_score,
               ? AS season, season_type
        FROM slate
        LEFT JOIN nicknames h ON h.team_id = home_team_id
        LEFT JOIN nicknames a ON a.team_id = away_team_id
        WHERE in_archive OR espn_final
          OR (game_date >= ? AND coalesce(espn_status, '') NOT IN {CALLED_OFF})
        ORDER BY game_id""",
        [now, files["schedule"].observed_at, season.year - 1, today - timedelta(days=3)])


def map_boxes(connection, season, files, today):
    connection.execute("""
        CREATE TABLE lines AS
        SELECT p.*, s.game_date,
               CAST(split_part(p.minutes, ':', 1) AS INTEGER) * 60
                 + coalesce(TRY_CAST(split_part(p.minutes, ':', 2) AS INTEGER), 0) AS seconds
        FROM player_boxes p JOIN slate s USING (game_id)
        WHERE s.in_archive AND p.person_id > 0 AND p.team_id > 0
          AND coalesce(p.minutes, '') <> ''
          AND trim(coalesce(p.first_name, '') || coalesce(p.family_name, '')) <> ''""")
    # Some lines repeat a "did not play" comment beside real minutes, so minutes decide.
    connection.execute("""DELETE FROM lines WHERE seconds = 0 AND points = 0
        AND comment LIKE 'DNP%'""")
    connection.execute("""
        CREATE TABLE checks AS
        WITH sums AS (
          SELECT game_id, team_id, sum(points) AS points, count(*) AS players,
                 sum(seconds) / 60.0 AS minutes
          FROM lines GROUP BY ALL
        ), teams AS (
          SELECT game_id, team_id, points,
                 TRY_CAST(split_part(minutes, ':', 1) AS INTEGER) AS minutes FROM team_boxes
        )
        SELECT s.game_id, s.game_date, s.home_pts, s.away_pts,
               th.points AS home_box, ta.points AS away_box,
               ph.points AS home_players, pa.points AS away_players,
               coalesce(ph.players >= 5 AND pa.players >= 5, false) AS has_players,
               -- Team minutes give the overtimes: 240 in regulation and 25 more for each.
               coalesce(
                 CASE WHEN th.minutes >= 240 AND th.minutes % 25 = 15
                      THEN (th.minutes - 240) // 25 END,
                 CASE WHEN ta.minutes >= 240 AND ta.minutes % 25 = 15
                      THEN (ta.minutes - 240) // 25 END,
                 greatest(0, CAST(round((ph.minutes - 240) / 25) AS INTEGER))) AS overtimes
        FROM slate s
        LEFT JOIN teams th ON th.game_id = s.game_id AND th.team_id = s.home_team_id
        LEFT JOIN teams ta ON ta.game_id = s.game_id AND ta.team_id = s.away_team_id
        LEFT JOIN sums ph ON ph.game_id = s.game_id AND ph.team_id = s.home_team_id
        LEFT JOIN sums pa ON pa.game_id = s.game_id AND pa.team_id = s.away_team_id
        WHERE s.in_archive""")
    # A fresh mismatch is usually a correction in progress, so hold that game back. Old
    # mismatches are errors in the NBA's own record: publish what the NBA says and report it.
    connection.execute("""
        CREATE TABLE verified AS
        SELECT *, home_players IS DISTINCT FROM home_pts
               OR away_players IS DISTINCT FROM away_pts AS mismatch
        FROM checks
        WHERE has_players AND home_box = home_pts AND away_box = away_pts
          AND (game_date < ? OR (home_players = home_pts AND away_players = away_pts))""",
        [today - timedelta(days=3)])
    for game_id, day, home, away, home_sum, away_sum in connection.execute("""
            SELECT game_id, game_date, home_pts, away_pts, home_players, away_players
            FROM verified WHERE mismatch ORDER BY game_id""").fetchall():
        season.warnings.append(f"{game_id} on {day}: player points {home_sum}-{away_sum} "
                               f"differ from the {home}-{away} final")

    current = season.year >= season_end_year(today)
    totals = """{
        'team_id': b.team_id, 'team_name': team_name, 'team_abbreviation': team_tricode,
        'minutes': (240 + 25 * overtimes) || ':00',
        'field_goals_made': field_goals_made, 'field_goals_attempted': field_goals_attempted,
        'field_goal_pct': round(field_goals_percentage, 3),
        'three_point_made': three_pointers_made,
        'three_point_attempted': three_pointers_attempted,
        'three_point_pct': round(three_pointers_percentage, 3),
        'free_throws_made': free_throws_made, 'free_throws_attempted': free_throws_attempted,
        'free_throw_pct': round(free_throws_percentage, 3),
        'offensive_rebounds': rebounds_offensive, 'defensive_rebounds': rebounds_defensive,
        'rebounds': rebounds_total, 'assists': assists, 'steals': steals, 'blocks': blocks,
        'turnovers': CASE WHEN player_turnovers = turnovers AND all_turnovers >= turnovers
                          THEN all_turnovers ELSE turnovers END,
        'fouls': fouls_personal, 'points': points}"""
    identity = """{'team_id': %s.team_id, 'team_name': %s.team_name, 'team_city': %s.team_city,
        'team_abbreviation': %s.team_tricode, 'score': %s.points, 'record': NULL,
        'is_home': %s}"""
    season.tables["boxscores"] = query(connection, f"""
        WITH t AS (SELECT b.*, {totals} AS totals
                   FROM team_boxes b JOIN verified v USING (game_id)
                   LEFT JOIN espn_turnovers e
                     ON e.game_date = v.game_date AND e.team_id = b.team_id)
        SELECT ?::TIMESTAMPTZ AS observed_at, s.game_id,
               'Final' || CASE v.overtimes WHEN 0 THEN '' WHEN 1 THEN '/OT'
                          ELSE '/OT' || v.overtimes END AS status,
               CAST(s.game_date AS TEXT) AS game_date, s.start_time,
               -- ESPN labels old games with today's arena name, so only trust it this season.
               CASE WHEN ? THEN regexp_replace(s.arena, ' \([^)]*\)$', '') END AS arena,
               CAST(s.attendance AS TEXT) AS attendance,
               CAST(to_json({identity % (*["h"] * 5, "true")}) AS TEXT) AS home_team,
               CAST(to_json({identity % (*["a"] * 5, "false")}) AS TEXT) AS away_team,
               CASE WHEN s.espn_home = s.home_pts AND s.espn_away = s.away_pts
                    THEN s.line_score END AS line_score,
               CAST(to_json([h.totals, a.totals]) AS TEXT) AS team_totals
        FROM verified v JOIN slate s USING (game_id)
        JOIN t h ON h.game_id = s.game_id AND h.team_id = s.home_team_id
        JOIN t a ON a.game_id = s.game_id AND a.team_id = s.away_team_id
        ORDER BY s.game_id""", [files["team_boxes"].observed_at, current])
    season.tables["boxscore_players"] = query(connection, f"""
        SELECT game_id, CAST(person_id AS TEXT) AS player_id,
               trim(coalesce(first_name, '') || ' ' || coalesce(family_name, '')) AS player_name,
               team_id, team_tricode AS team_abbreviation,
               printf('%d:%02d', seconds // 60, seconds % 60) AS minutes,
               'traditional' AS stat_type,
               {"nullif(position, '')" if season.year >= BOX_STARTERS_FROM else "NULL"}
                 AS start_position,
               field_goals_made, field_goals_attempted,
               round(field_goals_percentage, 3) AS field_goal_pct,
               three_pointers_made AS three_point_made,
               three_pointers_attempted AS three_point_attempted,
               round(three_pointers_percentage, 3) AS three_point_pct,
               free_throws_made, free_throws_attempted,
               round(free_throws_percentage, 3) AS free_throw_pct,
               rebounds_offensive AS offensive_rebounds, rebounds_defensive AS defensive_rebounds,
               rebounds_total AS rebounds, assists, steals, blocks, turnovers,
               fouls_personal AS fouls, points, CAST(plus_minus_points AS INTEGER) AS plus_minus
        FROM lines SEMI JOIN verified USING (game_id)
        ORDER BY game_id, person_id""")


def map_standings(connection, season):
    rows = query(connection, """
        SELECT ? AS season, team_id, conference, playoff_rank AS conference_rank, division,
               division_rank, wins, losses, win_pct, conference_games_back AS games_back,
               division_games_back, record, nullif(home, '') AS home_record,
               nullif(road, '') AS road_record, nullif(l10, '') AS last_ten,
               nullif(str_current_streak, '') AS streak
        FROM standings ORDER BY team_id""", [season_label(season.year)])
    expected = 29 if season.year <= 2004 else 30
    wins, losses = connection.execute("SELECT sum(wins), sum(losses) FROM standings").fetchone()
    if len(rows) != expected or wins != losses:
        raise ArchiveError(f"Standings for {season_label(season.year)} have {len(rows)} teams, "
                           f"{wins} wins and {losses} losses")
    # Only 002 games count. The NBA Cup final does not, which is easy to miss.
    behind = connection.execute("""
        WITH results AS (
          SELECT home_team_id AS team_id, home_pts > away_pts AS won FROM slate
          WHERE in_archive AND season_type = 'Regular Season'
          UNION ALL
          SELECT away_team_id, away_pts > home_pts FROM slate
          WHERE in_archive AND season_type = 'Regular Season'
        ), records AS (
          SELECT team_id, count(*) FILTER (won) AS wins, count(*) FILTER (NOT won) AS losses
          FROM results GROUP BY team_id
        )
        SELECT count(*) FROM standings s LEFT JOIN records r USING (team_id)
        WHERE s.wins <> coalesce(r.wins, 0) OR s.losses <> coalesce(r.losses, 0)""").fetchone()[0]
    if behind:
        season.warnings.append(f"Standings differ from game results for {behind} teams")
    season.tables["league_standings"] = rows


def map_player_stats(connection, season, starts, files):
    kinds = " ".join(f"WHEN '{raw}' THEN '{name}'" for raw, name in STAT_TYPES.items())
    connection.execute("""CREATE TABLE starts
        (player_id BIGINT, season_type TEXT, games_started INTEGER)""")
    if season.year >= BOX_STARTERS_FROM and "player_boxes" in files:
        connection.execute("""INSERT INTO starts
            SELECT person_id, s.season_type, count(*) FROM player_boxes p JOIN slate s
              USING (game_id)
            WHERE p.position <> '' AND s.season_type IN ('Regular Season', 'Playoffs')
            GROUP BY ALL""")
    elif starts:
        connection.executemany("INSERT INTO starts VALUES (?, ?, ?)", starts)
    known = connection.execute("SELECT DISTINCT season_type FROM starts").fetchall()
    connection.execute(f"""
        CREATE TABLE player_totals AS
        SELECT t.player_id, trim(t.player_name) AS player_name, t.team_id, t.team_abbreviation,
               CASE t.season_type {kinds} END AS season_type, CAST(t.age AS INTEGER) AS age,
               t.gp, t.min, t.pts, t.oreb, t.dreb, t.reb, t.ast, t.stl, t.blk, t.tov, t.pf,
               t.fgm, t.fga, t.fg_pct, t.fg3m, t.fg3a, t.fg3_pct, t.ftm, t.fta, t.ft_pct,
               a.ts_pct
        FROM player_stats t
        LEFT JOIN player_stats a ON a.player_id = t.player_id AND a.season_type = t.season_type
          AND a.measure_type = 'advanced' AND a.per_mode = 'totals'
        WHERE t.measure_type = 'base' AND t.per_mode = 'totals' AND t.gp > 0
          AND t.season_type IN ({", ".join(f"'{name}'" for name in STAT_TYPES)})""")
    connection.execute("""CREATE TABLE season_totals AS
        SELECT ? AS season, p.*, CASE WHEN list_contains(?, p.season_type)
          THEN coalesce(s.games_started, 0) END AS gs
        FROM player_totals p LEFT JOIN starts s
          ON s.player_id = p.player_id AND s.season_type = p.season_type""",
        [season_label(season.year), [name for (name,) in known]])
    season.tables["player_season_stats"] = query(connection, PLAYER_SEASONS)


def map_players(connection, season):
    """Everyone the other tables refer to, from whichever files could be read."""
    named = {
        "player_season_stats": "SELECT player_id, player_name AS full_name FROM player_totals",
        "boxscore_players": """SELECT person_id AS player_id,
            trim(coalesce(first_name, '') || ' ' || coalesce(family_name, '')) AS full_name
            FROM lines""",
    }
    sources = [select for table, select in named.items() if table in season.tables]
    if sources:
        season.tables["players"] = query(connection, f"""
            SELECT CAST(player_id AS TEXT) AS player_id, min(full_name) AS full_name
            FROM ({" UNION ALL ".join(sources)})
            WHERE full_name <> '' GROUP BY player_id ORDER BY player_id""")


def map_leaders(connection, season):
    """Rank per-game leaders with the NBA's qualification rules.

    Since 2013-14 a player qualifies by playing 70% of his team's games. Before that he needed
    70 games, or 1,400 points, 800 rebounds, 400 assists, 125 steals or 100 blocks. Shooting
    percentages need 300 field goals, 125 free throws or 82 threes made (55 threes from
    1999-00 to 2012-13). These numbers are for 82 games and shrink with a shorter schedule
    or a season in progress. The NBA publishes no playoff rule, so the playoffs use 70% of the
    team's games, and percentages need 3 field goals, 1.5 free throws or 1 three a team game.
    """
    connection.execute("""CREATE TABLE team_games AS
        SELECT team_id, season_type, count(*) AS games FROM (
          SELECT home_team_id AS team_id, season_type FROM slate WHERE in_archive
          UNION ALL SELECT away_team_id, season_type FROM slate WHERE in_archive)
        GROUP BY ALL""")
    older_rule = season.year <= 2013
    share = 70 / 82 if older_rule else 0.7
    threes = 55 if 2000 <= season.year <= 2013 else 82
    per_game = {"PTS": ("pts", 1400), "REB": ("reb", 800), "AST": ("ast", 400),
                "STL": ("stl", 125), "BLK": ("blk", 100), "TOV": ("tov", None),
                "MIN": ("min", None), "EFF": ("eff", None)}
    shooting = {"FG_PCT": ("fgm", "fga", 300, 3), "FG3_PCT": ("fg3m", "fg3a", threes, 1),
                "FT_PCT": ("ftm", "fta", 125, 1.5)}
    parts = []
    for category, (column, minimum) in per_game.items():
        total = f"OR {column} >= {minimum} * g.games / 82" if older_rule and minimum else ""
        parts.append(f"""SELECT p.*, '{category}' AS stat_category, {column} / gp AS exact,
            {rounded(column, "gp")} AS stat_value
            FROM scored p JOIN team_games g USING (team_id, season_type)
            WHERE CASE p.season_type WHEN 'Playoffs' THEN gp >= 0.7 * g.games
                  ELSE gp >= {share} * g.games {total} END""")
    for category, (made, tried, regular, playoffs) in shooting.items():
        parts.append(f"""SELECT p.*, '{category}' AS stat_category, {made} / {tried} AS exact,
            {rounded(made, tried, 3)} AS stat_value
            FROM scored p JOIN team_games g USING (team_id, season_type)
            WHERE {tried} > 0 AND {made} >= g.games * CASE p.season_type
              WHEN 'Playoffs' THEN {playoffs} ELSE {regular} / 82 END""")
    season.tables["league_leader_rows"] = query(connection, f"""
        WITH scored AS (SELECT *, pts + reb + ast + stl + blk - (fga - fgm) - (fta - ftm) - tov
                          AS eff FROM player_totals),
        qualified AS ({" UNION ALL ".join(parts)}),
        ranked AS (SELECT *, rank() OVER (PARTITION BY season_type, stat_category
                                          ORDER BY exact DESC) AS place FROM qualified)
        SELECT ? AS season, season_type, 'PerGame' AS per_mode, stat_category, place AS rank,
               CAST(player_id AS TEXT) AS player_id, player_name, team_id, team_abbreviation,
               gp AS games_played, {rounded("min", "gp")} AS minutes,
               {rounded("pts", "gp")} AS points, {rounded("reb", "gp")} AS rebounds,
               {rounded("ast", "gp")} AS assists, {rounded("stl", "gp")} AS steals,
               {rounded("blk", "gp")} AS blocks, {rounded("tov", "gp")} AS turnovers,
               {rounded("eff", "gp")} AS efficiency, stat_value
        FROM ranked WHERE place <= {LEADER_LIMIT}
        ORDER BY season_type, stat_category, place, player_id""", [season_label(season.year)])


def map_team_stats(connection, season):
    label = season_label(season.year)
    # The Finals are the only playoff series between conferences.
    connection.execute("""
        CREATE TABLE playoff_records AS
        WITH results AS (
          SELECT home_team_id AS team_id, away_team_id AS opponent, home_pts > away_pts AS won
          FROM slate WHERE in_archive AND season_type = 'Playoffs'
          UNION ALL
          SELECT away_team_id, home_team_id, away_pts > home_pts
          FROM slate WHERE in_archive AND season_type = 'Playoffs'
        ), finals AS (
          SELECT r.team_id, count(*) FILTER (won) AS won, count(*) FILTER (NOT won) AS lost
          FROM results r JOIN standings t ON t.team_id = r.team_id
          JOIN standings o ON o.team_id = r.opponent
          WHERE t.conference <> o.conference GROUP BY r.team_id
        )
        SELECT r.team_id, count(*) FILTER (r.won) AS wins, count(*) FILTER (NOT r.won) AS losses,
               any_value(CASE WHEN f.won = 4 THEN 'LEAGUE CHAMPION'
                              WHEN f.lost = 4 THEN 'FINALS APPEARANCE' END) AS finals_result
        FROM results r LEFT JOIN finals f USING (team_id) GROUP BY r.team_id""")
    season.tables["team_season_history"] = query(connection, """
        SELECT ? AS season, t.team_id, 'Regular Season' AS season_type,
               CASE t.per_mode WHEN 'totals' THEN 'Totals' ELSE 'PerGame' END AS per_mode,
               s.team_city, s.team_name, t.gp AS games_played, t.w AS wins, t.l AS losses,
               t.w_pct AS win_pct, s.playoff_rank AS conference_rank, s.division_rank,
               coalesce(p.wins, 0) AS playoff_wins, coalesce(p.losses, 0) AS playoff_losses,
               p.finals_result, t.pts AS points, t.fg_pct AS field_goal_pct,
               t.fg3_pct AS three_point_pct
        FROM team_stats t JOIN standings s USING (team_id)
        LEFT JOIN playoff_records p USING (team_id)
        WHERE t.season_type = 'regular-season' AND t.measure_type = 'base'
          AND t.per_mode IN ('totals', 'pergame')
        ORDER BY team_id, per_mode""", [label])
    season.tables["team_advanced_stats"] = query(connection, """
        SELECT ? AS season, b.team_id, b.pts AS ppg, o.opp_pts AS ppg_allowed,
               a.off_rating AS ortg, a.off_rating_rank AS ortg_rank, a.def_rating AS drtg,
               a.def_rating_rank AS drtg_rank, b.ast AS apg, b.tov AS topg, a.net_rating AS netrtg
        FROM team_stats b
        LEFT JOIN team_stats o ON o.team_id = b.team_id AND o.season_type = b.season_type
          AND o.per_mode = 'pergame' AND o.measure_type = 'opponent'
        LEFT JOIN team_stats a ON a.team_id = b.team_id AND a.season_type = b.season_type
          AND a.per_mode = 'pergame' AND a.measure_type = 'advanced'
        WHERE b.season_type = 'regular-season' AND b.measure_type = 'base'
          AND b.per_mode = 'pergame'
        ORDER BY b.team_id""", [label])
    # The team statistics page reads this list as one stored snapshot.
    season.tables["api_snapshots"] = query(connection, """
        SELECT ? AS cache_key, CAST(to_json(list({
            'team_id': b.team_id, 'team_abbreviation': n.abbreviation, 'team_name': b.team_name,
            'games_played': b.gp, 'wins': b.w, 'losses': b.l, 'win_pct': b.w_pct,
            'points': b.pts, 'field_goal_pct': b.fg_pct, 'rebounds': b.reb, 'assists': b.ast,
            'steals': b.stl, 'blocks': b.blk, 'turnovers': b.tov, 'plus_minus': b.plus_minus
          } ORDER BY b.team_name)) AS TEXT) AS payload
        FROM team_stats b LEFT JOIN (
          SELECT team_id, arg_max(abbreviation, game_date) AS abbreviation FROM (
            SELECT home_team_id AS team_id, home_team_abbreviation AS abbreviation, game_date
            FROM schedule WHERE left(game_id, 3) = '002'
            UNION ALL SELECT away_team_id, away_team_abbreviation, game_date
            FROM schedule WHERE left(game_id, 3) = '002') GROUP BY team_id) n USING (team_id)
        WHERE b.season_type = 'regular-season' AND b.measure_type = 'base'
          AND b.per_mode = 'pergame'
        HAVING count(*) > 0""", [f"team_stats:{label}:Base:PerGame"])
