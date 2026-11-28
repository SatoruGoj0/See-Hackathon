# SEE — Social Exchange Experience

Micro-groups of 4–6 people for friendship or collaboration: feeds, Space chat with SEE Guide, and icebreaker games.

## Structure

| Path | What it is |
| --- | --- |
| `src/` | Web app (TanStack Start, React, Tailwind), server-side rendered on Node |
| `server/` | API (Hono): sign-in by email or Google, profiles, feeds, Spaces, chat, games, meetups, `/api/internal` for the matching engine and chat server |
| `server/migrations/` | Database schema, applied by the API when it starts |
| `shared/` | Input rules used by the API, the web app and the test account |
| `deploy/` | Ubuntu deployment: nginx, systemd units, `git push` deploy scripts |

## Run locally

```sh
cp .env.example .env            # fill in POSTGRES_PASSWORD (and Google, matching if you have them)
docker compose up -d --build    # database, API on :8787 (applies migrations), web app on :3000
```

Open http://localhost:3000. The "Use test account" button works without the API: its data stays in the browser.

## Tests

```sh
bun run test                                                        # web app (vitest)
cd server && TEST_DATABASE_URL=postgres://see:see@localhost:5432/see npm test   # API, passwords, emails, shared rules
```

## Deploy

See `deploy/DEPLOY.md` (Docker Compose on Ubuntu) and `deploy/git/README.md` (deploy with `git push`).
