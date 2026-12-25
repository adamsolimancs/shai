// Shapes the backend returns. Fields marked optional may be absent on older rows or
// until the matching backend release, so readers must handle undefined.
export type Game = {
  game_id: string;
  date: string;
  start_time?: string | null;
  season?: string | null;
  season_type?: string | null;
  status?: string | null;
  location?: string | null;
  home_team_id?: number | null;
  home_team_name?: string | null;
  home_team_abbreviation?: string | null;
  home_team_score?: number | null;
  away_team_id?: number | null;
  away_team_name?: string | null;
  away_team_abbreviation?: string | null;
  away_team_score?: number | null;
};

export type Standing = {
  team_id: number;
  team_name: string;
  team_city?: string | null;
  team_abbreviation?: string | null;
  conference?: string | null;
  conference_rank?: number | null;
  division?: string | null;
  division_rank?: number | null;
  wins: number;
  losses: number;
  win_pct?: number | null;
  games_back?: number | null;
  division_games_back?: number | null;
  home_record?: string | null;
  road_record?: string | null;
  last_ten?: string | null;
  streak?: string | null;
};

export type Leader = {
  player_id: number;
  rank: number;
  player_name: string;
  team_id?: number | null;
  team_abbreviation?: string | null;
  games_played?: number | null;
  minutes?: number | null;
  points?: number | null;
  rebounds?: number | null;
  assists?: number | null;
  steals?: number | null;
  blocks?: number | null;
  turnovers?: number | null;
  stat_value: number;
  stat_category: string;
};

export type TeamStats = {
  team_id: number;
  team_abbreviation?: string | null;
  team_name?: string | null;
  games_played: number;
  wins?: number | null;
  losses?: number | null;
  win_pct?: number | null;
  points?: number | null;
  points_allowed?: number | null;
  field_goal_pct?: number | null;
  three_point_pct?: number | null;
  free_throw_pct?: number | null;
  rebounds?: number | null;
  assists?: number | null;
  steals?: number | null;
  blocks?: number | null;
  turnovers?: number | null;
  plus_minus?: number | null;
  offensive_rating?: number | null;
  defensive_rating?: number | null;
  net_rating?: number | null;
};

export type PlayerStats = {
  player_id: number;
  player_name: string;
  team_id?: number | null;
  team_abbreviation?: string | null;
  games_played?: number | null;
  games_started?: number | null;
  minutes?: number | null;
  points: number;
  // Null when the league did not record a statistic that season.
  rebounds?: number | null;
  assists?: number | null;
  steals?: number | null;
  blocks?: number | null;
  field_goal_pct?: number | null;
  three_point_pct?: number | null;
  free_throw_pct?: number | null;
};

export type PlayerInfo = {
  player_id: number;
  display_name: string;
  position?: string | null;
  jersey?: string | null;
  birthdate?: string | null;
  age?: number | null;
  school?: string | null;
  country?: string | null;
  season_experience?: number | null;
  roster_status?: string | null;
  from_year?: number | null;
  to_year?: number | null;
  team_id?: number | null;
  team_name?: string | null;
  team_abbreviation?: string | null;
};

export type PlayerBio = {
  height?: string | null;
  weight?: number | null;
  draft_year?: number | null;
  draft_pick?: string | null;
  college?: string | null;
  country?: string | null;
};

export type CareerRow = {
  season_id: string;
  team_id?: number | null;
  team_abbreviation?: string | null;
  player_age?: number | null;
  games_played: number;
  games_started?: number | null;
  // Null when the league did not record a statistic that season.
  minutes?: number | null;
  points: number;
  rebounds?: number | null;
  assists?: number | null;
  steals?: number | null;
  blocks?: number | null;
  points_per_game?: number | null;
  rebounds_per_game?: number | null;
  assists_per_game?: number | null;
  steals_per_game?: number | null;
  blocks_per_game?: number | null;
  minutes_per_game?: number | null;
  field_goal_pct?: number | null;
  three_point_pct?: number | null;
  free_throw_pct?: number | null;
  true_shooting_pct?: number | null;
};

export type GameLogRow = {
  game_id: string;
  game_date: string;
  matchup?: string | null;
  team_abbreviation?: string | null;
  opponent_abbreviation?: string | null;
  is_home?: boolean | null;
  result?: string | null;
  team_score?: number | null;
  opponent_score?: number | null;
  minutes?: number | null;
  points?: number | null;
  rebounds?: number | null;
  assists?: number | null;
  steals?: number | null;
  blocks?: number | null;
  turnovers?: number | null;
  plus_minus?: number | null;
  field_goals_made?: number | null;
  field_goals_attempted?: number | null;
  three_point_made?: number | null;
  three_point_attempted?: number | null;
  free_throws_made?: number | null;
  free_throws_attempted?: number | null;
};

export type Award = {
  season?: string | null;
  description: string;
  team?: string | null;
  month?: string | null;
  week?: string | null;
  all_nba_team_number?: number | string | null;
};

export type TeamDetail = {
  team_id: number;
  year_founded?: number | null;
  arena?: string | null;
  arena_capacity?: number | null;
  owner?: string | null;
  general_manager?: string | null;
  head_coach?: string | null;
  dleague_affiliation?: string | null;
  championships?: string[] | null;
  conference_titles?: string[] | null;
  division_titles?: string[] | null;
  hall_of_famers?: string[] | null;
  retired_numbers?: string[] | null;
  social_sites?: Record<string, string> | null;
};

export type TeamSeason = {
  team_id: number;
  team_city?: string | null;
  team_name?: string | null;
  season: string;
  games_played: number;
  wins: number;
  losses: number;
  win_pct?: number | null;
  conference_rank?: number | null;
  division_rank?: number | null;
  playoff_wins?: number | null;
  playoff_losses?: number | null;
  finals_result?: string | null;
  points?: number | null;
};

export type BoxTeam = {
  team_id: number;
  team_name?: string | null;
  team_city?: string | null;
  team_abbreviation?: string | null;
  score?: number | null;
  record?: string | null;
  is_home?: boolean;
};

export type BoxLine = {
  team_id: number;
  minutes?: string | null;
  field_goals_made?: number | null;
  field_goals_attempted?: number | null;
  field_goal_pct?: number | null;
  three_point_made?: number | null;
  three_point_attempted?: number | null;
  three_point_pct?: number | null;
  free_throws_made?: number | null;
  free_throws_attempted?: number | null;
  free_throw_pct?: number | null;
  offensive_rebounds?: number | null;
  defensive_rebounds?: number | null;
  rebounds?: number | null;
  assists?: number | null;
  steals?: number | null;
  blocks?: number | null;
  turnovers?: number | null;
  fouls?: number | null;
  points?: number | null;
  plus_minus?: number | null;
};

export type BoxPlayer = BoxLine & {
  player_id: number;
  player_name: string;
  team_abbreviation?: string | null;
  start_position?: string | null;
  comment?: string | null;
};

export type AdvancedPlayer = {
  player_id: number;
  player_name: string;
  team_id: number;
  minutes?: string | null;
  offensive_rating?: number | null;
  defensive_rating?: number | null;
  net_rating?: number | null;
  usage_pct?: number | null;
  true_shooting_pct?: number | null;
  assist_pct?: number | null;
  rebound_pct?: number | null;
  pace?: number | null;
  pie?: number | null;
};

export type BoxScore = {
  game_id: string;
  status?: string | null;
  game_date?: string | null;
  start_time?: string | null;
  arena?: string | null;
  attendance?: number | null;
  officials?: string[] | null;
  home_team: BoxTeam;
  away_team: BoxTeam;
  line_score?: { label: string; home?: number | null; away?: number | null }[] | null;
  team_totals?: BoxLine[] | null;
  starter_bench?: (BoxLine & { label: string })[] | null;
  traditional_players?: BoxPlayer[] | null;
  advanced_players?: AdvancedPlayer[] | null;
};

export type NewsArticle = {
  id: string;
  source: string;
  title: string;
  summary?: string | null;
  url: string;
  published_at?: string | null;
  image_url?: string | null;
};

// How a search result's name matched what was typed, best first.
export type NameMatchKind = "exact" | "prefix" | "word" | "nickname" | "partial" | "fuzzy";

export type NameMatch = {
  type: "player" | "team";
  id: number;
  name: string;
  subtitle?: string | null;
  url: string;
  match?: NameMatchKind;
};

export type Video = {
  id: string; // The YouTube video id.
  title: string;
  channel: string;
  url: string;
  thumbnail_url?: string | null;
  published_at?: string | null;
};

type RankedLine = {
  season: string;
  season_type?: string | null;
  player_id: number;
  player_name: string;
  team_id?: number | null;
  team_abbreviation?: string | null;
  minutes?: number | null;
  points?: number | null;
  rebounds?: number | null;
  assists?: number | null;
  steals?: number | null;
  blocks?: number | null;
  turnovers?: number | null;
};

// One player's season. Per game, with percentages as fractions.
export type PlayerSeasonRow = RankedLine & {
  games_played: number;
  field_goal_pct?: number | null;
  three_point_pct?: number | null;
  free_throw_pct?: number | null;
  true_shooting_pct?: number | null;
};

// One player's game.
export type PlayerGameRow = RankedLine & {
  game_id: string;
  date: string;
  opponent_abbreviation?: string | null;
  field_goals_made?: number | null;
  field_goals_attempted?: number | null;
  three_point_made?: number | null;
  three_point_attempted?: number | null;
  free_throws_made?: number | null;
  free_throws_attempted?: number | null;
};

export type LeagueAward = {
  season: string;
  award: string;
  player_id?: number | null;
  player_name?: string | null;
  detail?: string | null;
};
