# Notes for working on SEE

## How the app fits together
- `src/` is the web app, `server/` is the API (Hono + Postgres), `shared/` holds rules both use.
- In production nginx sends `/api/` to the API and everything else to the web app.
  In development `src/routes/api/$.ts` forwards `/api/*` to the API.
- Screens load and save data only through `api()` in `src/lib/api.ts`. For the test account it
  answers from `src/lib/demo.ts` instead, so the test account never touches real accounts.

## Server
- Routes: `server/src/app.ts` (`createApp`). Startup: `server/src/index.ts`. Migrations runner: `server/src/migrate.ts`.
- The database schema lives in `server/migrations/NNNN_name.sql`. The API applies new files on start.
  To change the schema, add the next numbered file; never edit one that is already applied.
- Who may read or change what (feeds, Spaces, games) is checked in `server/src/app.ts`.
- `assignSpaces()` in `server/src/app.ts` puts new users into demo Spaces until a separate
  matching service takes over.

## Rules for user input
- Length limits and request checks are in `shared/validation.ts`, used by the server, the test
  account and the forms. Change a rule there rather than in a component or a route.

## Lists and pagination
- Feed: `GET /posts?mode=…&scope=in|out&before=<cursor>`. The server decides what is In or Out network.
- Chat: the newest page first, `?before=` for older messages, `?after=` for new ones (checked every 3 s).
- Each list response includes the `authors` it mentions.
- Cursors are created on the server; the app sends them back unchanged.

## Spaces
- A member can leave a Space (`space_exits`); automatic assignment never adds them back.
- A member can clear the chat for themselves (`space_members.cleared_at`); others still see it.
- Dropping an intention in the profile doesn't remove anyone from a Space.

## Test account
- `src/lib/demo.ts` answers the same requests as `server/src/app.ts`, with the same response
  shapes, from browser storage. When an API route changes, change it here too.

## UI
- Friendship uses the blue theme (`.theme-friendship`), Collaboration the green one
  (`.theme-collaboration`), both in `src/styles.css`.
- The app header and the sticky feed toolbar share `--app-header-height`.

## Tests
- `bun run test` for the web app, `cd server && npm test` for the API and shared rules
  (API tests need `TEST_DATABASE_URL`).
