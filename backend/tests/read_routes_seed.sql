-- Small, hand-checkable data set for tests/test_read_routes.py.
-- Current-season dates are relative to today's date in New York.
CREATE TEMP TABLE clock AS
SELECT today, start_year, start_year || '-' || lpad(((start_year + 1) % 100)::text, 2, '0') AS season
FROM (
  SELECT today, extract(year FROM today)::int - (extract(month FROM today) < 10)::int AS start_year
  FROM (SELECT (now() AT TIME ZONE 'America/New_York')::date AS today) d
) y;

INSERT INTO teams (team_id, abbreviation, city, name, conference, division) VALUES
  (1610612738, 'BOS', 'Boston', 'Celtics', 'East', 'Atlantic'),
  (1610612744, 'GSW', 'Golden State', 'Warriors', 'West', 'Pacific'),
  (1610612747, 'LAL', 'Los Angeles', 'Lakers', 'West', 'Pacific'),
  (1610612760, 'OKC', 'Oklahoma City', 'Thunder', 'West', 'Northwest');

INSERT INTO players (player_id, full_name, current_team_id, is_active, height, weight, draft_year, draft_pick, country, college) VALUES
  ('2544', 'LeBron James', 1610612747, 'true', '6-9', 250, 2003, '1', 'USA', NULL),
  ('203999', 'Nikola Jokić', NULL, 'true', NULL, NULL, NULL, NULL, NULL, NULL),
  ('201939', 'Stephen Curry', 1610612744, 'true', NULL, NULL, NULL, NULL, NULL, NULL),
  ('977', 'Kobe Bryant', NULL, 'false', '6-6', 212, 1996, '13', 'USA', NULL),
  ('951', 'Ray Allen', NULL, 'false', NULL, NULL, NULL, NULL, 'USA', 'Connecticut'),
  ('56', 'Gary Payton', NULL, 'false', NULL, NULL, NULL, NULL, NULL, NULL),
  ('200766', 'Marcus Williams', NULL, 'false', NULL, NULL, NULL, NULL, NULL, NULL),
  ('201173', 'Marcus Williams', NULL, 'false', NULL, NULL, NULL, NULL, NULL, NULL);

INSERT INTO player_info (player_id, first_name, last_name, display_name, position, jersey, birthdate, age, school, country, team_id) VALUES
  ('2544', 'LeBron', 'James', 'LeBron James', 'F', '23', '1984-12-30T00:00:00', 19, 'St. Vincent-St. Mary HS (OH)', 'USA', 1610612747);

INSERT INTO player_awards (player_id, season, description, subtype1, month, all_nba_team_number) VALUES
  ('2544', '2011-12', 'NBA Most Valuable Player', NULL, NULL, NULL),
  ('2544', '2003-04', 'NBA Rookie of the Year', NULL, NULL, NULL);

INSERT INTO team_details (team_id, year_founded, arena, championships, social_sites) VALUES
  (1610612747, '1948', 'Crypto.com Arena', '["2010", "2020"]', '{"X": "https://x.com/Lakers"}');

-- Current season: finals two days ago and yesterday, one game tonight, one next week,
-- an undecided matchup, a preseason game, and a future game.
INSERT INTO games (game_id, date, start_time, home_team_id, home_team_name, home_team_score, away_team_id, away_team_name, away_team_score, season)
SELECT v.game_id, (today + v.days)::text, NULLIF(v.tip, ''), v.home, v.home_name, v.hs, v.away, v.away_name, v.aws, start_year
FROM clock, (VALUES
  ('0022600001', -2, '',  1610612747::bigint, 'Lakers', 110, 1610612738::bigint, 'Celtics', 100),
  ('0022600002', -1, '',  1610612738, 'Celtics', 90, 1610612747, 'Lakers', 101),
  ('0022600003', 0, '2026-12-25T01:00:00+00:00', 1610612744, 'Warriors', 0, 1610612747, 'Lakers', 0),
  ('0022600004', 6, NULL, 1610612747, 'Lakers', NULL, 1610612744, 'Warriors', NULL),
  ('0022600005', 9, NULL, 1610612738, 'Celtics', NULL, 1610612744, 'Warriors', NULL),
  ('0062600001', 5, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
  ('0012600001', -30, '', 1610612738, 'Celtics', 99, 1610612747, 'Lakers', 98)
) AS v(game_id, days, tip, home, home_name, hs, away, away_name, aws);

INSERT INTO boxscores (game_id, status, arena, home_team, away_team) VALUES
  ('0022600001', 'Final/OT', 'Crypto.com Arena',
   '{"team_id":1610612747,"score":110,"is_home":true}', '{"team_id":1610612738,"score":100,"is_home":false}');

-- 2003-04: two regular-season games and one playoff game, Seattle against the Lakers.
INSERT INTO games (game_id, date, home_team_id, home_team_name, home_team_score, away_team_id, away_team_name, away_team_score, season) VALUES
  ('0020300010', '2003-11-01', 1610612760, 'SuperSonics', 100, 1610612747, 'Lakers', 90, 2003),
  ('0020300020', '2003-12-01', 1610612747, 'Lakers', 120, 1610612760, 'SuperSonics', 100, 2003),
  ('0040300101', '2004-04-20', 1610612747, 'Lakers', 105, 1610612760, 'SuperSonics', 95, 2003);

INSERT INTO boxscore_players (game_id, player_id, player_name, team_id, team_abbreviation, minutes,
  field_goals_made, field_goals_attempted, field_goal_pct, three_point_made, three_point_attempted, three_point_pct,
  free_throws_made, free_throws_attempted, free_throw_pct, offensive_rebounds, defensive_rebounds,
  rebounds, assists, steals, blocks, turnovers, fouls, points, plus_minus) VALUES
  ('0020300010', '951', 'Ray Allen', 1610612760, 'SEA', '40:30', 10, 20, .5, 4, 8, .5, 6, 6, 1, 1, 4, 5, 6, 2, 0, 3, 2, 30, 10),
  ('0020300010', '977', 'Kobe Bryant', 1610612747, 'LAL', '41', 12, 30, .4, 1, 4, .25, 5, 6, .833, 2, 6, 8, 4, 1, 1, 5, 3, 30, -10),
  ('0020300010', '56', 'Gary Payton', 1610612747, 'LAL', NULL, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0),
  ('0020300020', '951', 'Ray Allen', 1610612760, 'SEA', '38', 6, 20, .3, 2, 10, .2, 2, 2, 1, 0, 3, 3, 4, 0, 0, 1, 1, 16, -20),
  ('0020300020', '977', 'Kobe Bryant', 1610612747, 'LAL', '36', 15, 25, .6, 3, 5, .6, 7, 8, .875, 1, 5, 6, 8, 3, 0, 2, 2, 40, 20),
  ('0020300020', '56', 'Gary Payton', 1610612747, 'LAL', '0', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, -2),
  ('0040300101', '977', 'Kobe Bryant', 1610612747, 'LAL', '44', 11, 22, .5, 2, 6, .333, 7, 7, 1, 1, 6, 7, 5, 2, 1, 4, 3, 31, 10);

-- The published average counts turnovers charged to a team; Seattle's covers other games.
INSERT INTO api_snapshots (cache_key, payload) VALUES ('team_stats:2003-04:Base:PerGame',
  '[{"team_id":1610612747,"games_played":2,"turnovers":14.5},{"team_id":1610612760,"games_played":1,"turnovers":20}]');

-- Season averages. 951 changed teams (no team) and misses 58 games but clears 1,400 points.
-- 56 played only five games.
INSERT INTO player_season_stats (season, player_id, team_id, games_played, games_started, minutes_pg, points_pg, rebounds_pg, assists_pg, steals_pg, blocks_pg, field_goal_pct_pg, three_point_pct_pg, free_throw_pct_pg, true_shooting_pct_pg, season_type) VALUES
  ('2003-04', '977', 1610612747, 65, 64, 37.6, 24.0, 5.5, 5.1, 1.7, 0.4, .438, .327, .852, .551, 'Regular Season'),
  ('2003-04', '951', NULL, 56, 56, 38.4, 25.5, 5.1, 4.8, 1.3, 0.2, .44, .392, .904, .575, 'Regular Season'),
  ('2003-04', '56', 1610612747, 5, 5, 34.5, 40.0, 4.2, 5.5, 1.2, 0.2, .471, .333, .714, .53, 'Regular Season'),
  ('2003-04', '2544', 1610612747, 79, 79, 39.5, 20.9, 5.5, 5.9, 1.6, 0.7, .417, .29, .754, .488, 'Regular Season'),
  ('2003-04', '977', 1610612747, 22, 22, 44.2, 24.5, 4.7, 5.5, 1.9, 0.3, .413, .247, .813, .506, 'Playoffs');
INSERT INTO player_season_stats (season, player_id, team_id, games_played, minutes_pg, points_pg, rebounds_pg, assists_pg)
SELECT season, '2544', 1610612747, 21, 36.5, 35.9, 6.8, 7.9 FROM clock;

INSERT INTO league_standings (season, team_id, conference, conference_rank, division, division_rank, wins, losses, win_pct, record) VALUES
  ('2003-04', 1610612747, 'West', 2, 'Pacific', 1, 56, 26, .683, '56-26'),
  ('2003-04', 1610612760, 'West', 12, 'Northwest', 5, 37, 45, .451, '37-45');
INSERT INTO league_standings (season, team_id, conference, conference_rank, wins, losses, win_pct, record)
SELECT season, 1610612747, 'West', 1, 2, 0, 1, '2-0' FROM clock;

INSERT INTO team_season_history (season, team_id, team_city, team_name, games_played, wins, losses, win_pct, conference_rank, playoff_wins, playoff_losses, finals_result, points) VALUES
  ('2003-04', 1610612747, 'Los Angeles', 'Lakers', 82, 56, 26, .683, 2, 13, 9, 'FINALS APPEARANCE', 8056);
INSERT INTO team_advanced_stats (season, team_id, ppg, ppg_allowed, ortg, drtg, netrtg) VALUES
  ('2003-04', 1610612747, 98.2, 94.3, 105.5, 101.3, 4.2);

-- 200 has official totals and every box score of a three-game season; 201 has only averages.
-- 202 played before box scores were stored, and before the league counted steals.
-- 203 played before it counted rebounds or minutes.
INSERT INTO players (player_id, full_name) VALUES
  ('200', 'Zed Exact'), ('201', 'Zed Rounded'), ('202', 'Zed Early'),
  ('203', 'Zed First');
INSERT INTO games (game_id, date, home_team_id, away_team_id, home_team_score, away_team_score, season) VALUES
  ('0021000001', '2010-11-01', 1610612747, 1610612738, 100, 90, 2010),
  ('0021000002', '2010-11-03', 1610612747, 1610612738, 100, 90, 2010),
  ('0021000003', '2010-11-05', 1610612738, 1610612747, 100, 90, 2010);
INSERT INTO boxscore_players (game_id, player_id, team_id, minutes, points, rebounds, assists, steals, blocks, turnovers) VALUES
  ('0021000001', '200', 1610612747, '30:30', 10, 3, 1, 0, 0, 2),
  ('0021000002', '200', 1610612747, '30:30', 10, 3, 2, 0, 0, 1),
  ('0021000003', '200', 1610612747, '31:00', 11, 3, 2, 1, 0, 1);
INSERT INTO player_season_stats (season, player_id, team_id, games_played, games_started, minutes_pg, points_pg, rebounds_pg, assists_pg, steals_pg, blocks_pg, season_type) VALUES
  ('2010-11', '200', 1610612747, 3, 3, 30.7, 10.3, 3.0, 1.7, 0.3, 0.0, 'Regular Season'),
  ('2010-11', '201', 1610612738, 3, 3, 30.0, 10.0, 3.0, 1.0, 0.0, 0.0, 'Regular Season');
-- The league credits 200 with one more rebound than the box scores add up to.
UPDATE player_season_stats SET player_age = 27, minutes = 92, points = 31, rebounds = 10,
  assists = 5, steals = 1, blocks = 0 WHERE player_id = '200';
INSERT INTO player_season_stats (season, player_id, games_played, minutes_pg, points_pg, rebounds_pg, assists_pg, player_age, minutes, points, rebounds, assists, season_type) VALUES
  ('1961-62', '202', 80, 48.5, 50.4, 25.7, 2.4, 25, 3882, 4029, 2052, 192, 'Regular Season');
INSERT INTO player_season_stats (season, player_id, games_played, points_pg, assists_pg, points, assists, season_type) VALUES
  ('1946-47', '203', 60, 23.2, 0.4, 1389, 25, 'Regular Season');
