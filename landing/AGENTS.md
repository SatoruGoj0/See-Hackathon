# Notes for working on SEE

## How the app fits together
- `src/` is the web app, `server/` is the API (Hono), `shared/` holds rules both use.
- The API has its own Postgres database. Its schema is in `server/migrations/`, applied by the API
  on start (`server/src/migrate.ts`). All SQL is in `server/src/db.ts`.
- The matching engine and the chat server are separate services. The API calls them through
  `server/src/clients.ts`; they call the API at `/api/internal/*` (`server/src/internal.ts`) with
  `INTERNAL_API_KEY`. Settings are read in `server/src/config.ts`.
- In production nginx sends `/api/` to the API and everything else to the web app.
  In development `src/routes/api/$.ts` forwards `/api/*` to the API.
- Screens load and save data only through `api()` in `src/lib/api.ts`. For the test account it
  answers from `src/lib/demo.ts` instead, so the test account never touches real accounts.

## Server
- Routes: `server/src/app.ts` (`createApp`). Startup: `server/src/index.ts`.
- To change the schema, add the next numbered file to `server/migrations/`. Never edit an applied migration.
- Sign-in: email + password (`passwords.ts`, scrypt) or Google. Failed sign-ins and email sends are
  limited in `limiter.ts`.
- Emails (`email.ts`) go through Resend: a confirmation link after sign-up and password reset links.
  Links are one-time tokens in `email_tokens` (hash only), tied to the email they were sent to.
  Without `RESEND_API_KEY` emails are printed to the log. A confirmed account keeps its password
  when Google is added; an unconfirmed one loses it (see `upsertGoogleUser` in `db.ts`).
- Minimum age is 16: `parseBirthDate` in `shared/validation.ts` and a trigger in the database.
  The trigger also keeps `users.age` in step with `birth_date` for the matching engine.
- Who may read or change what (feeds, Spaces, games, meetups) is checked in `server/src/app.ts`.
- The Spaces page lists every Space you're in, Friendship and Collaboration together; "Find a match"
  asks for both of your intentions.
- Spaces come from the matching engine: after onboarding the API asks it for a match, and the engine
  can create Spaces or add members later through `/api/internal`. A member's intro is posted when
  they're added. There are no demo Spaces.

## Profile photos
- The app crops and resizes the photo to a 512×512 JPEG (`src/lib/avatar.ts`) and uploads the bytes
  to `POST /api/me/avatar`. The server accepts only JPEG, strips EXIF/XMP/comments
  (`server/src/avatars.ts`), stores it in the `avatars` table and sets `users.avatar_url` to
  `/api/avatars/<id>?v=<version>`. Google sign-in never replaces an uploaded photo.

## Public profiles
- Tapping someone's photo or name (feed posts and comments, chat, People, games, meetup attendees)
  opens their profile in a dialog (`src/components/see/ProfileViewer.tsx`, provider in `app.tsx`).
- `GET /api/users/:id` (signed-in only) returns just `id, display_name, avatar_url, bio, interests`
  (`getPublicProfile` in `db.ts`). Never add email, age, birth date, city, university or intentions to it.

## Settings and notifications
- `/app/settings`. Device settings (theme, larger text, reduce motion, Enter sends, browser
  notifications on/off) are in localStorage (`src/lib/preferences.ts`); a script in `<head>` applies
  them before the first paint. Account settings (which notifications, which emails) are columns on
  `users`, changed through `PATCH /api/me/notifications`.
- Dark theme: `.dark` in `src/styles.css`, plus `.dark .theme-friendship` / `.dark .theme-collaboration`.
- Unread: `space_members.last_read_at`, moved when the newest messages are loaded. `GET /api/notifications`
  returns unread counts and the latest message per Space; the app checks it every 15 s for badges and
  browser notifications (`src/lib/use-notifications.ts`). Works while SEE is open in a tab; there is no push yet.
- Emails (`server/src/notifications.ts`, every 5 min): "you're in a new Space" and a daily digest of
  messages unread for 2 hours. Each is claimed in the database before sending. `NOTIFICATION_EMAILS=false` stops them.

## Rules for user input
- Length limits and request checks are in `shared/validation.ts`, used by the server, the test
  account and the forms. Change a rule there rather than in a component or a route.

## Lists and pagination
- Feed: `GET /posts?mode=…&scope=in|out&before=<cursor>`. The server decides what is In or Out network.
- Chat: the newest page first, `?before=` for older messages, `?after=` for new ones (checked every 3 s).
- Each list response includes the `authors` it mentions. Posts carry `like_count` and `liked`, not who liked them.
- Cursors are created on the server; the app sends them back unchanged.

## Spaces
- A Space is a `spaces` row; members are `space_members` rows.
- A member can leave a Space; `space_exits` remembers it and nothing adds them back to that Space.
- A member can clear the chat for themselves (`space_members.cleared_at`); others still see it.
- An open feed meetup has its own chat: a Space with `kind = 'meetup'` (`meetups.chat_space_id`).
  Going to the meetup adds you, cancelling removes you, going again after leaving brings you back.
  Meetups planned inside a group Space use that Space's chat. The matching engine ignores meetup chats.
- Feed meetups follow the Friendship / Collaboration switch, like posts.
- Dropping an intention in the profile doesn't remove anyone from a Space.
- The Space page is chat first. SEE Guide, meetups, games and members are in a panel with tabs:
  beside the chat from 1024 px, in a bottom sheet on smaller screens ("More" in the header).
  The phone's bottom bar is hidden inside a Space so the chat gets the whole screen.
- SEE Guide meetup ideas load only when asked. "Show other ideas" sends the ideas already shown as
  `exclude`; the server skips them and starts over when none are left.

## Test account
- `src/lib/demo.ts` answers the same requests as `server/src/app.ts`, with the same response
  shapes, from browser storage. When an API route changes, change it here too.

## UI
- The Friendship / Collaboration switch is shown on the feed only and themes only the feed.
  A Space page uses its own mode's theme; other pages use the default SEE colours.
- Brand: the logo is `src/components/see/Logo.tsx` (SVG, takes the text colour; files in `public/`).
  Default colours follow the logo teal (`--brand`). One font everywhere: Rubik.
- Friendship uses Merino / Rock Blue / Venice Blue (`.theme-friendship`), Collaboration uses
  Cornsilk / Olive Leaf / Black Forest (`.theme-collaboration`), both in `src/styles.css`.
- The app header and the sticky feed toolbar share `--app-header-height`.
- Motion lives in `src/styles.css`: `animate-enter` (pages, new blocks), `animate-fade` (tab and
  topic changes), `animate-msg` (chat messages), `animate-pop` (likes, unread badges), `stagger` on a
  list's parent, `reveal` on landing sections (scroll-driven, where supported). Keep it at
  120–260 ms, opacity and transform only, with `backwards` fill so no transform stays behind
  (it would break fixed and sticky children). Reduce motion and the system setting turn it all off.

## Languages
- The app is in English, Georgian and Russian. Texts are in `src/i18n/en.ts` (the source),
  `ka.ts` and `ru.ts`; components use `const { t, lang } = useT()` from `@/i18n`.
- Add a text to all three files with the same key and the same `{placeholders}`; TypeScript and
  `src/i18n/i18n.test.ts` fail when one is missing. Plurals use `key_one/_few/_many/_other`
  (Russian needs all four) and are called without the suffix: `t("spaces.members", { count })`.
- Dates and "5 min ago" go through `formatWhen` / `timeAgo` from `@/i18n` with `lang`.
- The language is a device setting (`language` in `src/lib/preferences.ts`, "auto" follows the
  browser), chosen in Settings or with the switcher on the landing and sign-in pages. It sets `<html lang>`.
- SEE Guide topics, encouragement and Would You Rather pairs are per language in `src/lib/seeguide.ts`.
- Still English only: server error messages, emails, AI meetup ideas and page titles in `head()`.
- Georgian text uses Noto Sans Georgian (Rubik has no Georgian letters).
- One language setting per page: the switcher on the landing and sign-in pages, "App language"
  in Settings → Language. Chat messages, posts, comments and meetups are translated into that same
  language (`POST /api/translate`, `src/lib/translate.ts`, `InlineTranslator`): by tap, or
  automatically with "Translate chat/feed automatically" in Settings → Language. Don't add another
  language picker inside the chat or the feed.

## Tests
- `bun run test` for the web app (vitest + jsdom), `cd server && npm test` for the API and shared rules
  (API tests need `TEST_DATABASE_URL`; they create a temporary schema and drop it afterwards).
- Web app tests live next to the code (`src/lib/*.test.ts`) and in `src/test/`: routes, the test
  account (`demo.ts`), the API client, device settings (including that the `<head>` script matches
  `applyPreferences`), which browser notifications to show (`notifications.ts`) and photo checks.
  Keep logic that needs testing out of components and hooks, as `pickNotifications` is.
