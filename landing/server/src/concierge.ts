import { cleanText, type Mode, type TranslateLang } from "../../shared/validation.ts";
import type { MatchingMemberProfile, MatchingSpaceDetail, PartnerVenue } from "./clients.ts";
import type { LlmConfig } from "./config.ts";
import type { UserRecord } from "./db.ts";

export type TbilisiEventRecord = {
  event_id: string;
  title: string;
  partner_id: string;
  venue_name: string;
  venue_address: string;
  district: string;
  city: string;
  intention: Mode;
  tags: string[];
  activity_hint: string;
  starts_at: string;
  max_seats: number;
};

export type MeetupSuggestion = {
  suggestion_type: "venue" | "event";
  partner_id: string;
  event_id: string | null;
  title: string;
  intention: Mode;
  city: string;
  venue_name: string;
  venue_address: string;
  district: string;
  suggested_starts_at: string;
  max_seats: number;
  why_it_fits: string;
  suggested_activity: string;
  source: "ai" | "smart_fallback";
};

export type FeedRecommendation = {
  id: string;
  kind: "join_table" | "host_event";
  meetup_id: string | null;
  event_id: string | null;
  partner_id: string | null;
  title: string;
  intention: Mode;
  city: string;
  district: string | null;
  venue_name: string;
  venue_address: string | null;
  starts_at: string;
  max_seats: number;
  attendee_count?: number;
  seats_left?: number;
  why_it_fits: string;
  suggested_activity: string;
};

const TBILISI_OFFSET_MS = 4 * 60 * 60 * 1000; // Asia/Tbilisi (UTC+4, no DST)

/** Converts an availability slot label (e.g. `weekday_evening`, `weekend_afternoon`) into the next Tbilisi timestamp. */
export function slotToUpcomingIso(slot: string, now = new Date(), minDayOffset = 0): string {
  const s = slot.trim().toLowerCase();
  const isWeekend = s.includes("weekend") || s.includes("sat") || s.includes("sun");
  const wantSat = s.includes("sat");
  const wantSun = s.includes("sun");
  const hour = s.includes("morning") ? 11 : s.includes("afternoon") ? 15 : 19;

  // Compute current Tbilisi calendar day in UTC-shifted coordinates.
  const tbilisiNow = new Date(now.getTime() + TBILISI_OFFSET_MS);
  for (let d = Math.max(0, minDayOffset); d <= 14; d++) {
    const candidate = new Date(
      Date.UTC(
        tbilisiNow.getUTCFullYear(),
        tbilisiNow.getUTCMonth(),
        tbilisiNow.getUTCDate() + d,
        hour,
        0,
        0,
      ) - TBILISI_OFFSET_MS,
    );
    if (candidate.getTime() <= now.getTime() + 60 * 60 * 1000) continue;

    const tbilisiDay = new Date(candidate.getTime() + TBILISI_OFFSET_MS).getUTCDay(); // 0=Sun..6=Sat
    const dayIsWeekend = tbilisiDay === 0 || tbilisiDay === 6;
    if (wantSat && tbilisiDay !== 6) continue;
    if (wantSun && tbilisiDay !== 0) continue;
    if (!wantSat && !wantSun) {
      if (isWeekend && !dayIsWeekend) continue;
      if (!isWeekend && s.includes("weekday") && dayIsWeekend) continue;
    }
    return candidate.toISOString();
  }
  return new Date(now.getTime() + 48 * 60 * 60 * 1000).toISOString();
}

/** Computes the top overlapping availability slots across Space members and turns them into 2-3 upcoming Tbilisi slots. */
export function computeOverlappingTimeSlots(
  memberProfiles: MatchingMemberProfile[] = [],
  now = new Date(),
): { slot: string; starts_at: string }[] {
  const counts = new Map<string, number>();
  for (const m of memberProfiles) {
    for (const raw of m.availability_slots ?? []) {
      const key = raw.trim().toLowerCase();
      if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }

  const ranked = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([slot]) => slot);

  const chosenSlots = ranked.length ? ranked.slice(0, 3) : ["weekday_evening", "weekend_afternoon", "weekend_evening"];
  const usedTimestamps = new Set<string>();
  const out: { slot: string; starts_at: string }[] = [];

  chosenSlots.forEach((slot, idx) => {
    let iso = slotToUpcomingIso(slot, now, idx);
    while (usedTimestamps.has(iso)) {
      iso = new Date(Date.parse(iso) + 24 * 60 * 60 * 1000).toISOString();
    }
    usedTimestamps.add(iso);
    out.push({ slot, starts_at: iso });
  });

  return out;
}

function extractContextTerms(
  spaceDetail: MatchingSpaceDetail | null,
  members: UserRecord[],
): { hooks: string[]; districts: string[] } {
  const hooks = new Set<string>();
  const districts = new Set<string>();

  for (const h of spaceDetail?.seeguide_context?.shared_hooks ?? []) {
    if (typeof h === "string" && h.trim()) hooks.add(h.trim());
  }
  for (const card of spaceDetail?.why_together_cards ?? []) {
    for (const key of ["title", "label", "summary", "detail", "reason"] as const) {
      const val = card[key];
      if (typeof val === "string" && val.trim()) hooks.add(val.trim());
    }
  }
  for (const mp of spaceDetail?.member_profiles ?? []) {
    if (mp.district?.trim()) districts.add(mp.district.trim());
    for (const t of [...(mp.interests ?? []), ...(mp.goals ?? []), ...(mp.skills_have ?? [])]) {
      if (t.trim()) hooks.add(t.trim());
    }
  }
  for (const u of members) {
    for (const t of u.interests) {
      if (t.trim()) hooks.add(t.trim());
    }
  }
  return { hooks: [...hooks].slice(0, 12), districts: [...districts] };
}

function overlapScore(tags: string[], district: string, terms: string[], districts: string[]): number {
  const lowerTerms = terms.map((t) => t.toLowerCase());
  let score = 0;
  for (const tag of tags) {
    const lt = tag.toLowerCase();
    if (lowerTerms.some((term) => term.includes(lt) || lt.includes(term))) score += 3;
  }
  if (districts.some((d) => d.toLowerCase() === district.toLowerCase())) score += 2;
  return score;
}

function buildFallbackSuggestions(params: {
  intention: Mode;
  partners: PartnerVenue[];
  events: TbilisiEventRecord[];
  slots: { slot: string; starts_at: string }[];
  hooks: string[];
  districts: string[];
}): MeetupSuggestion[] {
  const { intention, partners, events, slots, hooks, districts } = params;

  const scoredEvents = events
    .map((e) => ({ e, score: overlapScore(e.tags, e.district, hooks, districts) }))
    .sort((a, b) => b.score - a.score);

  const scoredPartners = partners
    .map((p) => ({ p, score: overlapScore(p.tags ?? [], p.district, hooks, districts) }))
    .sort((a, b) => b.score - a.score);

  const hookText = hooks.length ? hooks.slice(0, 2).join(" & ") : intention === "collaboration" ? "building projects" : "shared hobbies";
  const districtNote = districts.length ? ` near ${districts[0]}` : " in Tbilisi";

  const out: MeetupSuggestion[] = [];
  const usedKeys = new Set<string>();

  if (scoredEvents[0]) {
    const ev = scoredEvents[0].e;
    usedKeys.add(`event:${ev.event_id}`);
    const slotIso = Date.parse(ev.starts_at) > Date.now() ? ev.starts_at : (slots[0]?.starts_at ?? ev.starts_at);
    out.push({
      suggestion_type: "event",
      partner_id: ev.partner_id,
      event_id: ev.event_id,
      title: ev.title,
      intention: ev.intention,
      city: ev.city,
      venue_name: ev.venue_name,
      venue_address: ev.venue_address,
      district: ev.district,
      suggested_starts_at: slotIso,
      max_seats: ev.max_seats,
      why_it_fits: `Matches your group's shared focus on ${hookText} at ${ev.venue_name} in ${ev.district}.`,
      suggested_activity: ev.activity_hint || `Join the ${ev.title} session together`,
      source: "smart_fallback",
    });
  }

  for (const { p } of scoredPartners) {
    if (out.length >= 3) break;
    if (usedKeys.has(`partner:${p.partner_id}`)) continue;
    usedKeys.add(`partner:${p.partner_id}`);
    const slot = slots[out.length % slots.length]!;
    const activity =
      intention === "collaboration"
        ? "45-min founder sprint + coffee"
        : p.partner_type === "experience"
          ? `Group ${p.tags[0] ?? "experience"} session`
          : "Casual coffee & icebreaker table";
    out.push({
      suggestion_type: "venue",
      partner_id: p.partner_id,
      event_id: null,
      title: intention === "collaboration" ? `${p.name} Builders Meetup` : `${p.name} Coffee Circle`,
      intention,
      city: p.city || "Tbilisi",
      venue_name: p.name,
      venue_address: p.address,
      district: p.district,
      suggested_starts_at: slot.starts_at,
      max_seats: Math.min(6, Math.max(4, p.max_group_size || 6)),
      why_it_fits: `Great fit for ${hookText}${districtNote} — ${p.name} (${p.district}) is set up for ${p.min_group_size || 4}–${p.max_group_size || 6} person groups.`,
      suggested_activity: activity,
      source: "smart_fallback",
    });
  }

  for (const { e: ev } of scoredEvents.slice(1)) {
    if (out.length >= 3) break;
    if (usedKeys.has(`event:${ev.event_id}`)) continue;
    usedKeys.add(`event:${ev.event_id}`);
    const slotIso = Date.parse(ev.starts_at) > Date.now() ? ev.starts_at : (slots[out.length % slots.length]?.starts_at ?? ev.starts_at);
    out.push({
      suggestion_type: "event",
      partner_id: ev.partner_id,
      event_id: ev.event_id,
      title: ev.title,
      intention: ev.intention,
      city: ev.city,
      venue_name: ev.venue_name,
      venue_address: ev.venue_address,
      district: ev.district,
      suggested_starts_at: slotIso,
      max_seats: ev.max_seats,
      why_it_fits: `Curated Tbilisi event in ${ev.district} aligned with your group's ${hookText} interests.`,
      suggested_activity: ev.activity_hint || `Attend ${ev.title} together`,
      source: "smart_fallback",
    });
  }

  return out.slice(0, 3);
}

const TRANSLATE_LANG_NAME: Record<TranslateLang, string> = {
  en: "English",
  ka: "Georgian",
  ru: "Russian",
};

/** Returns true when all alphabetic letters in `text` are ASCII Latin letters (or there are no letters). */
export function isLikelyEnglishAscii(text: string): boolean {
  for (const ch of text) {
    if (/\p{L}/u.test(ch) && !/[A-Za-z]/.test(ch)) {
      return false;
    }
  }
  return true;
}

function normalizeLangCode(raw: unknown): string {
  if (typeof raw !== "string") return "unknown";
  const v = raw.trim().toLowerCase();
  if (!v) return "unknown";
  if (v === "english" || v.startsWith("en-") || v.startsWith("en_")) return "en";
  if (v === "georgian" || v === "ქართული" || v.startsWith("ka-") || v.startsWith("ka_")) return "ka";
  if (v === "russian" || v === "русский" || v.startsWith("ru-") || v.startsWith("ru_")) return "ru";
  return v.slice(0, 8);
}

function parseJsonText(rawText: string): unknown {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  return JSON.parse(cleaned);
}

async function callLlmJson(
  llm: LlmConfig,
  http: typeof fetch,
  systemPrompt: string,
  userPayload: unknown,
  maxTimeoutMs = 3_500,
): Promise<unknown> {
  if (!llm.provider || !llm.apiKey) throw new Error("LLM not configured");
  const timeout = Math.min(llm.timeoutMs, maxTimeoutMs);

  if (llm.provider === "openai") {
    const base = llm.baseUrl ?? "https://api.openai.com/v1";
    const res = await http(`${base}/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${llm.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: llm.model,
        temperature: 0.4,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: JSON.stringify(userPayload) },
        ],
      }),
      signal: AbortSignal.timeout(timeout),
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new Error(`OpenAI HTTP ${res.status}${errBody ? `: ${errBody.slice(0, 200)}` : ""}`);
    }
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const text = data.choices?.[0]?.message?.content;
    if (!text) throw new Error("Empty OpenAI response");
    return parseJsonText(text);
  }

  // Gemini REST generateContent (falls back once to gemini-2.5-flash if a legacy 2.0 model returns 404)
  const callGemini = async (model: string) => {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(llm.apiKey!)}`;
    return http(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: `${systemPrompt}\n\nInput JSON:\n${JSON.stringify(userPayload)}` }] }],
        generationConfig: {
          temperature: 0.4,
          responseMimeType: "application/json",
        },
      }),
      signal: AbortSignal.timeout(timeout),
    });
  };

  let res = await callGemini(llm.model);
  if (res.status === 404 && llm.model !== "gemini-2.5-flash") {
    res = await callGemini("gemini-2.5-flash");
  }
  if (!res.ok) {
    const errBody = await res.text().catch(() => "");
    throw new Error(`Gemini HTTP ${res.status}${errBody ? `: ${errBody.slice(0, 200)}` : ""}`);
  }
  const data = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error("Empty Gemini response");
  return parseJsonText(text);
}

/**
 * Validates raw LLM suggestions strictly against the grounded partner and event maps so the AI
 * can never invent unverified places, addresses, or events.
 */
export function validateGroundedSuggestions(
  raw: unknown,
  partnerMap: Map<string, PartnerVenue>,
  eventMap: Map<string, TbilisiEventRecord>,
  fallbackIntention: Mode,
  slots: { slot: string; starts_at: string }[],
): MeetupSuggestion[] {
  const list = Array.isArray((raw as any)?.suggestions) ? ((raw as any).suggestions as Record<string, unknown>[]) : [];
  const validated: MeetupSuggestion[] = [];
  const seenIds = new Set<string>();

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const type = item["suggestion_type"];
    const eventId = typeof item["event_id"] === "string" ? item["event_id"].trim() : "";
    const partnerId = typeof item["partner_id"] === "string" ? item["partner_id"].trim() : "";
    const rawWhen = typeof item["suggested_starts_at"] === "string" ? item["suggested_starts_at"] : "";
    const parsedWhen = Date.parse(rawWhen);
    const fallbackSlot = slots[validated.length % slots.length]?.starts_at ?? new Date(Date.now() + 86_400_000).toISOString();

    if (type === "event" && eventId && eventMap.has(eventId) && !seenIds.has(`event:${eventId}`)) {
      const ev = eventMap.get(eventId)!;
      seenIds.add(`event:${eventId}`);
      validated.push({
        suggestion_type: "event",
        partner_id: ev.partner_id,
        event_id: ev.event_id,
        title: cleanText(item["title"], 120) || ev.title,
        intention: ev.intention,
        city: ev.city,
        venue_name: ev.venue_name,
        venue_address: ev.venue_address,
        district: ev.district,
        suggested_starts_at: !Number.isNaN(parsedWhen) && parsedWhen > Date.now() ? new Date(parsedWhen).toISOString() : ev.starts_at,
        max_seats: ev.max_seats,
        why_it_fits: cleanText(item["why_it_fits"], 280) || `Matches your group's shared interests at ${ev.venue_name}.`,
        suggested_activity: cleanText(item["suggested_activity"], 140) || ev.activity_hint || `Attend ${ev.title}`,
        source: "ai",
      });
      continue;
    }

    if (type === "venue" && partnerId && partnerMap.has(partnerId) && !seenIds.has(`partner:${partnerId}`)) {
      const p = partnerMap.get(partnerId)!;
      seenIds.add(`partner:${partnerId}`);
      validated.push({
        suggestion_type: "venue",
        partner_id: p.partner_id,
        event_id: null,
        title: cleanText(item["title"], 120) || `${p.name} Meetup`,
        intention: p.supported_intentions.includes(fallbackIntention) ? fallbackIntention : (p.supported_intentions[0] ?? fallbackIntention),
        city: p.city || "Tbilisi",
        venue_name: p.name,
        venue_address: p.address,
        district: p.district,
        suggested_starts_at: !Number.isNaN(parsedWhen) && parsedWhen > Date.now() ? new Date(parsedWhen).toISOString() : fallbackSlot,
        max_seats: Math.min(6, Math.max(4, p.max_group_size || 6)),
        why_it_fits: cleanText(item["why_it_fits"], 280) || `${p.name} in ${p.district} fits your group size and vibe.`,
        suggested_activity: cleanText(item["suggested_activity"], 140) || "Coffee & conversation",
        source: "ai",
      });
    }
  }

  return validated.slice(0, 3);
}

/** Creates the SEE Guide AI Venue & Event Concierge service. */
export function createConcierge(llm: LlmConfig, http: typeof fetch = fetch) {
  async function suggestSpaceMeetups(input: {
    space: { id: string; name: string; mode: Mode; city?: string | null; match_score?: number | null; recommended_partners?: PartnerVenue[] };
    spaceDetail: MatchingSpaceDetail | null;
    cityPartners: PartnerVenue[];
    tbilisiEvents: TbilisiEventRecord[];
    members: UserRecord[];
    /** Ideas already shown ("event:<id>" or "partner:<id>"), skipped so a refresh brings new ones. */
    exclude?: string[];
  }) {
    const intention = input.spaceDetail?.intention ?? input.space.mode;
    const { hooks, districts } = extractContextTerms(input.spaceDetail, input.members);
    const slots = computeOverlappingTimeSlots(input.spaceDetail?.member_profiles ?? []);

    // Ground partner venues from Matching Engine Space detail, Matching Engine /partners, local Space,
    // and verified B2B venues backing `tbilisi_events`.
    const partnerMap = new Map<string, PartnerVenue>();
    const candidatePartners = [
      ...(input.spaceDetail?.recommended_partners ?? []),
      ...(Array.isArray(input.space.recommended_partners) ? input.space.recommended_partners : []),
      ...input.cityPartners.filter((p) => !p.supported_intentions?.length || p.supported_intentions.includes(intention)),
    ];
    for (const p of candidatePartners) {
      if (p?.partner_id && p?.name && !partnerMap.has(p.partner_id)) {
        partnerMap.set(p.partner_id, p);
      }
    }
    for (const ev of input.tbilisiEvents) {
      if (!partnerMap.has(ev.partner_id)) {
        partnerMap.set(ev.partner_id, {
          partner_id: ev.partner_id,
          name: ev.venue_name,
          partner_type: "meeting",
          city: ev.city,
          district: ev.district,
          tags: ev.tags,
          supported_intentions: [ev.intention],
          min_group_size: 4,
          max_group_size: ev.max_seats,
          price_tier: "moderate",
          is_pilot_partner: true,
          address: ev.venue_address,
        });
      }
    }

    const eventMap = new Map<string, TbilisiEventRecord>();
    const intentionEvents = input.tbilisiEvents.filter((e) => e.intention === intention);
    for (const ev of intentionEvents.length ? intentionEvents : input.tbilisiEvents) {
      eventMap.set(ev.event_id, ev);
    }

    // Skip ideas already shown. When every option has been shown, start over from the best ones.
    const skip = new Set(input.exclude ?? []);
    if (skip.size) {
      const freshPartners = [...partnerMap.keys()].filter((id) => !skip.has(`partner:${id}`));
      const freshEvents = [...eventMap.keys()].filter((id) => !skip.has(`event:${id}`));
      if (freshPartners.length + freshEvents.length > 0) {
        for (const id of [...partnerMap.keys()]) if (skip.has(`partner:${id}`)) partnerMap.delete(id);
        for (const id of [...eventMap.keys()]) if (skip.has(`event:${id}`)) eventMap.delete(id);
      }
    }

    const fallbackSuggestions = buildFallbackSuggestions({
      intention,
      partners: [...partnerMap.values()],
      events: [...eventMap.values()],
      slots,
      hooks,
      districts,
    });

    let suggestions = fallbackSuggestions;

    if (llm.provider && llm.apiKey && (partnerMap.size > 0 || eventMap.size > 0)) {
      const systemPrompt =
        "You are SEE Guide, a friendly Tbilisi meetup concierge for 4-6 person micro-groups. " +
        "Select ONLY 2 or 3 options from the provided verified partners and events. NEVER invent a venue, address, or event ID. " +
        'Return strict JSON: {"suggestions":[{"suggestion_type":"venue"|"event","partner_id":"...","event_id":"..."|null,"title":"...","venue_name":"...","venue_address":"...","district":"...","suggested_starts_at":"ISO-8601","why_it_fits":"1-2 sentences referencing shared hooks/districts","suggested_activity":"short activity"}]}.';

      const payload = {
        space_name: input.space.name,
        intention,
        shared_ground_pct: input.spaceDetail?.shared_ground_pct ?? input.space.match_score ?? null,
        shared_hooks: hooks,
        member_districts: districts,
        suggested_time_slots: slots,
        verified_partners: [...partnerMap.values()].slice(0, 8),
        verified_tbilisi_events: [...eventMap.values()].slice(0, 8),
      };

      try {
        const llmRaw = await callLlmJson(llm, http, systemPrompt, payload);
        const grounded = validateGroundedSuggestions(llmRaw, partnerMap, eventMap, intention, slots);
        if (grounded.length >= 2) {
          suggestions = grounded;
        } else if (grounded.length === 1) {
          const used = new Set(grounded.map((g) => g.event_id ?? g.partner_id));
          const extra = fallbackSuggestions.filter((f) => !used.has(f.event_id ?? f.partner_id));
          suggestions = [...grounded, ...extra].slice(0, 3);
        }
      } catch (err) {
        console.warn("SEE Guide LLM synthesis failed, using smart_fallback:", err instanceof Error ? err.message : err);
      }
    }

    return {
      suggestions,
      context: {
        intention,
        shared_ground_pct: input.spaceDetail?.shared_ground_pct ?? input.space.match_score ?? null,
        shared_hooks: hooks,
        suggested_slots: slots,
      },
    };
  }

  function recommendForUser(input: {
    user: UserRecord;
    intentionFilter?: Mode | null;
    openMeetups: any[];
    tbilisiEvents: TbilisiEventRecord[];
  }): FeedRecommendation[] {
    const allowedModes = input.intentionFilter
      ? [input.intentionFilter]
      : input.user.intentions.length
        ? input.user.intentions
        : (["friendship", "collaboration"] as Mode[]);

    const interests = input.user.interests;
    const out: FeedRecommendation[] = [];

    // 1. Prefer an open 4-6 person Feed meetup with seats available matching user's intention & interests.
    const joinable = input.openMeetups
      .filter((m) => allowedModes.includes(m.intention) && Number(m.seats_left) > 0 && m.my_rsvp !== "going" && m.my_rsvp !== "checked_in")
      .map((m) => ({
        m,
        score: overlapScore([m.title, m.description ?? "", m.venue_name], m.district ?? "", interests, []),
      }))
      .sort((a, b) => b.score - a.score);

    if (joinable[0]) {
      const m = joinable[0].m;
      out.push({
        id: `join:${m.id}`,
        kind: "join_table",
        meetup_id: m.id,
        event_id: null,
        partner_id: m.partner_id ?? null,
        title: m.title,
        intention: m.intention,
        city: m.city,
        district: m.district ?? null,
        venue_name: m.venue_name,
        venue_address: m.venue_address ?? null,
        starts_at: m.starts_at,
        max_seats: m.max_seats,
        attendee_count: m.attendee_count,
        seats_left: m.seats_left,
        why_it_fits: interests.length
          ? `Open ${m.max_seats}-seat table in ${m.district ?? m.city} matching your ${m.intention} vibe (${interests.slice(0, 2).join(", ")}).`
          : `Open ${m.max_seats}-seat table in ${m.district ?? m.city} with ${m.seats_left} seat${m.seats_left === 1 ? "" : "s"} left.`,
        suggested_activity: m.description || `Join ${m.attendee_count} others at ${m.venue_name}`,
      });
    }

    // 2. Fill up to 2 recommendations with grounded Tbilisi events matching user's interests & intentions.
    const rankedEvents = input.tbilisiEvents
      .filter((e) => allowedModes.includes(e.intention))
      .map((e) => ({ e, score: overlapScore(e.tags, e.district, interests, []) }))
      .sort((a, b) => b.score - a.score);

    for (const { e } of rankedEvents) {
      if (out.length >= 2) break;
      if (out.some((x) => x.venue_name === e.venue_name && x.title === e.title)) continue;
      out.push({
        id: `event:${e.event_id}`,
        kind: "host_event",
        meetup_id: null,
        event_id: e.event_id,
        partner_id: e.partner_id,
        title: e.title,
        intention: e.intention,
        city: e.city,
        district: e.district,
        venue_name: e.venue_name,
        venue_address: e.venue_address,
        starts_at: e.starts_at,
        max_seats: e.max_seats,
        why_it_fits: interests.length
          ? `Curated ${e.district} spot matching your interests in ${interests.slice(0, 2).join(" & ")}.`
          : `Popular Tbilisi ${e.intention} spot in ${e.district} for a 4–${e.max_seats} person table.`,
        suggested_activity: e.activity_hint || `Host a ${e.max_seats}-person table at ${e.venue_name}`,
      });
    }

    return out;
  }

  async function translateText(input: { text: string; targetLang: TranslateLang }): Promise<{
    translatedText: string;
    sourceLang: string;
    alreadyInTargetLang: boolean;
  }> {
    if (!llm.provider || !llm.apiKey) {
      throw new Error("Translation LLM is not configured");
    }

    const systemPrompt =
      `You are a precise chat translator for SEE in Tbilisi. ` +
      `Detect the source language ISO 639-1 code (e.g. "en", "ka", "ru") of the user's message, ` +
      `and translate the message naturally into ${TRANSLATE_LANG_NAME[input.targetLang]} ("${input.targetLang}"). ` +
      `Preserve tone, emojis, line breaks, and proper names/places. ` +
      `If the text is already in "${input.targetLang}", set sourceLang to "${input.targetLang}" and return the original text unchanged. ` +
      `Return strict JSON: {"sourceLang": string, "translatedText": string}.`;

    const raw = (await callLlmJson(
      llm,
      http,
      systemPrompt,
      { text: input.text, targetLang: input.targetLang },
      4_000,
    )) as { sourceLang?: unknown; translatedText?: unknown } | null;

    const sourceLang = normalizeLangCode(raw?.sourceLang);
    const translatedText = typeof raw?.translatedText === "string" ? raw.translatedText.trim() : "";

    if (sourceLang === input.targetLang) {
      return {
        translatedText: input.text,
        sourceLang: input.targetLang,
        alreadyInTargetLang: true,
      };
    }
    if (!translatedText) {
      throw new Error("Empty translation response");
    }
    return {
      translatedText,
      sourceLang,
      alreadyInTargetLang: false,
    };
  }

  return { suggestSpaceMeetups, recommendForUser, translateText };
}
