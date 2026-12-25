# NBA Data API

FastAPI service that normalizes NBA data and serves it to the frontend with caching, rate limiting, and optional persistence.

## Stack
- Python 3.11, FastAPI, Pydantic Settings
- httpx/beautifulsoup4 for news feeds; nba_api, imported only when live access is on
- Upstash Redis REST cache (optional) and Neon PostgreSQL persistence
- Tooling: ruff, black, mypy, pytest

## Architecture (read path)
Client -> API -> Redis (hot) -> DB (warm fallback) -> NBA API (opt-in, off by default)

Every read route answers from the database alone. When the database cannot answer, the
route returns a retryable 503 (`DB_UNAVAILABLE`), never an empty result that looks like
"no data". Set `ALLOW_NBA_API_IN_DEVELOPMENT=true` to let a local server fill gaps from
NBA Stats; it is off by default so that development shows the same gaps as production.
`ALLOW_NBA_API_IN_PRODUCTION` is the same switch for production.

How derived data is computed:

- **Game types** come from the third digit of the NBA game ID, so no query depends on
  `games.season_type`. The NBA Cup final does not count toward regular-season stats.
- **`/v1/games`** ends today unless dates or `status` are given, so a published schedule
  does not bury the latest results. `status=upcoming` lists the soonest game first and
  `status=final` the latest; `order=asc|desc` overrides either.
- **Season totals** are summed from box scores. If a player is missing a box score, the
  stored one-decimal average times games played is used instead.
- **League leaders** use `league_leader_rows` when they exist. Otherwise they are derived
  with the current NBA minimums: 70% of the team's games, or a total over 82 games (1,400
  points, 800 rebounds, 400 assists, 125 steals, 100 blocks, 2,000 minutes); percentages
  need 300 field goals, 82 threes, or 125 free throws made. Season-long minimums are
  prorated to games played, and `meta.note` states the one applied. Totals have no minimum.
- **Team stats** are averaged from regular-season games and box scores. Ratings come from
  `team_advanced_stats`, or are estimated from possessions when a season has none.
  Turnovers use the ingested `team_stats:*` snapshot when it covers the same games,
  because player lines omit turnovers charged to the team.
- **Names** match without accents, case, or punctuation in `/v1/search/suggestions` and
  `/v1/resolve`, each with one query. A whole name, abbreviation, or nickname comes first,
  then names with a word that starts with the query, then names that contain it. A spelling
  check runs only when no word starts with the query. Within a group the better known player
  comes first: career points, All-Star games, MVP awards, and current scoring
  (`PROMINENCE` in `services/store.py`). `match` says which kind of match it was. Nicknames
  live in `app/nicknames.py`. The list loaded in the background at startup ranks the same way
  and is only used when the database is down; if it is not loaded either, the answer is 503.
  `/v1/players?search=` stays a plain filter in alphabetical order.
- **Former franchises** keep the identity of the season shown (Seattle in 2003-04).

### Questions about stats and awards

`/v1/stats/player-seasons`, `/v1/stats/player-games` and `/v1/awards` answer questions such as
"who averaged 25 and 10" with one bounded query. `stat` and the columns in
`where=points>=25,rebounds>=10` come from fixed lists, and a 422 names what is allowed, so that
a language model can correct itself. Percentages are fractions.

- `meta.note` states the minimum applied, how many rows match a `where`, and where the records
  start. Pass it on with the answer: box scores start in 1996-97, steals and blocks in 1973-74,
  turnovers in 1977-78, and threes in 1979-80. The dates are read from the data.
- Player seasons use the league leader minimums, prorated to the team's games. `min_games`
  replaces the games part, percentages always need their makes, and one player's own seasons
  (`player_id`) have no minimum.
- A traded player has one row with his full season, under one team (his last one in 99% of
  the seasons on record).
- `player-games` leaves out preseason and All-Star games. Ranking every game on record reads
  the whole box score table, about 0.5 to 1.3 seconds, and is then cached for 15 minutes.
- `/v1/awards` gives the team for a champion and "First team" for an all-league award in
  `detail`. Olympic medals and the Hall of Fame are left out.

### Cache keys

Build every key with `serving_cache.cache_key`, which percent-encodes each part, and pass
optional caller text through `_optional`, which writes `q=<text>` when present and `all`
when absent. Bound or validate caller values in the route first. Keep the season where the
workers' invalidation patterns expect it (`players:<season>:*`, `player_bio:*:<season>`,
`player_stats:<season>:*`, `player_gamelog:*:<season>:*`, `standings:<season>:*`), and
change a key's version when the meaning of its payload changes.

Successful responses include `meta.source`, `meta.as_of`, and `meta.stale` so UI and
tool consumers can reason about provenance and freshness without inspecting payload data.

## Setup & run
```bash
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"  # or: pip install -r requirements.txt
cp .env.example .env
```

Create `backend/.env` from `backend/.env.example` (loaded automatically) and set at least:
```
API_KEY=dev-secret-key
UPSTASH_REDIS_REST_URL=https://<your-db>.upstash.io
UPSTASH_REDIS_REST_TOKEN=<your-token>
```
For persistence:
```
DATABASE_URL=postgresql://...-pooler.../neondb?sslmode=verify-full
```
`verify-full` and `verify-ca` keep certificate and hostname verification. When no
root certificate is configured, the API verifies the server against the bundled
`certifi` public CA set. An explicit `sslrootcert` query parameter, `PGSSLROOTCERT`,
a libpq service (`service`/`PGSERVICE`) or an existing `~/.postgresql/root.crt`
takes precedence. Other `sslmode` values are passed through unchanged.

Run the API:
```bash
uvicorn app.main:app --reload --port 8080
# http://localhost:8080/v1/...
```

## News

`/v1/news` reads its cache, then `news_articles` rows less than 12 hours old, then the
public ESPN and CBS Sports NBA RSS feeds. It works in production without NBA Stats access.
Only the headline, source, link, a blurb of at most 300 characters, and the image URL are
kept. Requests share one feed read, each feed has `NEWS_HTTP_TIMEOUT_SECONDS` in total
(default 4), and a failed read is not retried for a minute; the last good copy is served
as stale meanwhile. `NEWS_CACHE_TTL_SECONDS`, `NEWS_MAX_ARTICLES`, and
`NEWS_FETCH_ENABLED=false` (stored articles only) are the other settings.

## Videos

`/v1/videos` lists recent uploads from four official channels that cover only the NBA: NBA,
NBA TV, NBA on ESPN, and NBA on NBC (`VideoService.CHANNELS`). With `YOUTUBE_API_KEY` it uses
`playlistItems.list` from the YouTube Data API, one quota unit per channel and read; the key is
sent in a header so that no URL or log contains it. Without a key it reads YouTube's public
feeds, which can fail for hours. The list is kept for `VIDEOS_CACHE_TTL_SECONDS` (default 1800).
A channel that fails keeps its earlier videos and is tried again after five minutes; when all
fail, the last good copy is served as stale. Shorts are left out when the feed marks them, or
when the title says `#shorts`, because the API does not mark them.

## Tests & quality

`tests/test_read_routes.py` runs the routes against a disposable PostgreSQL cluster built
from the repository's baseline. It needs the PostgreSQL server binaries (`initdb`), and is
skipped locally without them but fails in CI.

```bash
ruff check .
black --check .
mypy app
pytest
python -m integration.rate_limit_redis  # disposable local Redis; requires redis-server/redis-cli
```

## Production startup, health, and rate limits

Set `BACKEND_ENV=production`, `DATABASE_URL`, and an explicit randomly generated
`API_KEY` with at least 32 characters. The development key and missing database
configuration fail validation before the API starts. Keep the frontend's
`BACKEND_API_KEY` equal to this private service credential. Direct NBA requests
remain disabled by default in production.

Apply `202610250001_boxscore_snapshot_read.sql` **before** deploying this API.
The private application role needs SELECT on the read tables and EXECUTE on
`public.get_boxscore_snapshot(text)`. The function uses caller privileges; it does
not grant access to anonymous/browser roles. If migrations and the app use
different roles, grant EXECUTE explicitly to the app role. Missing functions or
read permissions fail readiness. Do not run an empty-database baseline on an
existing database.

`/healthz` is process liveness. `/readiness` checks the database read schema,
snapshot function, and cache concurrently, with a `READINESS_TIMEOUT_SECONDS`
deadline per dependency (default 2). Production requires a working database read
path and returns 503 when it fails. Redis failure is a 200 `degraded` response
when the database works; startup fallback is labeled `memory_fallback`.
Responses are not cacheable and never expose connection/error details. This is
infrastructure readiness, not a claim that ingestion populated the tables or
that every feed is fresh. Development can run without a configured database.

Redis REST operations have a configurable `CACHE_REDIS_TIMEOUT_SECONDS` timeout
(default 0.5) so an unavailable optional cache cannot consume the entire frontend
deadline. Cache-first stats helpers tolerate read, stampede-lock, fill, and release
errors and continue to the database; existing stale-cache fallback is preserved.

`RATE_LIMIT_REQUESTS_PER_MINUTE` is the per-visitor budget (default 240; the example
env uses 60). `RATE_LIMIT_SERVICE_REQUESTS_PER_MINUTE` is a separate aggregate
budget per service key (default 6000). A rejected visitor does not spend the service
budget. Redis counters/expiry are atomic, namespace-separated, and hashed so raw
service credentials and peer IPs are not stored in counter keys.

`RATE_LIMIT_SHARED_REQUESTS_PER_MINUTE` (default 600) is one budget per service key for
data the frontend caches for everyone and refreshes without a visitor. An authenticated
call opts in with `x-shai-shared-read: 1`; it then spends this budget and the service
budget instead of the peer budget. A valid `x-shai-visitor-id` always wins over that
header, so it cannot be used to escape a visitor budget. The API key is checked before
either header is read or any budget is spent.

`POST /v1/assistant/turns` counts one question to the assistant before the frontend spends
money on it, and returns `remaining_today`. The limits are
`ASSISTANT_VISITOR_QUESTIONS_PER_MINUTE` (6), `ASSISTANT_VISITOR_QUESTIONS_PER_DAY` (30), and
`ASSISTANT_QUESTIONS_PER_DAY` for the whole site (200); 0 refuses every question. Days turn
over at midnight US Eastern. A refusal is a 429 with `Retry-After` and the code
`ASSISTANT_VISITOR_LIMIT` or `ASSISTANT_DAILY_LIMIT`, and a question refused by a visitor limit
does not count toward the site's day. Requests without a visitor ID share one visitor's budget.
When the configured Redis cannot be reached the answer is a 503 and no question is allowed,
because a count kept in memory would start again from zero. Without a configured Redis, as in
local development, questions are counted per process.

Authenticated service callers may supply `x-shai-visitor-id` as a 64-character
lowercase hex digest. The Next frontend derives it from a trusted ingress IP and
replaces caller-supplied identities. Without either header, the API limits the direct
peer; raw forwarded-IP headers are ignored. API keys therefore remain trusted
server credentials, never browser credentials. Visitors sharing a public IP share
a budget. On Redis failure, limits fall back to per-process memory with expiring
entries; this degraded mode cannot enforce a fleet-wide hard cap and resets across
process restarts. Use shared Redis for normal multi-replica enforcement.

## Source observation contract

`meta.as_of` is a nullable source observation time, never the time a request was
served or a DB response was cached. The worker records a conservative UTC time at
the start of a successful upstream game/boxscore fetch and carries it as
`observed_at` into `games`, `boxscores`, and Redis. Re-reading or republishing that
payload does not advance it. This records when the source was observed; it does
**not** establish when the NBA last changed the underlying statistics.

For lists, the oldest constituent observation is used; an unknown constituent
makes the aggregate unknown. Empty database queries, old rows, and payloads without
source observations return `as_of: null`. Snapshots can also carry an explicit
nullable `observed_at` separately from their persistence-only `updated_at`.
Generic cache fills never manufacture an observation. Direct NBA client fetches
retain their actual upstream-fetch observation; cache hits retain that time.

`meta.stale` is true when a stale cache fallback was needed or the known source
observation exceeds the route's freshness budget. The budget is the cache TTL, except
for games and box scores: a final result never goes stale, a game in progress does after
15 minutes, and a scheduled one after 36 hours (a missed daily refresh). False does not
certify that unknown data is current. Game dates are not observation timestamps;
an offseason schedule is not stale merely because the last game was months ago.
Legacy `:metadata` cache timestamps represented cache fills and are ignored; only
versioned `:observation:v1` metadata or explicit payload observations are used.

Apply `202609070002_source_observations.sql` before deploying these worker/backend
changes. Existing rows deliberately remain unknown until actually observed again;
there is no timestamp backfill to deployment time.
