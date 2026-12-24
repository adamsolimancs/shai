# ShAI Frontend

Next.js App Router UI for ShAI. It consumes the backend API and uses NextAuth with Google OAuth.

## Stack
- Next.js 16 (App Router), React 19, TypeScript
- Tailwind CSS
- Vitest + Testing Library
- ESLint

## Architecture
- App Router pages/components fetch data via `frontend/lib/nbaApi.ts`.
- Auth is handled by NextAuth with Google OAuth; account profiles are stored through the backend in Neon.

## Setup & run
```bash
cd frontend
npm install
cp .env.example .env
```

Create `frontend/.env` from `frontend/.env.example` and set at least:
```
BACKEND_API_BASE_URL=http://localhost:8080
BACKEND_API_KEY=dev-secret-key
AUTH_SECRET=replace-me
```
`BACKEND_API_TIMEOUT_MS` sets the stats and account request deadline (10 seconds
by default), including response body reads. Search uses its own 5-second deadline.
Timed-out profile saves show an error; sign-in retains its existing fallback when
account synchronization is unavailable.

Each backend call says whose rate limit it uses. Reads the app itself chooses (today's
scores, standings, leaders, news, the 30 teams) send `x-shai-shared-read: 1`. Reads a
visitor chooses (a player, a box score, a date, a past season, search, accounts) send
`x-shai-visitor-id`, a server-generated HMAC of the trusted client IP, so one person
cannot use up everyone's budget. The two are never sent together, and the identity is
never part of a cached value or its key. On Vercel, `x-vercel-forwarded-for` is the
source. Other hosts must explicitly set `TRUSTED_CLIENT_IP_HEADER` **only** when
their ingress overwrites that header and clients cannot reach the origin directly.
No header is trusted by default on other hosts; those calls use backend peer and
service limits. Malformed/multiple IPs and caller-supplied visitor IDs are ignored.
Build/background calls without request context use the same safe fallback. Search
preserves backend HTTP 429 and `Retry-After` and can recover on a subsequent query.
See [Vercel request-header documentation](https://vercel.com/docs/headers/request-headers).

The frontend derives the current NBA season automatically. Set `NBA_DEFAULT_SEASON`
only when you intentionally want to pin every season-aware view to an override.

Optional (for Google OAuth):
```
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
```
Run the dev server:
```bash
npm run dev
# http://localhost:3000
```

## Tests & lint
```bash
npm run test
npm run lint
```

## Fixture browser journeys

```bash
npx playwright install chromium
npm run test:e2e
```

The suite runs the real Next development server at `http://127.0.0.1:3100` and a
fixture-only backend at `http://127.0.0.1:18080`. It uses an isolated `.next-e2e`
build directory, a dummy backend key, and no real basketball/auth services. Tests
serialize scenario resets, use hard-refresh cache headers to isolate fixtures,
and reject unconfigured backend routes. External images are stubbed.

Desktop (1440×1000) and mobile (390×844) journeys cover search → player/team and
scores → box score, with fresh, empty, partial, stale, unknown-time, and failed
responses plus search recovery. They assert rendered identity, navigation, empty
versus unavailable states, observation times, missing optional content, overflow,
and runtime health. Screenshots/traces are written under `/tmp`, outside source.
CI installs Chromium and runs these journeys as well as component tests/build.

## Stats, caching and the daily refresh

Stats change once a day and the backend may be asleep, so pages never depend on it
being awake. The rules live in `lib/statsCache.ts`:

- Pages read through `lib/queries.ts`. Every result is one of `ok`, `missing` (the
  backend answered 404) or `down` (anything else). Only `missing` may be shown as
  "not found".
- Good answers are kept in Next's persistent data cache. After an hour they are still
  served straight away while a fresh copy loads in the background, and they stay if
  that fails.
- Failures and empty lists are never stored. A confirmed "no such player or box score"
  is remembered for ten minutes.
- Names, ids, dates and seasons from the URL are checked in `lib/validate.ts` before any
  request is made.
- A page with nothing to show renders `WakingUp`, which retries by itself.
- `next dev` skips this cache, so new data shows on the next reload.

### `POST /api/revalidate`

The daily data job calls this after it finishes writing, once the backend is awake:

```bash
curl -fsS -X POST "https://<frontend-host>/api/revalidate" \
  -H "Authorization: Bearer $REVALIDATE_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"tags":["scores","standings"]}'
```

Set the same `REVALIDATE_SECRET` in the frontend's environment and in the job. The
body is optional; without it every tag is refreshed. Tags: `scores`, `standings`,
`leaders`, `players`, `teams`, `news`.

| Status | Meaning |
| --- | --- |
| 200 | `{"ok":true,"revalidated":["scores","standings"]}` |
| 400 | The body is not a JSON object, or a tag is unknown |
| 401 | Missing or wrong secret |
| 503 | `REVALIDATE_SECRET` is not set on the frontend |

Refreshing marks entries as out of date. Visitors keep getting the previous copy until
the new one has loaded, so calling it while the backend is down does no harm.
