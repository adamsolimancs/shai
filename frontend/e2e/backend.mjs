import { createServer } from 'node:http';
import * as league from './fixtures.mjs';

// Stands in for the real backend. A scenario sets how each part of it behaves:
//   { games: 'empty' | 'failed' | 'limited' | 'stalled', ... } or { all: 'failed' }
// "failed" is what the real one sends while its database is unavailable.
const PORT = Number(process.env.FIXTURE_PORT ?? 18080);
let state = {};
let unknown = [];
let requests = [];
let account = null;

const send = (res, status, value, headers = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(value));
};
const failure = (code, message) => ({ ok: false, error: { code, message } });
async function readJson(req) {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body ? JSON.parse(body) : {};
}

function games(params) {
  if (/-06-01$/.test(params.get('date_from')) && /-06-30$/.test(params.get('date_to'))) return league.finals();
  const from = params.get('date_from') ?? '0000', to = params.get('date_to') ?? league.today(), team = params.get('team_id');
  return league.schedule()
    .filter(game => game.date >= from && game.date <= to && (!team || [game.home_team_id, game.away_team_id].includes(Number(team))))
    .filter(game => !params.get('season') || game.season === params.get('season'))
    .map(game => (state.homeScore && game.home_team_score === 110 ? { ...game, home_team_score: state.homeScore } : game))
    .reverse();
}

// [pattern, scenario key, (match, params) => data, value when "empty"]. `undefined` is a 404.
const ROUTES = [
  [/^\/v1\/games$/, 'games', (_, params) => games(params), []],
  [/^\/v1\/boxscores\/(\d{10})$/, 'boxscore', ([, id]) => league.boxscore(id) ?? undefined, undefined],
  [/^\/v1\/league_standings$/, 'standings', (_, params) => league.standings(params.get('season')), []],
  [/^\/v1\/teams\/stats$/, 'teamStats', (_, params) => league.teamStats(params.get('season')), []],
  [/^\/v1\/league\/leaders$/, 'leaders', (_, params) => league.leaders(params.get('stat_category')), []],
  [/^\/v1\/news$/, 'news', () => league.news(), []],
  [/^\/v1\/search\/suggestions$/, 'search', () => league.suggestions, []],
  [/^\/v1\/players\/stats$/, 'team', (_, params) => league.roster(Number(params.get('team_id'))), []],
  [/^\/v1\/teams\/(\d+)\/history$/, 'team', ([, id]) => league.history(Number(id)), []],
  [/^\/v1\/teams\/(\d+)\/details$/, 'team', ([, id]) => ({ team_id: Number(id), ...league.details }), null],
  [/^\/v1\/players\/(\d+)\/(info|bio)$/, 'player', ([, id, part]) => league.player(Number(id))?.[part] ?? null, null],
  [/^\/v1\/players\/(\d+)\/awards$/, 'awards', ([, id]) => league.player(Number(id))?.awards ?? [], []],
  [/^\/v1\/players\/(\d+)\/career$/, 'player', ([, id], params) => league.player(Number(id))?.[params.get('season_type') === 'Playoffs' ? 'playoffs' : 'career'] ?? [], []],
  [/^\/v1\/players\/(\d+)\/gamelog$/, 'player', (_, params) => league.gameLog(params.get('season')), []],
  [/^\/v1\/resolve$/, 'player', (_, params) => {
    const match = league.suggestions.find(entry => entry.type === 'player' && [entry.name.toLowerCase(), String(entry.id)].includes(params.get('player')?.toLowerCase()));
    return { player: match ? { id: match.id, name: match.name } : null, team: null };
  }, { player: null, team: null }],
];

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const path = url.pathname;
  if (path === '/health') return send(res, 200, { ok: true });
  if (path === '/__scenario') {
    state = await readJson(req);
    unknown = []; requests = []; account = null;
    return send(res, 200, state);
  }
  if (path === '/__unknown') return send(res, 200, unknown);
  if (path === '/__requests') return send(res, 200, requests);

  requests.push({ path, query: url.search, visitor: req.headers['x-shai-visitor-id'] ?? null, shared: req.headers['x-shai-shared-read'] ?? null });
  if (path.startsWith('/v1/user-accounts/by-auth-user/') && req.method === 'PATCH') {
    const update = await readJson(req);
    if (update.username === 'taken') return send(res, 409, failure('USERNAME_TAKEN', 'That username is already taken.'));
    account = { auth_user_id: decodeURIComponent(path.split('/').at(-1)), email: 'fixture@example.com', ...update };
    return send(res, 200, { ok: true, data: account });
  }

  for (const [pattern, key, answer, empty] of ROUTES) {
    const match = path.match(pattern);
    if (!match) continue;
    const mode = state.all ?? state[key];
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
