"""Read-only checks of the stored history against facts that do not change."""

TABLES = {
    "games": "season::text", "boxscores": None, "boxscore_players": None,
    "player_season_stats": "season", "league_standings": "season",
    "team_season_history": "season", "team_advanced_stats": "season",
    "league_leader_rows": "season", "players": None, "player_info": None,
    "player_awards": "season", "team_details": None,
}
# The NBA's own box scores for these two games do not add up to the final score.
KNOWN_MISMATCHES = {"0029800661", "0029900712"}

SCORES = """
    SELECT g.game_id FROM games g JOIN boxscores b USING (game_id)
    JOIN LATERAL (
      SELECT sum(points) FILTER (WHERE team_id = g.home_team_id) AS home,
             sum(points) FILTER (WHERE team_id = g.away_team_id) AS away
      FROM boxscore_players p WHERE p.game_id = g.game_id) s ON true
    WHERE s.home IS DISTINCT FROM g.home_team_score OR s.away IS DISTINCT FROM g.away_team_score
       OR (b.home_team::jsonb->>'score')::int IS DISTINCT FROM g.home_team_score
       OR (b.away_team::jsonb->>'score')::int IS DISTINCT FROM g.away_team_score
    ORDER BY 1"""
WITHOUT_BOX = """
    SELECT g.game_id FROM games g LEFT JOIN boxscores b USING (game_id)
    WHERE g.home_team_score IS NOT NULL AND b.game_id IS NULL ORDER BY 1"""
STANDINGS = """
    WITH results AS (
      SELECT season, home_team_id AS team_id, home_team_score > away_team_score AS won FROM games
      WHERE season_type = 'Regular Season' AND home_team_score IS NOT NULL
      UNION ALL
      SELECT season, away_team_id, away_team_score > home_team_score FROM games
      WHERE season_type = 'Regular Season' AND home_team_score IS NOT NULL
    ), records AS (
      SELECT season, team_id, count(*) FILTER (WHERE won) AS wins,
             count(*) FILTER (WHERE NOT won) AS losses FROM results GROUP BY 1, 2)
    SELECT s.season || ' ' || s.team_id FROM league_standings s
    LEFT JOIN records r ON r.team_id = s.team_id AND r.season = left(s.season, 4)::int
    WHERE (s.wins, s.losses) IS DISTINCT FROM (r.wins::smallint, r.losses::smallint) ORDER BY 1"""
FINALS = """
    SELECT season FROM team_season_history WHERE per_mode = 'Totals'
    GROUP BY season
    HAVING (count(*) FILTER (WHERE finals_result = 'LEAGUE CHAMPION') <> 1
         OR count(*) FILTER (WHERE finals_result = 'FINALS APPEARANCE') <> 1)
       AND season < (SELECT max(season) FROM league_standings) ORDER BY 1"""
FACTS = [
    ("Jordan 1996-97: games, points, per game", (82, 2431, 29.6), """
        SELECT games_played, points, round(points_pg::numeric, 1)::float FROM player_season_stats
        WHERE player_id = '893' AND season = '1996-97' AND season_type = 'Regular Season'"""),
    ("Warriors 2015-16 record", ("73-9",), """
        SELECT record FROM league_standings WHERE season = '2015-16' AND team_id = 1610612744"""),
    ("LeBron through 2022-23: games, points, rebounds, assists", (1421, 38652, 10667, 10420), """
        SELECT sum(games_played)::int, sum(points)::int, sum(rebounds)::int, sum(assists)::int
        FROM player_season_stats WHERE player_id = '2544' AND season_type = 'Regular Season'
          AND season <= '2022-23'"""),
    ("Career points: Jordan, Abdul-Jabbar, Chamberlain", (32292, 38387, 31419), """
        SELECT sum(points) FILTER (WHERE player_id = '893')::int,
               sum(points) FILTER (WHERE player_id = '76003')::int,
               sum(points) FILTER (WHERE player_id = '76375')::int
        FROM player_season_stats WHERE season_type = 'Regular Season'"""),
    ("statistics stored for seasons before the NBA kept them", (0,), """
        SELECT count(*)::int FROM player_season_stats
        WHERE season < '1973-74' AND (steals IS NOT NULL OR steals_pg IS NOT NULL
                OR blocks IS NOT NULL OR blocks_pg IS NOT NULL)
           OR season < '1979-80' AND (three_point_attempted IS NOT NULL
                OR three_point_pct_pg IS NOT NULL)"""),
    ("season totals with more shots made than tried", (0,), """
        SELECT count(*)::int FROM player_season_stats
        WHERE field_goals_made > field_goals_attempted
           OR three_point_made > three_point_attempted
           OR free_throws_made > free_throws_attempted"""),
    ("2015-16 champion", ("Cavaliers",), """
        SELECT team_name FROM team_season_history WHERE season = '2015-16'
          AND per_mode = 'Totals' AND finals_result = 'LEAGUE CHAMPION'"""),
]


def verify(connection):
    counts = {}
    for table, season in TABLES.items():
        span = f"min({season}), max({season})" if season else "NULL, NULL"
        total, first, last = connection.execute(
            f"SELECT count(*), {span} FROM {table}").fetchone()
        counts[table] = {"rows": total, **({"from": first, "to": last} if season else {})}
    checks = {}
    for name, statement, expected in (
        ("box scores that do not add up", SCORES, KNOWN_MISMATCHES),
        ("results without a box score", WITHOUT_BOX, set()),
        ("standings that differ from results", STANDINGS, set()),
        ("finished seasons without one champion and one finalist", FINALS, set()),
    ):
        found = {row[0] for row in connection.execute(statement).fetchall()}
        checks[name] = {"ok": found <= expected, "count": len(found), "examples": sorted(found)[:5]}
    for name, expected, statement in FACTS:
        found = connection.execute(statement).fetchone()
        checks[name] = {"ok": found == expected, "found": found}
    size = connection.execute("SELECT pg_database_size(current_database())").fetchone()[0]
    return {"event": "archive_verify", "ok": all(check["ok"] for check in checks.values()),
            "database_mb": round(size / 1e6), "tables": counts, "checks": checks}
