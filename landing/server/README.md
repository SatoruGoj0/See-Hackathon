# SEE API

Sign-in (email + password or Google), profiles, feeds, Spaces, chat and games. Node, on the shared SEE database.

## Run it locally

The easiest way is Docker from the `landing/` folder: with `COMPOSE_PROFILES=db` in `.env`,
`docker compose up -d --build` starts the database, applies `../migrations` and runs the API.

To run the API on its own:
1. A database with the shared schema: roles from `../../server/roles.sql`, then `../../scripts/migrate.sh`.
2. `cp .env.example .env` and fill it in (`DATABASE_URL` as `see_app`, `ENCRYPTION_KEYS`).
3. Optional: a Google OAuth client with `${APP_URL}/api/auth/google/callback` as a redirect URI.
4. `npm install`, then `npm run dev`. The API listens on port 8787.

To run the web app against it, start `bun run dev` in the project root: it forwards `/api` here.

## Code

| File | What it does |
| --- | --- |
| `src/config.ts` | Loads `.env` and builds DB, Matching Engine VPS, and Chat VPS config |
| `src/db.ts` | Main PostgreSQL database functions and transactions |
| `src/clients.ts` | HTTP/WS clients for Matching Engine VPS and Chat VPS |
| `src/internal.ts` | Service-to-service routes (`/api/internal/*`) protected by `INTERNAL_API_KEY` |
| `src/app.ts` | Public API routes, auth, CORS/CSRF, and access checks |
| `src/index.ts` | Reads settings, connects to Postgres, starts the server |
| `src/migrate.ts` | Applies new files from `migrations/` on start |
| `test/api.test.ts` | API, DB, and multi-server integration tests |

## Database changes

The schema belongs to the shared SEE database: add the next numbered file to `../../migrations/`
and grant `see_app` the rights it needs in the same file. The API can't change the schema itself.

## Tests

`npm test` runs the shared rule tests, the encryption and password tests, and the API tests.
The API tests need a Postgres superuser: they create the roles, a temporary schema with all
migrations, and run the API as `see_app`, so missing grants fail the tests:

```
docker run -d --name see-test-pg -e POSTGRES_PASSWORD=test -p 5433:5432 postgres:17-alpine
TEST_DATABASE_URL=postgres://postgres:test@localhost:5433/postgres npm test
```

## Package versions

Versions are pinned. After the first `npm install`, commit `package-lock.json`; Docker then
installs exactly those versions.
