import { serve } from "@hono/node-server";
import pg from "pg";
import { createApp } from "./app.ts";
import { loadKeyRing } from "./crypto.ts";
import { logMailer, resendMailer } from "./email.ts";
import { seedDemo } from "./seed.ts";

const env = (k: string, fallback?: string) => {
  const v = process.env[k] ?? fallback;
  if (v === undefined || v === "") throw new Error(`Missing env ${k}`);
  return v;
};

// The shared SEE database. The schema lives in the repository's migrations/ folder and is applied
// with scripts/migrate.sh; this API connects as see_app, which can't change the schema.
// For a database on another server use ?sslmode=verify-full&sslrootcert=/path/to/root.crt
const pool = new pg.Pool({
  connectionString: env("DATABASE_URL"),
  max: Number(process.env["PG_POOL_MAX"] ?? 10),
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  statement_timeout: Number(process.env["PG_STATEMENT_TIMEOUT_MS"] ?? 10_000),
  application_name: "see-app",
});
// If the database restarts or the network drops, log it and keep running instead of crashing.
pool.on("error", (error) => console.error("Postgres pool error", error.message));

const keys = loadKeyRing(env("ENCRYPTION_KEYS"), Number(env("ENCRYPTION_KEY_ID", "1")));

if (process.env["SEED_DEMO"] !== "false") await seedDemo(pool, keys);

const google = process.env["GOOGLE_CLIENT_ID"] && process.env["GOOGLE_CLIENT_SECRET"]
  ? { clientId: process.env["GOOGLE_CLIENT_ID"], clientSecret: process.env["GOOGLE_CLIENT_SECRET"] }
  : undefined;
if (!google) console.warn("GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set: only email sign-in works");

// Emails (confirmation and password reset) go through Resend. Without a key they're printed to the log.
const resendKey = process.env["RESEND_API_KEY"];
const mailer = resendKey ? resendMailer(resendKey, env("EMAIL_FROM")) : logMailer;
if (!resendKey) console.warn("RESEND_API_KEY not set: emails are printed to this log instead of being sent");

const app = createApp({ pool, appUrl: env("APP_URL", "http://localhost:8080"), keys, mailer, ...(google ? { google } : {}) });

const host = process.env["HOST"] ?? "127.0.0.1";
const port = Number(process.env["PORT"] ?? 8787);
const server = serve({ fetch: app.fetch, port, hostname: host });
console.log(`SEE API listening on ${host}:${port}`);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    server.close();
    void pool.end().finally(() => process.exit(0));
  });
}
