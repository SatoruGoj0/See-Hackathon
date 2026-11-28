import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";

export type DbSslMode = "disable" | "require" | "no-verify" | "verify-full";

export type DbConfig = {
  connectionString?: string;
  host?: string;
  port: number;
  database: string;
  user: string;
  password: string;
  sslMode: DbSslMode;
  max: number;
  statementTimeoutMs: number;
  migrateOnStart: boolean;
};

export type RemoteServiceConfig = {
  url: string | null;
  apiKey: string | null;
  timeoutMs: number;
};

export type ChatServiceConfig = RemoteServiceConfig & {
  wsUrl: string | null;
  proxyMessages: boolean;
};

export type LlmConfig = {
  provider: "openai" | "gemini" | null;
  apiKey: string | null;
  model: string;
  baseUrl: string | null;
  timeoutMs: number;
};

export type ServerConfig = {
  host: string;
  port: number;
  appUrl: string;
  allowedOrigins: string[];
  sessionDays: number;
  internalApiKey: string | null;
  google?: { clientId: string; clientSecret: string };
  db: DbConfig;
  matching: RemoteServiceConfig;
  chat: ChatServiceConfig;
  llm: LlmConfig;
};

const clean = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
};

const toInt = (value: string | undefined, fallback: number, min = 1): number => {
  if (!value) return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n >= min ? n : fallback;
};

const toHttpUrl = (raw: string | undefined): string | null => {
  const v = clean(raw);
  if (!v) return null;
  // Allow bare host/IP:port in env files by assuming http:// when no scheme is provided.
  const normalized = /^https?:\/\//i.test(v) ? v : `http://${v}`;
  const parsed = new URL(normalized);
  return parsed.toString().replace(/\/+$/, "");
};

const toWsUrl = (rawWs: string | undefined, httpUrl: string | null): string | null => {
  const v = clean(rawWs);
  if (v) {
    const normalized = /^wss?:\/\//i.test(v) ? v : /^https?:\/\//i.test(v) ? v.replace(/^http/i, "ws") : `ws://${v}`;
    return new URL(normalized).toString().replace(/\/+$/, "");
  }
  return httpUrl ? httpUrl.replace(/^http/i, "ws") : null;
};

const parseSslMode = (raw: string | undefined, connectionString?: string): DbSslMode => {
  const v = clean(raw)?.toLowerCase();
  if (v === "require" || v === "no-verify" || v === "verify-full" || v === "disable") return v;
  if (connectionString) {
    try {
      const mode = new URL(connectionString).searchParams.get("sslmode")?.toLowerCase();
      if (mode === "require" || mode === "no-verify" || mode === "verify-full" || mode === "disable") return mode;
    } catch {
      // Ignore malformed URL here; pg will validate on connect.
    }
  }
  return "disable";
};

/**
 * Loads key=value pairs from `.env` files if not already set in `process.env`.
 * Supports running directly from `server/` or from the project root.
 */
export function loadEnvFiles(
  paths = [resolve(process.cwd(), ".env"), resolve(process.cwd(), "../.env")],
  target: Record<string, string | undefined> = process.env,
) {
  for (const file of paths) {
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).replace(/^export\s+/, "").trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (target[key] === undefined || target[key] === "") {
        target[key] = val;
      }
    }
  }
}

/**
 * Parses all server, database, Matching Engine VPS, and Chat VPS settings from env.
 * Accepts either `DATABASE_URL` or discrete `DB_HOST` / `DB_PORT` / `DB_NAME` / `DB_USER` / `DB_PASSWORD` / `DB_SSL`.
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): ServerConfig {
  const appUrlRaw = clean(env["APP_URL"]) ?? "http://localhost:8080";
  const appUrl = new URL(/^https?:\/\//i.test(appUrlRaw) ? appUrlRaw : `http://${appUrlRaw}`).toString().replace(/\/+$/, "");

  const allowedOrigins = (clean(env["ALLOWED_ORIGINS"]) ?? "")
    .split(",")
    .map((o) => clean(o))
    .filter((o): o is string => !!o)
    .map((o) => new URL(/^https?:\/\//i.test(o) ? o : `https://${o}`).origin);

  const connectionString = clean(env["DATABASE_URL"]);
  const host = clean(env["DB_HOST"]) ?? "127.0.0.1";
  const port = toInt(clean(env["DB_PORT"]), 5432);
  const database = clean(env["DB_NAME"]) ?? "see";
  const user = clean(env["DB_USER"]) ?? "see";
  const password = clean(env["DB_PASSWORD"]) ?? clean(env["POSTGRES_PASSWORD"]) ?? "";

  if (!connectionString && !password) {
    throw new Error("Missing database credentials: set DATABASE_URL or DB_PASSWORD (or POSTGRES_PASSWORD)");
  }

  const sslMode = parseSslMode(env["DB_SSL"], connectionString);

  const googleId = clean(env["GOOGLE_CLIENT_ID"]);
  const googleSecret = clean(env["GOOGLE_CLIENT_SECRET"]);
  if ((googleId && !googleSecret) || (!googleId && googleSecret)) {
    throw new Error("Both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set together");
  }

  const matchingUrl = toHttpUrl(env["MATCHING_ENGINE_URL"]);
  const chatUrl = toHttpUrl(env["CHAT_SERVER_URL"]);

  const openAiKey = clean(env["OPENAI_API_KEY"]);
  const geminiKey = clean(env["GEMINI_API_KEY"]);
  const llmProvider: "openai" | "gemini" | null = openAiKey ? "openai" : geminiKey ? "gemini" : null;
  const llmApiKey = openAiKey ?? geminiKey ?? null;
  const llmModel =
    llmProvider === "openai"
      ? clean(env["OPENAI_MODEL"]) ?? "gpt-4o-mini"
      : clean(env["GEMINI_MODEL"]) ?? "gemini-2.0-flash";
  const llmBaseUrl = llmProvider === "openai" ? toHttpUrl(env["OPENAI_BASE_URL"]) : null;
  const llmTimeoutMs = Math.min(toInt(clean(env["LLM_TIMEOUT_MS"]), 3_200, 200), 3_500);

  return {
    host: clean(env["HOST"]) ?? "127.0.0.1",
    port: toInt(clean(env["PORT"]), 8787),
    appUrl,
    allowedOrigins: [...new Set([new URL(appUrl).origin, ...allowedOrigins])],
    sessionDays: toInt(clean(env["SESSION_DAYS"]), 30),
    internalApiKey: clean(env["INTERNAL_API_KEY"]) ?? null,
    google: googleId && googleSecret ? { clientId: googleId, clientSecret: googleSecret } : undefined,
    db: {
      connectionString,
      host,
      port,
      database,
      user,
      password,
      sslMode,
      max: toInt(clean(env["PG_POOL_MAX"]), 10),
      statementTimeoutMs: toInt(clean(env["PG_STATEMENT_TIMEOUT_MS"]), 10_000),
      migrateOnStart: clean(env["MIGRATE_ON_START"]) !== "false",
    },
    matching: {
      url: matchingUrl,
      apiKey: clean(env["MATCHING_ENGINE_API_KEY"]) ?? null,
      timeoutMs: toInt(clean(env["MATCHING_ENGINE_TIMEOUT_MS"]), 5_000, 100),
    },
    chat: {
      url: chatUrl,
      wsUrl: toWsUrl(env["CHAT_WS_URL"], chatUrl),
      apiKey: clean(env["CHAT_SERVER_API_KEY"]) ?? null,
      timeoutMs: toInt(clean(env["CHAT_SERVER_TIMEOUT_MS"]), 5_000, 100),
      proxyMessages: clean(env["CHAT_PROXY_MESSAGES"]) === "true",
    },
    llm: {
      provider: llmProvider,
      apiKey: llmApiKey,
      model: llmModel,
      baseUrl: llmBaseUrl,
      timeoutMs: llmTimeoutMs,
    },
  };
}

/** Builds a `pg.Pool` from `DbConfig`, supporting both `DATABASE_URL` and discrete DB_* fields. */
export function createPool(db: DbConfig): pg.Pool {
  const ssl =
    db.sslMode === "disable"
      ? undefined
      : db.sslMode === "no-verify" || db.sslMode === "require"
        ? { rejectUnauthorized: false }
        : { rejectUnauthorized: true };

  return new pg.Pool({
    ...(db.connectionString
      ? { connectionString: db.connectionString }
      : { host: db.host, port: db.port, database: db.database, user: db.user, password: db.password }),
    ...(ssl ? { ssl } : {}),
    max: db.max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    statement_timeout: db.statementTimeoutMs,
    application_name: "see-api",
  });
}
