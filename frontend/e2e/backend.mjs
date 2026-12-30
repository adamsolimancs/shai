import { createServer } from 'node:http';
import * as league from './fixtures.mjs';

// Stands in for the real backend. A scenario sets how each part of it behaves:
//   { games: 'empty' | 'failed' | 'limited' | 'stalled' | 'held', ... } or { all: 'failed' }
// "failed" is what the real one sends while its database is unavailable. A "held" answer
// waits for the next scenario, which makes "still loading" last exactly as long as a test needs.
const PORT = Number(process.env.FIXTURE_PORT ?? 18080);
let state = {};
let unknown = [];
let requests = [];
let held = [];

const send = (res, status, value, headers = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(value));
};
const release = () => new Promise(resolve => held.push(resolve));
const failure = (code, message) => ({ ok: false, error: { code, message } });
async function readJson(req) {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body ? JSON.parse(body) : {};
}

function games(params) {
  if (/-06-01$/.test(params.get('date_from')) && /-06-30$/.test(params.get('date_to'))) return league.finals().slice(0, state.games === 'finals tied' ? 2 : 5);
  const from = params.get('date_from') ?? '0000', to = params.get('date_to') ?? league.today(), team = params.get('team_id');
  return league.schedule()
    .filter(game => game.date >= from && game.date <= to && (!team || [game.home_team_id, game.away_team_id].includes(Number(team))))
    .filter(game => !params.get('season') || game.season === params.get('season'))
    .filter(game => !(state.games === 'none today' && game.date === league.today()) && !(state.games === 'no schedule' && game.status === 'Scheduled'))
    // One of last night's results is still missing, or today's game is on at one in the afternoon.
    .map(game => (state.games === 'half in' && game.home_team_score === 110 ? { ...game, status: 'Scheduled', home_team_score: null, away_team_score: null } : game))
    // Nothing has come in since the night before last.
    .map(game => (state.scores === 'late' && game.date === league.addDays(league.today(), -1) ? { ...game, status: 'Scheduled', home_team_score: null, away_team_score: null } : game))
    .map(game => (state.games === 'early game' && game.date === league.today() ? { ...game, start_time: `${game.date}T18:00:00Z` } : game))
    .map(game => (state.homeScore && game.home_team_score === 110 ? { ...game, home_team_score: state.homeScore } : game))
    .reverse();
}

const career = params => (params.get('season_type') === 'Playoffs' ? 'playoffs' : 'career');
// [pattern, scenario key, (match, params) => data, value when "empty"]. `undefined` is a 404.
// A key like "team.roster" follows "team" unless a scenario names "roster" itself.
const ROUTES = [
  [/^\/v1\/games$/, 'games', (_, params) => games(params), []],
  [/^\/v1\/boxscores\/(\d{10})$/, 'boxscore', ([, id]) => league.boxscore(id, state.boxscore === 'before the game') ?? undefined, undefined],
  [/^\/v1\/slates\/recent$/, 'slates', () => league.recentSlates(state.slates === 'one missing'), { slates: [] }],
  [/^\/v1\/league_standings$/, 'standings', (_, params) => league.standings(params.get('season')), []],
  [/^\/v1\/teams\/stats$/, 'teamStats', (_, params) => league.teamStats(params.get('season')), []],
  [/^\/v1\/league\/leaders$/, 'leaders', (_, params) => league.leaders(params.get('stat_category'), params.get('season'), params.get('season_type'), state.leaders === 'playoffs over'), []],
  [/^\/v1\/news$/, 'news', () => league.news(), []],
  [/^\/v1\/videos$/, 'videos', () => league.videos(), []],
  [/^\/v1\/search\/suggestions$/, 'search', (_, params) => league.search(params.get('q')), []],
  [/^\/v1\/players\/stats$/, 'team.roster', (_, params) => league.roster(Number(params.get('team_id'))), []],
  [/^\/v1\/teams\/(\d+)\/history$/, 'team.history', ([, id]) => league.history(Number(id)), []],
  [/^\/v1\/teams\/(\d+)\/details$/, 'team.details', ([, id]) => ({ team_id: Number(id), ...league.details }), null],
  [/^\/v1\/players\/(\d+)\/(info|bio)$/, 'player', ([, id, part]) => league.player(Number(id))?.[part] ?? null, null],
  [/^\/v1\/players\/(\d+)\/awards$/, 'awards', ([, id]) => league.player(Number(id))?.awards ?? [], []],
  [/^\/v1\/players\/(\d+)\/career$/, params => `player.${career(params)}`, ([, id], params) => league.player(Number(id))?.[career(params)] ?? [], []],
  [/^\/v1\/players\/(\d+)\/gamelog$/, 'player.gamelog', (_, params) => league.gameLog(params.get('season'), params.get('season_type')), []],
  [/^\/v1\/resolve$/, 'player', (_, params) => ({ player: league.findPlayer(params.get('player')), team: null }), { player: null, team: null }],
];
// Why a question was turned away, by the value of the "assistant" scenario.
const LIMITS = {
  'too fast': ['ASSISTANT_VISITOR_LIMIT', 'You are asking questions quickly. Wait a moment and try again.', '3'],
  'no more today': ['ASSISTANT_VISITOR_LIMIT', 'You have asked all your questions for today.', '43200'],
  'site used up': ['ASSISTANT_DAILY_LIMIT', 'The assistant has answered all it can today.', '43200'],
};
const modeOf = key => {
  const [group, part] = key.split('.');
  return state.all ?? state[part] ?? state[group];
};

async function changeAccount(req, res, path, update) {
  if (state.account === 'held') await release();
  if (state.account === 'dropped') return res.destroy();
  if (state.account === 'failed') return send(res, 503, failure('DB_UNAVAILABLE', 'The database is not available.'));
  if (state.account === 'missing') return send(res, 404, failure('NOT_FOUND', 'Account not found.'));
  if (update.username === 'taken') return send(res, 409, failure('CONFLICT', 'That username is already in use.'));
  return send(res, 200, { ok: true, data: { auth_user_id: decodeURIComponent(path.split('/').at(-1)), email: 'fixture@example.com', ...update } });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const path = url.pathname;
  if (path === '/health') return send(res, 200, { ok: true });
  if (path === '/__scenario') {
    state = await readJson(req);
    unknown = []; requests = [];
    const waiting = held;
    held = [];
    send(res, 200, state);
    return waiting.forEach(answer => answer());
  }
  if (path === '/__unknown') return send(res, 200, unknown);
  if (path === '/__requests') return send(res, 200, requests);

  const body = req.method === 'GET' ? null : await readJson(req);
  requests.push({ method: req.method, path, query: url.search, body, visitor: req.headers['x-shai-visitor-id'] ?? null, shared: req.headers['x-shai-shared-read'] ?? null });
  if (req.headers['x-api-key'] !== 'fixture-key') {
    unknown.push(`no service key: ${req.url}`);
    return send(res, 401, failure('UNAUTHORIZED', 'Invalid or missing API key.'));
  }
  if (path.startsWith('/v1/user-accounts/by-auth-user/') && req.method === 'PATCH') return changeAccount(req, res, path, body);

  if (path === '/v1/assistant/turns' && req.method === 'POST') {
    const [code, message, wait] = LIMITS[state.assistant] ?? [];
    return code ? send(res, 429, failure(code, message), { 'Retry-After': wait }) : send(res, 200, { ok: true, data: { remaining_today: 9 } });
  }

  for (const [pattern, key, answer, empty] of ROUTES) {
    const match = path.match(pattern);
    if (!match) continue;
    const name = typeof key === 'function' ? key(url.searchParams) : key;
    if (modeOf(name) === 'held') await release();
    const mode = modeOf(name);
    if (mode === 'failed') return send(res, 503, failure('DB_UNAVAILABLE', 'The database is not available.'));
    if (mode === 'limited') return send(res, 429, failure('RATE_LIMIT_EXCEEDED', 'Too many requests.'), { 'Retry-After': '30' });
    if (mode === 'stalled') {
      const timer = setTimeout(() => res.destroy(), 30_000);
      return res.on('close', () => clearTimeout(timer));
    }
    const data = mode === 'empty' ? empty : answer(match, url.searchParams);
    if (data === undefined) return send(res, 404, failure('NOT_FOUND', 'Not found.'));
    return send(res, 200, { ok: true, data, meta: { source: 'db', as_of: null, stale: false, note: null } });
  }
  unknown.push(req.url);
  return send(res, 500, failure('UNKNOWN_FIXTURE', `Unconfigured fixture: ${req.url}`));
});
server.listen(PORT, '127.0.0.1');
