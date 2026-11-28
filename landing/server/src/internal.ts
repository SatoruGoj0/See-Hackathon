import { Hono, type Context } from "hono";
import { timingSafeEqual } from "node:crypto";
import { cleanText, isMode, LIMITS, normalizeIntentions, parseLimit, type Mode } from "../../shared/validation.ts";
import type { ChatClient, MatchingClient, MatchSpaceProposal } from "./clients.ts";
import type { Db } from "./db.ts";

async function markProposalMembersInSpace(
  deps: { db: Db; matching?: MatchingClient },
  memberIds: string[],
  mode: Mode,
) {
  if (!deps.matching?.isConfigured || memberIds.length === 0) return;
  const users = await deps.db.getUsersByIds(memberIds);
  await Promise.allSettled(
    users.map((u) => deps.matching!.upsertUser(u, mode, "in_space")),
  );
}

/**
 * Persists Matching Engine Space proposals into Postgres (deduplicating by `external_room_id`
 * and by exact/subset member set) and notifies the Chat VPS for each newly created Space.
 */
export async function persistSpaceProposals(
  deps: { db: Db; chat: ChatClient; matching?: MatchingClient },
  proposals: MatchSpaceProposal[],
) {
  const resultSpaces: any[] = [];
  for (const proposal of proposals) {
    if (!proposal.name || !isMode(proposal.mode) || !Array.isArray(proposal.memberIds)) continue;
    const sortedMemberIds = [...new Set(proposal.memberIds.filter(Boolean))].sort();

    if (proposal.matchingSpaceId) {
      const existingByRoom = await deps.db.getSpaceByExternalRoomId(proposal.matchingSpaceId);
      if (existingByRoom) {
        await markProposalMembersInSpace(deps, sortedMemberIds, proposal.mode);
        resultSpaces.push(existingByRoom);
        continue;
      }
    }

    const existingByMembers = await deps.db.findSpaceByMemberSet(sortedMemberIds, proposal.mode);
    if (existingByMembers) {
      await markProposalMembersInSpace(deps, sortedMemberIds, proposal.mode);
      resultSpaces.push(existingByMembers);
      continue;
    }

    const created = await deps.db.createSpace({
      name: cleanText(proposal.name, 120) || "SEE Space",
      mode: proposal.mode,
      description: cleanText(proposal.description, 500),
      city: cleanText(proposal.city, LIMITS.city) || null,
      memberIds: sortedMemberIds,
      matchScore: proposal.matchScore ?? null,
      matchReasons: proposal.matchReasons ?? [],
      recommendedPartners: proposal.recommendedPartners ?? [],
      externalRoomId: proposal.matchingSpaceId ?? null,
      welcomeMessage: proposal.welcomeMessage ?? null,
    });
    resultSpaces.push(created.space);
    await deps.chat
      .syncSpace({ id: created.space.id, name: created.space.name, mode: created.space.mode }, created.addedMemberIds)
      .catch((err) => {
        console.warn("Chat syncSpace failed:", err instanceof Error ? err.message : err);
      });
  }
  return resultSpaces;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function keysMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function readInternalKey(c: Context): string | null {
  const header = c.req.header("x-internal-key")?.trim();
  if (header) return header;
  const auth = c.req.header("authorization")?.trim();
  if (auth && /^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, "").trim();
  return null;
}

export type InternalDeps = {
  db: Db;
  internalApiKey: string | null;
  matching: MatchingClient;
  chat: ChatClient;
};

/**
 * Service-to-service API routes (`/api/internal/*`) for the Matching Engine VPS and Chat VPS.
 * Requires `INTERNAL_API_KEY` via `x-internal-key` or `Authorization: Bearer <key>`.
 */
export function createInternalRoutes(deps: InternalDeps) {
  const r = new Hono();
  const body = (c: Context) => c.req.json().catch(() => ({})) as Promise<Record<string, unknown>>;

  r.use("*", async (c, next) => {
    if (!deps.internalApiKey) {
      return c.json({ error: "Internal API is disabled: INTERNAL_API_KEY is not configured" }, 503);
    }
    const provided = readInternalKey(c);
    if (!provided || !keysMatch(provided, deps.internalApiKey)) {
      return c.json({ error: "unauthorized" }, 401);
    }
    return next();
  });

  r.get("/health", async (c) => {
    await deps.db.ping();
    const [matching, chat] = await Promise.all([deps.matching.health(), deps.chat.health()]);
    return c.json({ ok: true, db: true, matching, chat });
  });

  r.get("/users/:id", async (c) => {
    const id = c.req.param("id");
    if (!UUID_RE.test(id)) return c.json({ error: "not found" }, 404);
    const user = await deps.db.getUserById(id);
    return user ? c.json({ user }) : c.json({ error: "not found" }, 404);
  });

  r.get("/matching/candidates", async (c) => {
    const mode = c.req.query("mode");
    if (!isMode(mode)) return c.json({ error: "bad mode" }, 400);
    const excludeUserId = c.req.query("exclude_user_id");
    if (excludeUserId && !UUID_RE.test(excludeUserId)) return c.json({ error: "bad exclude_user_id" }, 400);
    const city = c.req.query("city") ?? null;
    const connectInternationally = c.req.query("connect_internationally") === "true";
    const limit = parseLimit(c.req.query("limit"), 100, 500);
    const items = await deps.db.getMatchableCandidates({
      mode,
      excludeUserId: excludeUserId ?? undefined,
      city,
      connectInternationally,
      limit,
    });
    return c.json({ items });
  });

  r.get("/matching/requests", async (c) => {
    const modeRaw = c.req.query("mode");
    if (modeRaw && !isMode(modeRaw)) return c.json({ error: "bad mode" }, 400);
    const limit = parseLimit(c.req.query("limit"), 100, 500);
    const items = await deps.db.listPendingMatchRequests(modeRaw && isMode(modeRaw) ? modeRaw : undefined, limit);
    return c.json({ items });
  });

  r.post("/matching/sync-all", async (c) => {
    if (!deps.matching.isConfigured) {
      return c.json({ error: "Matching Engine is not configured" }, 503);
    }

    const b = await body(c);
    const minGroupSize = typeof b["minGroupSize"] === "number" ? b["minGroupSize"] : undefined;
    const maxGroupSize = typeof b["maxGroupSize"] === "number" ? b["maxGroupSize"] : undefined;

    const users = await deps.db.listOnboardedUsers();
    const syncedUserIds = new Set<string>();
    const createdSpaces: any[] = [];

    for (const intention of ["friendship", "collaboration"] as const satisfies readonly Mode[]) {
      const cohort = users.filter((u) => {
        const ints = normalizeIntentions(u.intentions);
        return ints.length ? ints.includes(intention) : intention === "friendship";
      });
      if (cohort.length === 0) continue;

      const cities = new Map<string, string>();
      for (const user of cohort) {
        const res = await deps.matching.upsertUser(user, intention, "waiting");
        if (res.ok) {
          syncedUserIds.add(user.id);
          const city = user.city || "Tbilisi";
          const key = city.toLowerCase();
          if (!cities.has(key)) cities.set(key, city);
        }
      }

      for (const city of cities.values()) {
        const matchRes = await deps.matching.matchSpaces({
          city,
          intention,
          minGroupSize,
          maxGroupSize,
        });
        if (!matchRes.ok || matchRes.data.spaces.length === 0) continue;
        const persisted = await persistSpaceProposals(
          { db: deps.db, chat: deps.chat, matching: deps.matching },
          matchRes.data.spaces,
        );
        createdSpaces.push(...persisted);
      }
    }

    return c.json({ syncedUsers: syncedUserIds.size, createdSpaces });
  });

  r.get("/spaces/:id", async (c) => {
    const id = c.req.param("id");
    if (!UUID_RE.test(id)) return c.json({ error: "not found" }, 404);
    const data = await deps.db.getSpaceWithMembers(id);
    return data ? c.json(data) : c.json({ error: "not found" }, 404);
  });

  r.post("/spaces", async (c) => {
    const b = await body(c);
    const name = cleanText(b["name"], 120);
    const mode = b["mode"];
    if (!name) return c.json({ error: "Space name is required" }, 400);
    if (!isMode(mode)) return c.json({ error: "Choose friendship or collaboration" }, 400);

    const rawMembers = Array.isArray(b["memberIds"]) ? b["memberIds"] : [];
    const memberIds = rawMembers.filter((id): id is string => typeof id === "string" && UUID_RE.test(id));
    if (memberIds.length !== rawMembers.length || memberIds.length === 0 || memberIds.length > 12) {
      return c.json({ error: "Provide 1 to 12 valid member UUIDs" }, 400);
    }

    const matchScoreRaw = b["matchScore"];
    const matchScore =
      typeof matchScoreRaw === "number" && Number.isInteger(matchScoreRaw) && matchScoreRaw >= 0 && matchScoreRaw <= 100
        ? matchScoreRaw
        : null;

    const maxMembersRaw = b["maxMembers"];
    const maxMembers =
      typeof maxMembersRaw === "number" && Number.isInteger(maxMembersRaw) && maxMembersRaw >= 2 && maxMembersRaw <= 12
        ? maxMembersRaw
        : 6;

    const created = await deps.db.createSpace({
      name,
      mode,
      description: cleanText(b["description"], 500),
      city: cleanText(b["city"], LIMITS.city) || null,
      isDemo: b["isDemo"] === true,
      memberIds,
      matchScore,
      matchReasons: Array.isArray(b["matchReasons"]) ? b["matchReasons"] : [],
      recommendedPartners: Array.isArray(b["recommendedPartners"])
        ? b["recommendedPartners"]
        : Array.isArray(b["recommended_partners"])
          ? b["recommended_partners"]
          : [],
      maxMembers,
      externalRoomId: typeof b["externalRoomId"] === "string" ? b["externalRoomId"].trim() || null : null,
      welcomeMessage: cleanText(b["welcomeMessage"], LIMITS.message) || null,
      postIntros: b["postIntros"] !== false,
    });

    await deps.chat.syncSpace({ id: created.space.id, name: created.space.name, mode }, created.addedMemberIds).catch(() => {});
    return c.json(created, 201);
  });

  r.post("/spaces/:id/members", async (c) => {
    const id = c.req.param("id");
    if (!UUID_RE.test(id)) return c.json({ error: "not found" }, 404);
    const b = await body(c);
    const userId = typeof b["userId"] === "string" ? b["userId"] : "";
    if (!UUID_RE.test(userId)) return c.json({ error: "Valid userId is required" }, 400);

    const result = await deps.db.addMemberToSpace(id, userId, {
      postIntro: b["postIntro"] !== false,
      respectExit: b["respectExit"] !== false,
    });
    if (result.reason === "not_found") return c.json({ error: "not found" }, 404);
    if (!result.added) return c.json(result, 409);

    const space = await deps.db.getSpaceWithMembers(id);
    if (space) {
      await deps.chat.syncSpace({ id: space.space.id, name: space.space.name, mode: space.space.mode }, space.memberIds).catch(() => {});
    }
    return c.json(result, 201);
  });

  r.post("/spaces/:id/messages", async (c) => {
    const id = c.req.param("id");
    if (!UUID_RE.test(id)) return c.json({ error: "not found" }, 404);
    const space = await deps.db.getSpaceWithMembers(id);
    if (!space) return c.json({ error: "not found" }, 404);

    const b = await body(c);
    const text = cleanText(b["body"], LIMITS.message);
    if (!text) return c.json({ error: "Message body is required" }, 400);
    const rawKind = b["kind"];
    const kind: "text" | "guide" | "intro" =
      rawKind === "guide" || rawKind === "intro" ? rawKind : "text";
    const userId = typeof b["userId"] === "string" && UUID_RE.test(b["userId"]) ? b["userId"] : null;

    const message = await deps.db.createMessage({ spaceId: id, userId, kind, body: text });
    return c.json({ message }, 201);
  });

  return r;
}
