# ShAI

[![PR CI](https://github.com/adamsolimancs/shai/actions/workflows/ci.yml/badge.svg)](https://github.com/adamsolimancs/shai/actions/workflows/ci.yml)

ShAI is a full-stack NBA data companion that serves player, team, and league views backed by a cached stats API.

## Architecture (read path)
Client -> Backend API -> Redis (hot) -> DB (warm fallback) -> NBA API (rare; mostly development)

`database/schema.sql` is the source of truth for persisted data shapes.

The `Daily NBA data` GitHub Actions workflow brings the database up to date every day.
[PIPELINE.md](PIPELINE.md) describes it and the historical import.

## Tech stack
- Frontend: Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS
- Backend: FastAPI (Python 3.11), Pydantic Settings, nba_api, httpx, Redis (optional)
- Workers: Node.js
- ML: pandas + scikit-learn training pipeline in `ml/` (experimental)

## Setup
Root dev prerequisites: Node 20+ and Docker Desktop (or another
Docker-compatible engine with Compose).

Before the first run, create `frontend/.env` and `backend/.env` from their
`.env.example` files (see below); Compose reads both, and `BACKEND_API_KEY` in
`frontend/.env` becomes the API's key.

From the repository root, start the complete local app with:
```bash
npm install
npm run dev
```
This starts Docker Compose services for the API and Redis, plus the frontend at
http://localhost:3000. The API is available at http://localhost:8080 and reloads
when files under `backend/` change. Docker Desktop (or another Docker-compatible
engine with Compose) is required; on macOS, the command opens Docker Desktop and
waits for it automatically. No host Python virtual environment is needed.
Press Ctrl-C to stop the app, and use `npm run dev:down` to remove its containers.

### Backend API
```bash
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"  # or: pip install -r requirements.txt
cp .env.example .env
uvicorn app.main:app --reload --port 8080
```

### Frontend
```bash
cd frontend
npm install
cp .env.example .env
npm run dev
# http://localhost:3000
```

## Tests (after significant changes)
```bash
cd frontend && npm run test
cd frontend && npm run lint
cd workers && npm run test
cd backend && pytest
```

## Deploying
Vercel (`frontend/`) and Render (`backend/`) both deploy the `prod` branch. A push to
`main` only creates a Vercel preview.

1. Apply new files from `database/supabase/migrations/` to the production database.
2. Set any new environment variables on Render and Vercel. The API needs these, and does not
   start in production without the first three:
   - `BACKEND_ENV=production`
   - `API_KEY`: at least 32 characters, and the same value as `BACKEND_API_KEY` on Vercel
   - `DATABASE_URL`: the Neon connection string
   - `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`: the shared cache

   Two features are off or weaker until they get a key:
   - `OPENAI_API_KEY` on Vercel turns on the chat, at the next deploy. Every question costs money, so
     give the key a [hard monthly limit](https://platform.openai.com/api-keys) when you create it.
     `ASSISTANT_MODEL` (`gpt-6.1-terra`) answers most questions and passes the hard ones to
     `ASSISTANT_HARD_MODEL` (`gpt-6.2-sol`), which costs twice as much per token. On Render,
     `ASSISTANT_QUESTIONS_PER_DAY` (200) caps the whole site and
     `ASSISTANT_VISITOR_QUESTIONS_PER_DAY` (30) one visitor. Without the shared cache above, those
     counts start again whenever the API restarts.
   - `YOUTUBE_API_KEY` on Render makes the videos reliable. Without it they come from public feeds that
     often fail.
3. Merge to `main`, then bring `prod` up to `main` and push it.
4. Check `/readiness` on the API, then the site.

The site shows new results within about an hour of the daily import. To show them right away
(optional), set the same `REVALIDATE_SECRET` on Vercel and as a GitHub Actions secret, and
set the GitHub Actions variable `REVALIDATE_URL` to
`https://shaistats.vercel.app/api/revalidate`.

## Repository layout
```
backend/   FastAPI service
frontend/  Next.js app
workers/   background jobs / tests
database/  schema.sql (source of truth)
ml/        experimental training pipeline
```
