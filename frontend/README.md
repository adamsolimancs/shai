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

The frontend works out the current NBA season from today's date in New York.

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

The suite runs the Next development server at `http://127.0.0.1:3100` against a
fixture backend at `http://127.0.0.1:18080` (`e2e/backend.mjs`, data in
`e2e/fixtures.mjs`, dated relative to today). It uses its own `.next-e2e` build
directory and a dummy key, and calls no real basketball or sign-in service.

For the site it is nine in the morning in New York (`e2e/clock.mjs`), unless a test says otherwise with
`clock.set('00:10')`. Which games are on show depends on the time of day, so without a fixed hour the results would too.

Every test runs at 1440×1000 and 390×844:

- `journeys.spec.ts`: the main paths through the app, search, and text contrast in both themes.
- `states.spec.ts`: every page with a slow, empty, unavailable or rate-limited backend.
- `pages.spec.ts`: what each page shows for old seasons, moved clubs, unusual players and
  addresses, and every control by keyboard and pointer.
- `clock.spec.ts`: which games are on show at which hour, and what they are called in another time zone.
- `scrollbar.spec.ts`: that nothing scrolls sideways beside a scrollbar that takes space.
- `ask.spec.ts`: from the search box to an answer, follow-ups, stopping, every way a question can fail, and
  answers that try to smuggle in a link.
- `accounts.spec.ts`: sign-in pages, saving a profile, and signing out. The tests start from
  a session cookie. Google itself is never contacted, so its side of sign-in is not covered.

`checkPage` in `app.ts` also checks each page for sideways scrolling, console errors,
stray `null` or `undefined`, and the data credits. A test chooses how the backend behaves
with `backend.set({ standings: 'failed' })`; the modes are listed in `e2e/backend.mjs`.

Questions are answered by a stand-in for OpenAI's API at `http://127.0.0.1:18081` (`e2e/openai.mjs`), so
the tests need no key and cost nothing. The production suite runs without a key, as a first deploy does.

```bash
npm run test:e2e:production
```

This one makes a production build with the backend unreachable, then checks what only
production does: caching, a sleeping backend, `POST /api/revalidate`, broken addresses, and
that nothing private ends up in a shared page. It builds into `.next-e2e-production` and uses ports
3102 and 18082. Traces from both suites go to `/tmp`.

## Stats, caching and the daily refresh

Stats change once a day and the backend may be asleep, so pages never depend on it
being awake. The rules live in `lib/statsCache.ts`:

- Pages read through `lib/queries.ts`. Every result is one of `ok`, `missing` (the
  backend answered 404 or 422) or `down` (anything else). Only `missing` may be shown as
  "not found".
- Good answers are kept in Next's persistent data cache. After an hour they are still
  served straight away while a fresh copy loads in the background, and they stay if
  that fails.
- Failures and empty lists are never stored. A confirmed "no such player or box score"
  is remembered for ten minutes.
- Names, ids, dates and seasons from the URL are checked in `lib/validate.ts` before any
  request is made.
- A page with nothing to show renders `WakingUp`, which retries by itself.
- `next dev` keeps answers in memory for a minute instead. `STATS_DEV_CACHE_SECONDS`
  changes that; 0 turns it off.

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
