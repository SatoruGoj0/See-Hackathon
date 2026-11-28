# Notes for working on SEE

## How the app fits together
- `src/` is the web app, `server/` is the API (Hono), `shared/` holds rules both use.
- The database is the shared SEE database. Its schema is in the repository root, `../migrations/`,
  applied by `../scripts/migrate.sh`. The API connects as the `see_app` role: it can't change the
  schema or DELETE anything (rows are soft-deleted with `is_deleted`).
- In production nginx sends `/api/` to the API and everything else to the web app.
  In development `src/routes/api/$.ts` forwards `/api/*` to the API.
- Screens load and save data only through `api()` in `src/lib/api.ts`. For the test account it
  answers from `src/lib/demo.ts` instead, so the test account never touches real accounts.

## Server
- Routes: `server/src/app.ts` (`createApp`). Startup: `server/src/index.ts`. Demo content: `server/src/seed.ts`.
- To change the schema, add the next numbered file to `../migrations/` and grant `see_app` what it needs
  there. Never edit an applied migration.
- Sign-in: email + password (`passwords.ts`, scrypt) or Google. Failed sign-ins and email sends are
  limited in `limiter.ts`.
- Emails (`email.ts`) go through Resend: a confirmation link after sign-up and password reset links.
  Links are one-time tokens in `email_tokens` (hash only), tied to the email they were sent to.
  Without `RESEND_API_KEY` emails are printed to the log. A confirmed account keeps its password
  when Google is added; an unconfirmed one loses it (see `googleAccount`).
- Minimum age is 16: `parseBirthDate` in `shared/validation.ts` and a trigger in the database.
- Chat messages and intros are encrypted (`crypto.ts`, AES-256-GCM, key ring from `ENCRYPTION_KEYS`).
  The associated data ties each ciphertext to its row; the format is documented in the root README.
- Who may read or change what (feeds, Spaces, games) is checked in `server/src/app.ts`.
- `assignSpaces()` in `server/src/app.ts` puts new users into demo Spaces until a separate
  matching service takes over.

## Rules for user input
- Length limits and request checks are in `shared/validation.ts`, used by the server, the test
  account and the forms. Change a rule there rather than in a component or a route.

## Lists and pagination
- Feed: `GET /posts?mode=…&scope=in|out&before=<cursor>`. The server decides what is In or Out network.
- Chat: the newest page first, `?before=` for older messages, `?after=` for new ones (checked every 3 s).
- Each list response includes the `authors` it mentions. Posts carry `like_count` and `liked`, not who liked them.
- Cursors are created on the server; the app sends them back unchanged.

## Spaces
- A Space is a `match_groups` row with a `chat_rooms` row; members are `group_members` rows.
- A member can leave a Space (`member_status = 'left'`); automatic assignment never adds them back.
- A member can clear the chat for themselves (`group_members.cleared_at`); others still see it.
- Sample members are users with `is_demo = true`; they can't sign in.
- Dropping an intention in the profile doesn't remove anyone from a Space.

## Test account
- `src/lib/demo.ts` answers the same requests as `server/src/app.ts`, with the same response
  shapes, from browser storage. When an API route changes, change it here too.

## UI
- The Friendship / Collaboration switch is shown on the feed only and themes only the feed.
  A Space page uses its own mode's theme; other pages use the default SEE colours.
- Friendship uses the blue theme (`.theme-friendship`), Collaboration the green one
  (`.theme-collaboration`), both in `src/styles.css`.
- The app header and the sticky feed toolbar share `--app-header-height`.

## Tests
- `bun run test` for the web app, `cd server && npm test` for the API and shared rules
  (API tests need `TEST_DATABASE_URL` with a superuser: they create roles and a temporary schema).
