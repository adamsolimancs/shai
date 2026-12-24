-- Tell playoff, play-in and Cup games apart. NBA game ids start with their type.
ALTER TABLE public.games ADD COLUMN IF NOT EXISTS season_type text;
UPDATE public.games
SET season_type = CASE left(game_id, 3)
  WHEN '002' THEN 'Regular Season'
  WHEN '004' THEN 'Playoffs'
  WHEN '005' THEN 'Play-In'
  WHEN '006' THEN 'NBA Cup'
END
WHERE season_type IS NULL AND left(game_id, 3) IN ('002', '004', '005', '006');

-- Season totals. Per-game averages alone cannot be added up into career numbers.
ALTER TABLE public.player_season_stats
  ADD COLUMN IF NOT EXISTS player_age smallint,
  ADD COLUMN IF NOT EXISTS minutes smallint,
  ADD COLUMN IF NOT EXISTS points smallint,
  ADD COLUMN IF NOT EXISTS offensive_rebounds smallint,
  ADD COLUMN IF NOT EXISTS defensive_rebounds smallint,
  ADD COLUMN IF NOT EXISTS rebounds smallint,
  ADD COLUMN IF NOT EXISTS assists smallint,
  ADD COLUMN IF NOT EXISTS steals smallint,
  ADD COLUMN IF NOT EXISTS blocks smallint,
  ADD COLUMN IF NOT EXISTS turnovers smallint,
  ADD COLUMN IF NOT EXISTS fouls smallint,
  ADD COLUMN IF NOT EXISTS field_goals_made smallint,
  ADD COLUMN IF NOT EXISTS field_goals_attempted smallint,
  ADD COLUMN IF NOT EXISTS three_point_made smallint,
  ADD COLUMN IF NOT EXISTS three_point_attempted smallint,
  ADD COLUMN IF NOT EXISTS free_throws_made smallint,
  ADD COLUMN IF NOT EXISTS free_throws_attempted smallint;

-- Lookups by season, day and player.
CREATE INDEX IF NOT EXISTS games_season_date_idx ON public.games (season, date);
CREATE INDEX IF NOT EXISTS games_date_idx ON public.games (date);
CREATE INDEX IF NOT EXISTS boxscore_players_player_id_idx ON public.boxscore_players (player_id);
CREATE INDEX IF NOT EXISTS player_season_stats_player_id_idx ON public.player_season_stats (player_id);

-- Name search ignores accents. The expression must stay identical to FOLDED_NAME in
-- backend/app/services/store.py, or searches stop using this index.
CREATE INDEX IF NOT EXISTS players_folded_name_trgm_idx ON public.players USING gin (
  (translate(lower(regexp_replace(normalize(full_name, NFD), '[\u0300-\u036f]', '', 'g')), 'đøłı', 'doli'))
  extensions.gin_trgm_ops);

-- nba_api's bundled team list gives the arena's city. The team is called Golden State.
UPDATE public.teams SET city = 'Golden State' WHERE team_id = 1610612744 AND city = 'San Francisco';
