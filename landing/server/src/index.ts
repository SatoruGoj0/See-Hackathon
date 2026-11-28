import { serve } from "@hono/node-server";
import pg from "pg";
import { createApp } from "./app.ts";
import { migrate } from "./migrate.ts";

const env = (k: string, fallback?: string) => {
  const v = process.env[k] ?? fallback;
  if (v === undefined || v === "") throw new Error(`Missing env ${k}`);
  return v;
};

// For a hosted Postgres that requires SSL, add ?sslmode=require to DATABASE_URL.
const pool = new pg.Pool({
  connectionString: env("DATABASE_URL"),
  max: Number(process.env["PG_POOL_MAX"] ?? 10),
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  statement_timeout: Number(process.env["PG_STATEMENT_TIMEOUT_MS"] ?? 10_000),
  application_name: "see-api",
});
// If the database restarts or the network drops, log it and keep running instead of crashing.
pool.on("error", (error) => console.error("Postgres pool error", error.message));

if (process.env["MIGRATE_ON_START"] !== "false") await migrate(pool);

const app = createApp({
  pool,
  appUrl: env("APP_URL", "http://localhost:8080"),
  google: { clientId: env("GOOGLE_CLIENT_ID"), clientSecret: env("GOOGLE_CLIENT_SECRET") },
});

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
