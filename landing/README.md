# SEE — Social Exchange Experience

Micro-groups of 4–6 people for friendship or collaboration: feeds, Space chat with SEEGuide, and icebreaker games.

## Structure

| Path | What it is |
| --- | --- |
| `src/` | Web app (TanStack Start, React, Tailwind), server-side rendered on Node |
| `server/` | API (Hono + Postgres): Google sign-in, profiles, feeds, Spaces, chat, games |
| `server/migrations/` | Database schema, applied in order on API start |
| `shared/` | Input rules used by the API, the web app and the test account |
| `deploy/` | Ubuntu deployment: nginx, systemd units, `git push` deploy scripts |

## Run locally

```sh
docker run -d --name see-pg -e POSTGRES_USER=see -e POSTGRES_PASSWORD=see -e POSTGRES_DB=see -p 5432:5432 postgres:17-alpine
cd server && cp .env.example .env && npm install && npm run dev   # API on :8787
cd .. && bun install && bun run dev                               # web app, /api is proxied to :8787
```

The "Use test account" button works without the API: its data stays in the browser.

## Tests

```sh
bun run test                                                        # web app (vitest)
cd server && TEST_DATABASE_URL=postgres://see:see@localhost:5432/see npm test   # API + shared rules
```

## Deploy

See `deploy/DEPLOY.md` (Docker Compose on Ubuntu) and `deploy/git/README.md` (deploy with `git push`).
