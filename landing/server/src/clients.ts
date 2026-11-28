import type { Mode } from "../../shared/validation.ts";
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

export type MatchSpaceProposal = {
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

/**
 * HTTP client for the external Matching Engine VPS.
 * When `MATCHING_ENGINE_URL` is unset, `isConfigured` is false and callers fall back safely.
 */
export function createMatchingClient(cfg: RemoteServiceConfig, http: typeof fetch = fetch) {
  return {
    isConfigured: Boolean(cfg.url),
    url: cfg.url,
    health: () => checkRemoteHealth(cfg, http),
    /** Asks the Matching Engine VPS to match a user (or queue them) and optionally return Space proposals. */
    async requestMatch(user: UserRecord, opts: { mode?: Mode } = {}) {
      return callJson<{ spaces?: MatchSpaceProposal[]; matchedSpaceIds?: string[]; queued?: boolean }>(
        cfg,
        http,
        "/match",
        {
          method: "POST",
          body: {
            user_id: user.id,
            mode: opts.mode ?? null,
            intentions: user.intentions,
            interests: user.interests,
            city: user.city,
            connect_internationally: user.connect_internationally,
            age: user.age,
            is_student: user.is_student,
            university: user.university,
          },
        },
      );
    },
    /** Notifies the Matching Engine VPS when a user leaves a Space so matching state stays in sync. */
    async notifySpaceLeft(spaceId: string, userId: string) {
      if (!cfg.url) return;
      await callJson(cfg, http, "/events/space-left", {
        method: "POST",
        body: { space_id: spaceId, user_id: userId },
      });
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
