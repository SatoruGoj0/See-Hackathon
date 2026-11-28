# SEE — Social Exchange Experience

Micro-groups of 4–6 people for friendship or collaboration: feeds, Space chat with SEEGuide, and icebreaker games.

## Structure

| Path | What it is |
| --- | --- |
| `src/` | Web app (TanStack Start, React, Tailwind), server-side rendered on Node |
| `server/` | API (Hono): sign-in by email or Google, profiles, feeds, Spaces, chat, games |
| `../migrations/` | Schema of the shared SEE database (repository root), applied by `migrate` |
| `shared/` | Input rules used by the API, the web app and the test account |
| `deploy/` | Ubuntu deployment: nginx, systemd units, `git push` deploy scripts |

## Run locally

```sh
cp .env.example .env            # keep COMPOSE_PROFILES=db, fill in the passwords and ENCRYPTION_KEYS
docker compose up -d --build    # database, migrations, API on :8787, web app on :3000
```

Open http://localhost:3000. The "Use test account" button works without the API: its data stays in the browser.

## Tests

```sh
bun run test                                                        # web app (vitest)
cd server && TEST_DATABASE_URL=postgres://postgres:test@localhost:5433/postgres npm test   # API, security, shared rules
```

## Deploy

See `deploy/DEPLOY.md` (Docker Compose on Ubuntu) and `deploy/git/README.md` (deploy with `git push`).
