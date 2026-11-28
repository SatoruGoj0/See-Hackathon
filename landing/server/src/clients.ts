import { normalizeIntentions, type Mode } from "../../shared/validation.ts";
import type { ChatServiceConfig, RemoteServiceConfig } from "./config.ts";
import type { UserRecord } from "./db.ts";

export type RemoteHealth = {
  configured: boolean;
  reachable: boolean | null;
  status?: number;
  error?: string;
};

export type PartnerVenue = {
  partner_id: string;
  name: string;
  partner_type: "meeting" | "experience";
  city: string;
  district: string;
  tags: string[];
  supported_intentions: Mode[];
  min_group_size: number;
  max_group_size: number;
  price_tier: "budget" | "moderate" | "premium";
  is_pilot_partner: boolean;
  address: string;
};

export type MatchingMemberProfile = {
  user_id: string;
  name: string;
  intention: Mode;
  district?: string | null;
  availability_slots?: string[];
  interests?: string[];
  values?: string[];
  goals?: string[];
  skills_have?: string[];
  skills_need?: string[];
};

export type MatchingSpaceDetail = {
  space_id: string;
  intention: Mode;
  city: string;
  member_ids: string[];
  shared_ground_pct?: number;
  metrics?: Record<string, number>;
  why_together_cards?: Record<string, unknown>[];
  seeguide_context?: { shared_hooks?: string[]; [k: string]: unknown };
  recommended_partners?: PartnerVenue[];
  member_profiles?: MatchingMemberProfile[];
};

export type MatchingSpaceRecord = {
  space_id: string;
  intention: Mode;
  city: string;
  member_ids: string[];
  shared_ground_pct?: number;
  metrics?: Record<string, number>;
  why_together_cards?: Record<string, unknown>[];
  seeguide_context?: {
    suggested_space_title?: string;
    why_together_summary?: string;
    shared_hooks?: string[];
    starter_icebreakers?: string[];
    [k: string]: unknown;
  };
  recommended_partners?: PartnerVenue[];
};

export type MatchSpaceProposal = {
  matchingSpaceId?: string;
  name: string;
  mode: Mode;
  description?: string;
  city?: string | null;
  memberIds: string[];
  matchScore?: number;
  matchReasons?: unknown[];
  recommendedPartners?: PartnerVenue[];
  welcomeMessage?: string;
};

export type FeedbackEventType =
  | "message_sent"
  | "meetup_rsvp"
  | "partner_checkin"
  | "space_rating_positive"
  | "space_rating_negative"
  | "no_show";

async function callJson<T>(
  cfg: RemoteServiceConfig,
  http: typeof fetch,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<{ ok: true; status: number; data: T } | { ok: false; status: number; error: string }> {
  if (!cfg.url) return { ok: false, status: 503, error: "Service not configured" };
  const headers: Record<string, string> = {};
  if (cfg.apiKey) {
    headers["authorization"] = `Bearer ${cfg.apiKey}`;
    headers["x-internal-key"] = cfg.apiKey;
    headers["X-API-Key"] = cfg.apiKey;
  }
  if (init.body !== undefined) headers["content-type"] = "application/json";

  try {
    const res = await http(`${cfg.url}${path}`, {
      method: init.method ?? "GET",
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    const data = (await res.json().catch(() => null)) as T | null;
    if (!res.ok) {
      return { ok: false, status: res.status, error: (data as any)?.error ?? `HTTP ${res.status}` };
    }
    return { ok: true, status: res.status, data: (data ?? {}) as T };
  } catch (error) {
    return { ok: false, status: 502, error: error instanceof Error ? error.message : "Network error" };
  }
}

async function checkRemoteHealth(cfg: RemoteServiceConfig, http: typeof fetch): Promise<RemoteHealth> {
  if (!cfg.url) return { configured: false, reachable: null };
  const res = await callJson(cfg, http, "/health");
  if (res.ok) return { configured: true, reachable: true, status: res.status };
  return { configured: true, reachable: false, status: res.status, error: res.error };
}

const VALID_SEGMENTS = new Set([
  "georgian_student",
  "international_student",
  "entrepreneur_builder",
  "creative_pro",
]);

function clampGroupSize(value: number, min: number, max: number): number {
  const n = Number.isFinite(value) ? Math.trunc(value) : min;
  return Math.min(max, Math.max(min, n));
}

function buildUserUpsertPayload(user: UserRecord, intention: Mode, status: "waiting" | "in_space" | "inactive" = "waiting") {
  const ext = user as UserRecord & {
    name?: string;
    username?: string;
    district?: string;
    languages?: string[];
    segment?: string;
    availability_slots?: string[];
    values?: string[];
    goals?: string[];
    skills_have?: string[];
    skills_need?: string[];
    primary_role?: string;
    social_style?: Record<string, number>;
  };
  const segment =
    ext.segment && VALID_SEGMENTS.has(ext.segment)
      ? ext.segment
      : user.is_student
        ? "georgian_student"
        : "entrepreneur_builder";
  return {
    user_id: user.id,
    name: ext.name || user.display_name || ext.username || user.email || user.id,
    avatar_url: user.avatar_url ?? null,
    intention,
    status,
    city: user.city || "Tbilisi",
    district: ext.district || "Vera",
    languages: Array.isArray(ext.languages) && ext.languages.length ? ext.languages : ["en", "ka"],
    segment,
    open_to_cultural_mix: user.connect_internationally ?? true,
    availability_slots:
      Array.isArray(ext.availability_slots) && ext.availability_slots.length
        ? ext.availability_slots
        : ["weekday_evening", "weekend_afternoon"],
    interests: user.interests ?? [],
    values: Array.isArray(ext.values) ? ext.values : [],
    goals: Array.isArray(ext.goals) ? ext.goals : [],
    skills_have: Array.isArray(ext.skills_have) ? ext.skills_have : [],
    skills_need: Array.isArray(ext.skills_need) ? ext.skills_need : [],
    primary_role: ext.primary_role || "general",
    social_style: ext.social_style ?? { extraversion: 0.5, depth: 0.5, pace: 0.5 },
  };
}

function mapMatchingSpaceProposal(space: MatchingSpaceRecord): MatchSpaceProposal {
  const ctx = space.seeguide_context;
  const summary = typeof ctx?.why_together_summary === "string" ? ctx.why_together_summary.trim() : "";
  const firstIcebreaker =
    Array.isArray(ctx?.starter_icebreakers) && typeof ctx.starter_icebreakers[0] === "string"
      ? ctx.starter_icebreakers[0].trim()
      : "";
  const welcomeMessage = [summary, firstIcebreaker].filter(Boolean).join("\n\n") || undefined;

  return {
    matchingSpaceId: space.space_id,
    name: ctx?.suggested_space_title?.trim() || "SEE Space",
    mode: space.intention,
    description: summary,
    city: space.city,
    memberIds: Array.isArray(space.member_ids) ? space.member_ids : [],
    matchScore: space.shared_ground_pct,
    matchReasons: space.why_together_cards ?? [],
    recommendedPartners: space.recommended_partners ?? [],
    welcomeMessage,
  };
}

/**
 * HTTP client for the external Matching Engine VPS.
 * When `MATCHING_ENGINE_URL` is unset, `isConfigured` is false and callers fall back safely.
 */
export function createMatchingClient(cfg: RemoteServiceConfig, http: typeof fetch = fetch) {
  async function upsertUser(
    user: UserRecord,
    intention: Mode,
    status: "waiting" | "in_space" | "inactive" = "waiting",
  ) {
    if (!cfg.url) return { ok: false as const, status: 503, error: "Service not configured" };
    const res = await callJson(cfg, http, "/api/v1/users", {
      method: "POST",
      body: buildUserUpsertPayload(user, intention, status),
    });
    if (!res.ok) {
      console.warn(
        `Matching Engine POST /api/v1/users failed for user ${user.id} (${intention}, HTTP ${res.status}): ${res.error}`,
      );
    }
    return res;
  }

  async function matchSpaces(opts: {
    city?: string | null;
    intention: Mode;
    minGroupSize?: number;
    maxGroupSize?: number;
  }): Promise<
    | { ok: true; status: number; data: { spaces: MatchSpaceProposal[] } }
    | { ok: false; status: number; error: string }
  > {
    if (!cfg.url) return { ok: false, status: 503, error: "Service not configured" };
    const envMin = Number(process.env["MATCHING_MIN_GROUP_SIZE"] || 4);
    const minSize = clampGroupSize(opts.minGroupSize ?? envMin, 2, 6);
    const maxSize = clampGroupSize(opts.maxGroupSize ?? 6, minSize, 6);

    const matchRes = await callJson<{ spaces?: MatchingSpaceRecord[] }>(
      cfg,
      http,
      "/api/v1/spaces/match",
      {
        method: "POST",
        body: {
          city: opts.city || "Tbilisi",
          intention: opts.intention,
          min_size: minSize,
          max_size: maxSize,
          dry_run: false,
        },
      },
    );
    if (!matchRes.ok) {
      console.warn(
        `Matching Engine POST /api/v1/spaces/match failed (${opts.intention}, HTTP ${matchRes.status}): ${matchRes.error}`,
      );
      return matchRes;
    }

    const spaces = Array.isArray(matchRes.data.spaces) ? matchRes.data.spaces : [];
    return { ok: true, status: matchRes.status, data: { spaces: spaces.map(mapMatchingSpaceProposal) } };
  }

  return {
    isConfigured: Boolean(cfg.url),
    url: cfg.url,
    health: () => checkRemoteHealth(cfg, http),
    upsertUser,
    matchSpaces,
    /** Syncs the user to `/api/v1/users` and runs `/api/v1/spaces/match` for each target intention. */
    async requestMatch(
      user: UserRecord,
      opts: { mode?: Mode; minGroupSize?: number; maxGroupSize?: number } = {},
    ): Promise<
      | { ok: true; status: number; data: { spaces: MatchSpaceProposal[] } }
      | { ok: false; status: number; error: string }
    > {
      if (!cfg.url) return { ok: false, status: 503, error: "Service not configured" };

      const normalized = normalizeIntentions(user.intentions);
      const targetIntentions: Mode[] = opts.mode
        ? [opts.mode]
        : normalized.length
          ? normalized
          : ["friendship"];

      const proposals: MatchSpaceProposal[] = [];
      let anySucceeded = false;
      let lastFailure: { ok: false; status: number; error: string } | null = null;

      for (const intention of targetIntentions) {
        const upsertRes = await upsertUser(user, intention, "waiting");
        if (!upsertRes.ok) {
          lastFailure = upsertRes;
          continue;
        }

        const matchRes = await matchSpaces({
          city: user.city,
          intention,
          minGroupSize: opts.minGroupSize,
          maxGroupSize: opts.maxGroupSize,
        });
        if (!matchRes.ok) {
          lastFailure = matchRes;
          continue;
        }

        anySucceeded = true;
        proposals.push(...matchRes.data.spaces);
      }

      if (!anySucceeded && lastFailure) return lastFailure;
      return { ok: true, status: 200, data: { spaces: proposals } };
    },
    /** Resets the user's Matching Engine status back to `"waiting"` when they leave a Space. */
    async notifySpaceLeft(spaceId: string, userId: string) {
      if (!cfg.url) return;
      const existing = await callJson<Record<string, unknown>>(
        cfg,
        http,
        `/api/v1/users/${encodeURIComponent(userId)}`,
      );
      if (!existing.ok) {
        if (existing.status !== 404) {
          console.warn(
            `Matching Engine GET /api/v1/users/${userId} on leave (${spaceId}) failed (${existing.status}): ${existing.error}`,
          );
        }
        return;
      }

      const u = existing.data;
      const upsertRes = await callJson(cfg, http, "/api/v1/users", {
        method: "POST",
        body: {
          user_id: typeof u["user_id"] === "string" && u["user_id"] ? u["user_id"] : userId,
          name: typeof u["name"] === "string" && u["name"] ? u["name"] : userId,
          avatar_url: (u["avatar_url"] as string | null | undefined) ?? null,
          intention: u["intention"] === "collaboration" ? "collaboration" : "friendship",
          status: "waiting",
          city: typeof u["city"] === "string" && u["city"] ? u["city"] : "Tbilisi",
          district: typeof u["district"] === "string" && u["district"] ? u["district"] : "Vera",
          languages: Array.isArray(u["languages"]) && u["languages"].length ? u["languages"] : ["en", "ka"],
          segment:
            typeof u["segment"] === "string" && VALID_SEGMENTS.has(u["segment"])
              ? u["segment"]
              : "entrepreneur_builder",
          open_to_cultural_mix:
            typeof u["open_to_cultural_mix"] === "boolean" ? u["open_to_cultural_mix"] : true,
          availability_slots: Array.isArray(u["availability_slots"])
            ? u["availability_slots"]
            : ["weekday_evening", "weekend_afternoon"],
          interests: Array.isArray(u["interests"]) ? u["interests"] : [],
          values: Array.isArray(u["values"]) ? u["values"] : [],
          goals: Array.isArray(u["goals"]) ? u["goals"] : [],
          skills_have: Array.isArray(u["skills_have"]) ? u["skills_have"] : [],
          skills_need: Array.isArray(u["skills_need"]) ? u["skills_need"] : [],
          primary_role: typeof u["primary_role"] === "string" && u["primary_role"] ? u["primary_role"] : "general",
          social_style:
            u["social_style"] && typeof u["social_style"] === "object"
              ? u["social_style"]
              : { extraversion: 0.5, depth: 0.5, pace: 0.5 },
        },
      });
      if (!upsertRes.ok) {
        console.warn(
          `Matching Engine POST /api/v1/users (reset to waiting on leave ${spaceId}) failed (${upsertRes.status}): ${upsertRes.error}`,
        );
      }
    },
    /** Fetches partner venues from Matching Engine (`GET /api/v1/partners`). */
    async getPartners(city?: string | null): Promise<PartnerVenue[]> {
      if (!cfg.url) return [];
      const qs = city ? `?city=${encodeURIComponent(city)}` : "";
      const res = await callJson<PartnerVenue[]>(cfg, http, `/api/v1/partners${qs}`);
      if (!res.ok || !Array.isArray(res.data)) return [];
      return res.data;
    },
    /** Fetches Space detail (including `recommended_partners`, `seeguide_context`, `member_profiles`) from Matching Engine. */
    async getSpaceDetail(spaceId: string): Promise<MatchingSpaceDetail | null> {
      if (!cfg.url) return null;
      const res = await callJson<MatchingSpaceDetail>(
        cfg,
        http,
        `/api/v1/spaces/${encodeURIComponent(spaceId)}`,
      );
      return res.ok ? res.data : null;
    },
    /**
     * Sends a Stage-5 feedback signal to `${MATCHING_ENGINE_URL}/api/v1/feedback`.
     * Never throws; logs a warning if the Matching Engine fails or times out.
     */
    async sendFeedback(payload: {
      user_id: string;
      space_id: string;
      event_type: FeedbackEventType;
      rating_note?: string | null;
    }) {
      if (!cfg.url) return false;
      const res = await callJson(cfg, http, "/api/v1/feedback", {
        method: "POST",
        body: {
          user_id: payload.user_id,
          space_id: payload.space_id,
          event_type: payload.event_type,
          rating_note: payload.rating_note ?? null,
        },
      });
      if (!res.ok) {
        console.warn(`Matching Engine feedback (${payload.event_type}) failed: ${res.error}`);
        return false;
      }
      return true;
    },
  };
}

/**
 * HTTP/WS client for the external Chat VPS.
 * When `CHAT_SERVER_URL` is unset, `isConfigured` is false and chat runs directly on the local DB.
 */
export function createChatClient(cfg: ChatServiceConfig, http: typeof fetch = fetch) {
  return {
    isConfigured: Boolean(cfg.url),
    url: cfg.url,
    wsUrl: cfg.wsUrl,
    proxyMessages: cfg.proxyMessages,
    health: () => checkRemoteHealth(cfg, http),
    /** Notifies the Chat VPS when a Space is created or members change. */
    async syncSpace(space: { id: string; name: string; mode: Mode }, memberIds: string[]) {
      if (!cfg.url) return null;
      return callJson<{ room_id?: string }>(cfg, http, "/rooms/sync", {
        method: "POST",
        body: { space_id: space.id, name: space.name, mode: space.mode, member_ids: memberIds },
      });
    },
    async notifyMemberLeft(spaceId: string, userId: string) {
      if (!cfg.url) return;
      await callJson(cfg, http, `/rooms/${encodeURIComponent(spaceId)}/members/remove`, {
        method: "POST",
        body: { user_id: userId },
      });
    },
    async publishMessage(
      spaceId: string,
      message: { id: string; user_id: string | null; kind: string; body: string; meetup_id?: string | null; created_at: string; cursor: string },
    ) {
      if (!cfg.url) return null;
      return callJson(cfg, http, `/rooms/${encodeURIComponent(spaceId)}/messages`, {
        method: "POST",
        body: message,
      });
    },
    async fetchMessages(spaceId: string, query: { userId: string; before?: string | null; after?: string | null; limit: number }) {
      if (!cfg.url) return null;
      const params = new URLSearchParams({ user_id: query.userId, limit: String(query.limit) });
      if (query.before) params.set("before", query.before);
      if (query.after) params.set("after", query.after);
      return callJson<{ items: unknown[]; authors?: unknown[]; hasMore: boolean }>(
        cfg,
        http,
        `/rooms/${encodeURIComponent(spaceId)}/messages?${params}`,
      );
    },
  };
}

export type MatchingClient = ReturnType<typeof createMatchingClient>;
export type ChatClient = ReturnType<typeof createChatClient>;
