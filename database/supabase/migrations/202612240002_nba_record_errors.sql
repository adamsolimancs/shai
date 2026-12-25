-- Two mistakes in the NBA's own records that were stored as they came. The seed files are
-- corrected too, but an import never empties or removes a stored value, so this does.

-- Early box scores list 0 attempts where nobody counted them, mostly in the 1949-50 playoffs.
-- That gave true shooting of up to 398%.
UPDATE public.player_season_stats
SET field_goals_attempted = NULL, field_goal_pct_pg = NULL, true_shooting_pct_pg = NULL
WHERE field_goals_made > field_goals_attempted;
UPDATE public.player_season_stats
SET free_throws_attempted = NULL, free_throw_pct_pg = NULL, true_shooting_pct_pg = NULL
WHERE free_throws_made > free_throws_attempted;

-- Paul Millsap's All-Rookie award is listed twice, once for 2006-07 and once for "2006-06".
DELETE FROM public.player_awards WHERE season = '2006-06';
