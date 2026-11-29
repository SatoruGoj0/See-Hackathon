import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { createPool, loadConfig, loadEnvFiles } from "./config.ts";
import { logMailer, resendMailer } from "./email.ts";
import { createDb } from "./db.ts";
import { createNotificationJobs } from "./notifications.ts";
import { migrate } from "./migrate.ts";

// Load .env from server/ or project root when running directly outside Docker.
loadEnvFiles();
const config = loadConfig();
const pool = createPool(config.db);

// If the database restarts or the network drops, log it and keep running instead of crashing.
pool.on("error", (error) => console.error("Postgres pool error", error.message));

if (config.db.migrateOnStart) await migrate(pool);

// Emails (confirmation and password reset) go through Resend. Without a key they're printed to the log.
const resendKey = process.env["RESEND_API_KEY"]?.trim();
const mailer = resendKey
  ? resendMailer(resendKey, process.env["EMAIL_FROM"]?.trim() || "SEE <no-reply@getseeapp.com>")
  : logMailer;
if (!resendKey) console.warn("RESEND_API_KEY not set: emails are printed to this log instead of being sent");
// Links in emails and the Google redirect are built from APP_URL, so it must be the public address.
if (/^https?:\/\/(localhost|127\.|0\.0\.0\.0)/.test(config.appUrl)) {
  console.warn(`APP_URL is ${config.appUrl}: links in emails will only work on this machine. Set APP_URL to the site address in .env`);
}
console.log(`Email links and Google sign-in use ${config.appUrl}`);

const app = createApp({
  pool,
  appUrl: config.appUrl,
  allowedOrigins: config.allowedOrigins,
  google: config.google,
  mailer,
  sessionDays: config.sessionDays,
  internalApiKey: config.internalApiKey,
  matching: config.matching,
  chat: config.chat,
  llm: config.llm,
});

const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host });

// Notification emails (new Space, daily digest of unread messages). NOTIFICATION_EMAILS=false turns them off.
const stopNotifications =
  process.env["NOTIFICATION_EMAILS"] === "false"
    ? () => {}
    : createNotificationJobs({ db: createDb(pool), mailer, appUrl: config.appUrl }).start();
console.log(
  `SEE API listening on ${config.host}:${config.port} (db=${config.db.connectionString ? "url" : `${config.db.host}:${config.db.port}/${config.db.database}`}, matching=${config.matching.url ?? "local-fallback"}, chat=${config.chat.url ?? "local-db"}, llm=${config.llm.provider ? `${config.llm.provider}:${config.llm.model}` : "disabled"})`,
);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    stopNotifications();
    server.close();
    void pool.end().finally(() => process.exit(0));
  });
}
