# SEE API

Sign-in with email and password or Google, profiles, feeds, Spaces, chat and games. Node + Postgres.

## Run it locally

1. Start a Postgres, for example:
   `docker run -d --name see-pg -e POSTGRES_USER=see -e POSTGRES_PASSWORD=see -e POSTGRES_DB=see -p 5432:5432 postgres:17-alpine`
2. `cp .env.example .env` and fill it in.
3. In Google Cloud Console create an OAuth client (Web application) and add
   `${APP_URL}/api/auth/google/callback` as a redirect URI.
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
| `src/passwords.ts` | Password hashing (scrypt) |
| `src/limiter.ts` | Limits on failed sign-ins and email sends |
| `src/email.ts` | Emails through Resend: confirmation and password reset |
| `test/api.test.ts` | API, DB, and multi-server integration tests |
| `test/security.test.ts` | Password and email tests (no database) |

## Database changes

Files in `migrations/` run in order, each once. To change the schema, add the next numbered
file, for example `0003_add_reports.sql`, and never edit a file that has already run.
Set `MIGRATE_ON_START=false` to skip this step. For a hosted Postgres that needs SSL, add
`?sslmode=require` to `DATABASE_URL`.

## Tests

`npm test` runs the API tests, the password and email tests and the shared rule tests. The API tests need a Postgres; each run
uses its own temporary schema, so your development database is fine:

```
TEST_DATABASE_URL=postgres://see:see@localhost:5432/see npm test
```

## Package versions

Versions are pinned. After the first `npm install`, commit `package-lock.json`; Docker then
installs exactly those versions.
