import { renameSync, writeFileSync } from 'node:fs';

// A very small league, dated around today so the pages behave as they do in season.
const eastern = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
// A run keeps the day it began on, or everything would move on when it goes past midnight.
export const today = () => process.env.FIXTURE_DATE ?? eastern.format(new Date());
// The moment it is "19:30" in New York on a date, in winter or in summer.
export const easternTime = (date, time) => {
  const written = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', dateStyle: 'short', timeStyle: 'short' });
  const utc = Date.parse(`${date}T${time}:00Z`);
  const wanted = `${date.split('-').reverse().join('/')}, ${time}`;
  return new Date([4, 5].map(hours => utc + hours * 3_600_000).find(moment => written.format(moment) === wanted));
};
export const setClock = moment => {
  const file = process.env.FIXTURE_CLOCK;
  writeFileSync(`${file}.new`, String(moment.getTime() - Date.now()));
  // In one step, since the website may be reading it.
  renameSync(`${file}.new`, file);
};
// Last night's games are over, and tonight's are far off.
export const morning = () => easternTime(today(), '09:00');
export const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const label = start => `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
const startYear = date => Number(date.slice(0, 4)) - (date.slice(5, 7) < '10' ? 1 : 0);
export const seasonOf = date => label(startYear(date));

const T = {
  GSW: [1610612744, 'Golden State', 'Warriors', 'West'],
  LAL: [1610612747, 'Los Angeles', 'Lakers', 'West'], BOS: [1610612738, 'Boston', 'Celtics', 'East'],
  NYK: [1610612752, 'New York', 'Knicks', 'East'], MIA: [1610612748, 'Miami', 'Heat', 'East'],
  OKC: [1610612760, 'Oklahoma City', 'Thunder', 'West'], DEN: [1610612743, 'Denver', 'Nuggets', 'West'],
  CHI: [1610612741, 'Chicago', 'Bulls', 'East'], UTA: [1610612762, 'Utah', 'Jazz', 'West'],
  SEA: [1610612760, 'Seattle', 'SuperSonics', 'West'], NJN: [1610612751, 'New Jersey', 'Nets', 'East'],
  VAN: [1610612763, 'Vancouver', 'Grizzlies', 'West'], MIL: [1610612749, 'Milwaukee', 'Bucks', 'East'],
};
const side = (key, code, score) => {
  const [id, , name] = T[code];
  return { [`${key}_team_id`]: id, [`${key}_team_name`]: name, [`${key}_team_abbreviation`]: code, [`${key}_team_score`]: score };
};
const game = (id, date, away, home, extra = {}) => ({
  game_id: id, date, season: seasonOf(date), season_type: 'Regular Season', status: 'Final', location: null,
  start_time: `${addDays(date, 1)}T00:30:00Z`, ...side('away', ...away), ...side('home', ...home), ...extra,
});

export function schedule() {
  const day = today();
  const id = number => `002${String(startYear(day)).slice(2)}${String(number).padStart(5, '0')}`;
  const soon = { status: 'Scheduled' };
  return [
    game('0049600087', '1997-06-11', ['CHI', 90], ['UTA', 88], { season_type: 'Playoffs' }),
    game('0049600088', '1997-06-13', ['UTA', 86], ['CHI', 90], { season_type: 'Playoffs' }),
    game('0020500100', '2005-11-15', ['NJN', 99], ['SEA', 104]),
    // On file as a result only, without its players.
    game('0020500101', '2005-11-15', ['MIA', 95], ['CHI', 101]),
    game('0020500102', '2005-11-15', ['BOS', null], ['UTA', null], { status: 'Postponed' }),
    ...Array.from({ length: 11 }, (_, index) => game(`00205002${10 + index}`, `2005-12-${10 + index}`, ['DEN', 90], ['SEA', 85 + index], index ? {} : { status: 'Final/OT' })),
    game(id(1), addDays(day, -2), ['DEN', 101], ['OKC', 120]),
    game(id(2), addDays(day, -1), ['BOS', 102], ['LAL', 110]),
    game(id(3), addDays(day, -1), ['NYK', 121], ['MIA', 118], { status: 'Final/OT' }),
    game(id(4), day, ['LAL', null], ['DEN', null], soon),
    game(id(5), addDays(day, 1), ['OKC', null], ['BOS', null], soon),
  ];
}
// Only the summer page asks for these: the Knicks win in five.
export function finals() {
  const year = startYear(today()) + 1;
  return [[1, 'NYK', 105, 99], [2, 'NYK', 98, 101], [3, 'DEN', 95, 104], [4, 'DEN', 110, 112], [5, 'NYK', 120, 111]].map(([number, host, home, away]) =>
    game(`004${String(year - 1).slice(2)}0040${number}`, `${year}-06-0${number}`, [host === 'NYK' ? 'DEN' : 'NYK', away], [host, home], { season_type: 'Playoffs' }));
}
export const lastNightsGame = () => schedule().find(entry => entry.home_team_score === 110);

const line = (points, rebounds, assists, minutes, extra = {}) => ({
  minutes, points, rebounds, assists, steals: 1, blocks: 0, turnovers: 2, fouls: 3, plus_minus: 8,
  field_goals_made: 8, field_goals_attempted: 17, three_point_made: 2, three_point_attempted: 5,
  free_throws_made: 4, free_throws_attempted: 4, offensive_rebounds: 1, defensive_rebounds: rebounds - 1, ...extra,
});
export function boxscore(id, isEarly = false) {
  const entry = schedule().find(candidate => candidate.game_id === id && (isEarly || candidate.status !== 'Scheduled'));
  if (!entry) return null;
  // Games this old carry no starters, periods or advanced numbers.
  const old = id.startsWith('00205') || id.startsWith('00496');
  const team = key => ({
    team_id: entry[`${key}_team_id`], team_name: entry[`${key}_team_name`], team_abbreviation: entry[`${key}_team_abbreviation`],
    team_city: null, score: entry[`${key}_team_score`], record: null, is_home: key === 'home', leaders: [],
  });
  const teams = [team('away'), team('home')];
  if (isEarly || id === '0020500101') {
    return {
      game_id: id, status: entry.status, game_date: `${entry.date}T00:00:00`, start_time: entry.start_time, arena: null, attendance: null, officials: isEarly ? [] : ['Fixture Official', 'Second Official'],
      home_team: teams[1], away_team: teams[0], line_score: [], team_totals: [], starter_bench: [], traditional_players: [], advanced_players: [],
    };
  }
  const roster = teams.flatMap((own, index) => [0, 1, 2].map(spot => ({
    player_id: own.is_home && spot === 0 ? 2544 : 1000 + index * 10 + spot,
    player_name: own.is_home && spot === 0 ? 'LeBron James' : `${own.team_name} Player${'ABC'[spot]}`,
    team_id: own.team_id, team_abbreviation: own.team_abbreviation, start_position: old || spot === 2 ? null : 'F',
    ...line(25 - spot * 6, 8, 7, `${35 - spot * 8}:00`),
  })));
  return {
    game_id: id, status: entry.status, game_date: `${entry.date}T00:00:00`, start_time: entry.start_time,
    arena: old ? null : 'Fixture Arena', attendance: 18997, officials: [], home_team: teams[1], away_team: teams[0],
    line_score: old ? [] : [['Q1', 30, 25], ['Q2', 25, 27], ['Q3', 28, 24], ['Q4', 27, 26]].map(([name, home, away]) => ({ label: name, home, away })),
    // A team has no plus-minus of its own.
    team_totals: teams.map(own => ({ team_id: own.team_id, team_name: own.team_name, ...line(own.score, 44, 25, '240:00', { plus_minus: null }) })),
    starter_bench: old ? [] : teams.flatMap(own => [{ team_id: own.team_id, label: 'Starters', points: own.score - 30 }, { team_id: own.team_id, label: 'Bench', points: 30 }]),
    traditional_players: roster,
    advanced_players: old ? [] : roster.map(({ player_id, player_name, team_id, minutes }) => ({ player_id, player_name, team_id, minutes, offensive_rating: 118.4, defensive_rating: 104.2, net_rating: 14.2, true_shooting_pct: 0.612, usage_pct: 0.31 })),
  };
}

const RECORDS = [['OKC', 24, 6], ['DEN', 20, 10], ['LAL', 18, 12], ['UTA', 8, 22], ['BOS', 23, 7], ['NYK', 21, 9], ['MIA', 14, 16], ['CHI', 11, 19]];
export function standings(season) {
  const past = season !== seasonOf(today());
  const rows = past && season <= '2007-08' ? [['SEA', 35, 47], ['DEN', 44, 38], ['VAN', 14, 68], ['NJN', 49, 33], ['MIA', 52, 30]] : RECORDS;
  const place = { East: 0, West: 0 };
  return rows.map(([code, wins, losses]) => {
    const [team_id, team_city, team_name, conference] = T[code];
    place[conference] += 1;
    return {
      team_id, team_city, team_name, team_abbreviation: code, conference, conference_rank: place[conference], division: null, division_rank: null,
      wins, losses, win_pct: wins / (wins + losses), games_back: place[conference] - 1, home_record: '10-5', road_record: '9-6',
      last_ten: past ? null : '6-4', streak: past ? null : 'W2',
    };
  });
}
export const teamStats = season => standings(season).map((row, index) => ({
  team_id: row.team_id, team_name: `${row.team_city} ${row.team_name}`, team_abbreviation: row.team_abbreviation, games_played: 30, points: 118.2 - index, points_allowed: 109.5 + index,
  rebounds: 44.1, assists: 26.3, steals: 8, blocks: 5, turnovers: 13.4, field_goal_pct: 0.478, three_point_pct: 0.366, free_throw_pct: 0.79,
  offensive_rating: 117.1, defensive_rating: 109.8, net_rating: 7.3, plus_minus: 8.7 - index,
}));

const NAMES = ['LeBron James', 'Luka Dončić', 'Shai Gilgeous-Alexander', 'Nikola Jokić', 'Jayson Tatum'];
const IDS = [2544, 1629029, 1628983, 203999, 1628369];
const leaderRow = (stat, index, id, name, team, value, line) => ({
  player_id: id, player_name: name, rank: index + 1, team_id: T[team]?.[0] ?? null, team_abbreviation: team, games_played: 28, minutes: 35.2, turnovers: 3, ...line, stat_value: value, stat_category: stat,
});
export function leaders(stat, season, type, playoffsOver) {
  const [now, past] = [seasonOf(today()), type === 'Playoffs' ? 40.5 : 31.1];
  // The playoffs of a season in progress have not happened. An old season knows less about its players.
  if (season === now && type === 'Playoffs' && !playoffsOver) return [];
  if (season !== now) {
    return [
      leaderRow(stat, 0, 947, 'Allen Iverson', 'PHI', past, { points: past, rebounds: 3.8, assists: 4.6, steals: 2.5, blocks: null }),
      leaderRow(stat, 1, 1713, 'Vince Carter', 'TOR', past - 1, { points: past - 1, rebounds: null, assists: 3.9, steals: 1.5, blocks: null }),
    ];
  }
  // Binary fractions hold 28.15 a little too low, so careless rounding shows 28.1.
  if (type === 'Playoffs') return NAMES.map((name, index) => leaderRow(stat, index, IDS[index], name, 'LAL', 30.15 - index));
  return NAMES.map((name, index) => leaderRow(stat, index, IDS[index], name, 'LAL', { PTS: 30.4, REB: 13.1, AST: 10.2, STL: 2.4, BLK: 3.3 }[stat] - index / 10, {
    points: 30.4 - index, rebounds: 8, assists: 7, steals: 1.2, blocks: 0.6,
  }));
}

const careerRow = (season, team, games, per) => ({
  season_id: season, team_id: T[team][0], team_abbreviation: team, player_age: 30, games_played: games, games_started: games, minutes: games * 35,
  points: games * per, rebounds: games * 8, assists: games * 7, steals: games, blocks: games, field_goal_pct: 0.5, three_point_pct: 0.35, free_throw_pct: 0.75,
  minutes_per_game: 35, points_per_game: per, rebounds_per_game: 8, assists_per_game: 7, steals_per_game: 1, blocks_per_game: 1,
});
const unrecorded = { games_started: null, steals: null, blocks: null, steals_per_game: null, blocks_per_game: null, three_point_pct: null };
// A season given as totals, with the averages the backend works out from them.
const totalsRow = (season, team, games, totals) => ({
  ...careerRow(season, team, games, 0), ...unrecorded, ...totals,
  ...Object.fromEntries(Object.entries(totals).map(([stat, value]) => [`${stat}_per_game`, value === null ? null : value / games])),
});
export function player(id) {
  const now = seasonOf(today()), last = label(startYear(today()) - 1);
  if (id === 2544) {
    return {
      info: { player_id: id, display_name: 'LeBron James', position: 'Forward', jersey: '23', age: 41, birthdate: '1984-12-30', school: 'St. Vincent-St. Mary', country: 'USA', from_year: startYear(today()) - 1, team_id: T.LAL[0], team_name: 'Lakers', team_abbreviation: 'LAL' },
      bio: { height: '6-9', weight: 250, draft_year: 2003, draft_pick: 'Round 1, Pick 1', country: 'USA' },
      career: [careerRow(now, 'LAL', 10, 30), careerRow(last, 'LAL', 30, 20)], playoffs: [careerRow(last, 'LAL', 5, 28)],
      awards: [{ season: last, description: 'NBA All-Star' }, { season: last, description: 'NBA Most Valuable Player' }],
    };
  }
  // The first stored season is 1996-97, so this career is missing its beginning.
  if (id === 893) {
    return {
      info: { player_id: id, display_name: 'Michael Jordan', position: 'Guard', jersey: '23', birthdate: '1963-02-17', from_year: 1984, to_year: 2002, roster_status: 'Inactive' },
      bio: null, career: [careerRow('1997-98', 'CHI', 82, 28), careerRow('1996-97', 'CHI', 82, 29)], playoffs: [], awards: [],
    };
  }
  // Before 1973-74 nobody counted steals or blocks, and there are no box scores to log.
  if (id === 76375) {
    const season = (year, games, minutes, points, rebounds, assists) => ({ ...totalsRow(year, 'GSW', games, { minutes, points, rebounds, assists }), team_abbreviation: 'PHW' });
    return {
      info: { player_id: id, display_name: 'Wilt Chamberlain', position: 'Center', jersey: '13', birthdate: '1936-08-21', from_year: 1960, to_year: 1961, roster_status: 'Inactive' },
      bio: null, career: [season('1961-62', 80, 3882, 4029, 2052, 192), season('1960-61', 79, 3773, 3033, 2149, 148)], playoffs: [],
      awards: [{ season: '1961-62', description: 'NBA All-Star' }],
    };
  }
  // Steals and blocks begin halfway through this career, and it has the awards for a rating.
  if (id === 76003) {
    return {
      info: { player_id: id, display_name: 'Kareem Abdul-Jabbar', position: 'Center', jersey: '33', birthdate: '1947-04-16', from_year: 1972, to_year: 1973, roster_status: 'Inactive' },
      bio: null, playoffs: [],
      career: [
        totalsRow('1973-74', 'MIL', 81, { minutes: 3548, points: 2191, rebounds: 1178, assists: 386, steals: 112, blocks: 283 }),
        totalsRow('1972-73', 'MIL', 76, { minutes: 3254, points: 2292, rebounds: 1224, assists: 379 }),
      ],
      awards: [{ season: '1973-74', description: 'NBA All-Star' }, { season: '1973-74', description: 'NBA Champion' }],
    };
  }
  // The first season of all kept neither minutes nor rebounds.
  if (id === 76764) {
    return {
      info: { player_id: id, display_name: 'Joe Fulks', position: 'Forward', from_year: 1946, to_year: 1946, roster_status: 'Inactive' }, bio: null, playoffs: [], awards: [],
      career: [{ ...careerRow('1946-47', 'GSW', 60, 23.15), ...unrecorded, team_abbreviation: 'PHW', points: 1389, assists: 25, assists_per_game: 0.4, minutes: null, rebounds: null, minutes_per_game: null, rebounds_per_game: null, field_goal_pct: 0.305, free_throw_pct: 0.73 }],
    };
  }
  // His club folded in 1953, so there is no team page, logo or color for it.
  if (id === 76876) {
    return {
      info: { player_id: id, display_name: 'Fixture Olympian', position: 'Center', from_year: 1949, to_year: 1949, roster_status: 'Inactive', team_id: null }, bio: null, playoffs: [], awards: [],
      career: [{ ...totalsRow('1949-50', 'MIL', 64, { points: 1496, assists: 162, minutes: null, rebounds: null }), team_id: 1610610030, team_abbreviation: 'INO' }],
    };
  }
  // Released during this season: he has a last club but no club.
  if (id === 1700001) {
    return {
      info: { player_id: id, display_name: 'Fixture Freeagent', position: 'Guard', jersey: '7', from_year: startYear(today()), roster_status: 'Active', team_id: null, team_name: null, team_abbreviation: null },
      bio: null, career: [careerRow(now, 'LAL', 10, 6)], playoffs: [], awards: [],
    };
  }
  // On a roster, and has not played yet.
  if (id === 1700002) {
    return {
      info: { player_id: id, display_name: 'Fixture Rookie', position: 'Forward', jersey: '0', from_year: startYear(today()), roster_status: 'Active', season_experience: 0, team_id: T.DEN[0], team_name: 'Nuggets', team_abbreviation: 'DEN' },
      bio: null, career: [], playoffs: [], awards: [],
    };
  }
  return null;
}
// The real lookup ignores accents and the letters that are not accents.
const fold = name => name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/đ/g, 'd');
const LOOKUP = [...NAMES.map((name, index) => ({ id: IDS[index], name })), { id: 1642365, name: 'Nikola Đurišić' }];
export const findPlayer = asked => LOOKUP.find(({ id, name }) => String(id) === asked || fold(name) === asked?.toLowerCase()) ?? null;

// One playoff series and a longer regular season on file for last season, nothing yet from this spring.
const gameCount = (season, type) => (type === 'Playoffs' ? (season === seasonOf(today()) ? 0 : 5) : season === seasonOf(today()) ? 2 : 14);
export const gameLog = (season, type) => Array.from({ length: gameCount(season, type) }, (_, index) => index + 1).map(number => ({
  game_id: `002${season.slice(2, 4)}0010${number}`, game_date: addDays(`${Number(season.slice(0, 4)) + 1}-02-10`, -number), matchup: 'LAL vs. BOS', team_abbreviation: 'LAL', opponent_abbreviation: 'BOS',
  is_home: true, result: 'W', team_score: 110, opponent_score: 102, ...line(25 + number, 8, 7, 35),
}));

export const roster = teamId => [{ player_id: 2544, player_name: 'LeBron James', team_id: teamId, points: 25, rebounds: 8, assists: 7, minutes: 35, games_played: 28, steals: 1.1, blocks: 0.6, field_goal_pct: 0.51, three_point_pct: 0.38, free_throw_pct: 0.75 }];
// The Thunder played in Seattle until 2008.
const identity = (teamId, year) => {
  const [, team_city, team_name] = teamId !== T.OKC[0] ? T.LAL : year >= 2008 ? T.OKC : T.SEA;
  return { team_city, team_name };
};
const seasonsOnFile = teamId => (teamId === T.OKC[0] ? startYear(today()) - 2002 : 3);
export const history = teamId => Array.from({ length: seasonsOnFile(teamId) }, (_, back) => ({
  team_id: teamId, ...identity(teamId, startYear(today()) - back), season: label(startYear(today()) - back), games_played: 82, wins: 50 - back, losses: 32 + back, win_pct: 0.6,
  conference_rank: 2 + back, playoff_wins: back ? 16 : 0, playoff_losses: back ? 5 : 0, finals_result: back === 1 ? 'LEAGUE CHAMPION' : null,
}));
export const details = { arena: 'Fixture Arena', head_coach: 'Fixture Coach', year_founded: 1947, championships: ['1980 vs Philadelphia 76ers'], retired_numbers: ['Magic Johnson #32', 'Fixture Announcer #'] };
export const news = () => [
  { id: 'nba', title: 'Fixture story about the Lakers', url: 'https://www.espn.com/nba/story/_/id/1/fixture', source: 'ESPN', published_at: `${today()}T12:00:00Z` },
  { id: 'nhl', title: 'Hockey story', url: 'https://www.espn.com/nhl/story/_/id/2/fixture', source: 'ESPN', published_at: `${today()}T13:00:00Z` },
  // A name that is also a word, a picture, and a player with an accent.
  { id: 'heat', title: 'Turning Up the Heat: Fixture Kitchens of the League', url: 'https://www.espn.com/nba/story/_/id/3/fixture', source: 'ESPN', published_at: `${addDays(today(), -1)}T12:00:00Z` },
  { id: 'miami', title: 'Heat guard returns to practice', summary: 'A fixture summary.', url: 'https://www.cbssports.com/nba/news/fixture', source: 'CBS Sports', published_at: `${addDays(today(), -2)}T12:00:00Z`, image_url: 'https://images.example.com/heat.jpg' },
  { id: 'luka', title: 'What Luka Dončić <b>said</b> about LeBron James', url: 'https://www.espn.com/nba/story/_/id/4/fixture', source: 'ESPN', published_at: `${addDays(today(), -3)}T12:00:00Z` },
  { id: 'older', title: 'An older fixture story', url: 'https://www.espn.com/nba/story/_/id/5/fixture', source: 'ESPN', published_at: `${addDays(today(), -3)}T11:00:00Z` },
];
const video = (id, title, channel, daysAgo) => ({ id, title, channel, url: `https://www.youtube.com/watch?v=${id}`, thumbnail_url: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, published_at: `${addDays(today(), -daysAgo)}T10:00:00Z` });
export const videos = () => [
  video('fixture-v01', '🚨 LeBron James takes over late | NBA on ESPN', 'NBA on ESPN', 1),
  video('fixture-v02', 'CELTICS at LAKERS | FULL GAME HIGHLIGHTS', 'NBA', 2),
  video('fixture-v03', 'Fixture show <i>one</i>', 'NBA TV', 3),
  video('"><script>', 'A video with a broken id', 'NBA', 3),
  video('fixture-v04', 'Fixture show two', 'NBA on NBC', 4),
  video('fixture-v05', 'Fixture show three', 'NBA', 5),
];
// Finds names the way the real search does, and says how each one matched.
export function search(query) {
  const words = value => fold(value).replace(/['’.,?!]/g, '').replace(/[-\s]+/g, ' ').trim();
  const asked = words(query);
  const teams = Object.entries(T).filter(([code]) => !['SEA', 'NJN', 'VAN'].includes(code)).map(([code, [id, city, name]]) => ({
    type: 'team', id, name: `${city} ${name}`, subtitle: code, url: `/teams/${words(`${city} ${name}`).replaceAll(' ', '-')}`, whole: [words(name), code.toLowerCase()],
  }));
  const players = [...LOOKUP, { id: 893, name: 'Michael Jordan' }].map(({ id, name }) => ({ type: 'player', id, name, subtitle: id === 893 ? null : 'LAL', url: `/players/${id}`, whole: [] }));
  const kinds = [
    ['exact', ({ name, whole }) => [words(name), ...whole].includes(asked)],
    ['nickname', ({ id }) => (asked === 'king james' && id === 2544)],
    ['prefix', ({ name }) => words(name).startsWith(asked)],
    ['word', ({ name }) => words(name).includes(` ${asked}`)],
    ['partial', ({ name }) => words(name).includes(asked)],
  ];
  const found = kinds.flatMap(([match, fits]) => [...players, ...teams].filter(fits).map(entry => ({ ...entry, match })));
  // One that shares a word is only a guess, like "lebron jmaes" or "is lebron good".
  if (!found.length) found.push(...[...players, ...teams].filter(({ name }) => words(name).split(' ').some(word => asked.split(' ').includes(word))).map(entry => ({ ...entry, match: 'fuzzy' })));
  return found.filter((entry, index) => found.findIndex(({ url }) => url === entry.url) === index).map(({ type, id, name, subtitle, url, match }) => ({ type, id, name, subtitle, url, match }));
}

const statLine = (id, name, team, minutes, points, previousGames, previousPoints) => ({
  id, name, team, minutes, points, rebounds: 5, assists: 4, steals: 1, blocks: 0, fg: [8, 17], three: [2, 5], ft: [4, 4], previousGames, previousPoints,
});
const gameId = home => schedule().find(({ date, home_team_abbreviation }) => date >= addDays(today(), -2) && home_team_abbreviation === home).game_id;
// 25.65 points a game going in, which rounds to 25.7. A game is only here once its players' lines are.
export const recentSlates = (isOneMissing = false) => ({
  slates: [
    { date: addDays(today(), -1), games: [{ id: gameId('LAL'), away: 'Celtics', awayScore: 102, home: 'Lakers', homeScore: 110, didNotPlay: [{ id: '9', name: 'Fixture Reserve', team: 'LAL' }], players: [
      statLine('2544', 'LeBron James', 'LAL', 35, 25, 20, 513), statLine('1628369', 'Jayson Tatum', 'BOS', 38, 40, 10, 250), statLine('8', 'Fixture Newcomer', 'BOS', 12, 9, 0, null),
    ] }, ...(isOneMissing ? [] : [{ id: gameId('MIA'), away: 'Knicks', awayScore: 121, home: 'Heat', homeScore: 118, didNotPlay: [], players: [statLine('7', 'Fixture Guard', 'NYK', 31, 12, 20, 240)] }])] },
    { date: addDays(today(), -2), games: [{ id: gameId('OKC'), away: 'Nuggets', awayScore: 101, home: 'Thunder', homeScore: 120, players: [statLine('203999', 'Nikola Jokić', 'DEN', 36, 31, 25, 700)], didNotPlay: [] }] },
  ],
});
