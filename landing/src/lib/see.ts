import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import type { NotificationSettings } from "../../shared/validation";
import { MODES as SHARED_MODES, type FeedScope, type Mode } from "../../shared/validation";
import { api } from "./api";

export type { FeedScope, Mode };
export const MODES: Mode[] = [...SHARED_MODES];
export const MODE_LABEL: Record<Mode, string> = { friendship: "Friendship", collaboration: "Collaboration" };

export const FEED_SCOPES: FeedScope[] = ["in", "out"];
export const FEED_SCOPE_LABEL: Record<FeedScope, string> = { in: "In network", out: "Out network" };

export type Author = { id: string; name: string; initials: string; avatarUrl: string | null; hue: number; isDemo: boolean };
/** Author as the API returns it, alongside the content that references it. is_persona marks sample members of the test account. */
export type AuthorRow = { id: string; name: string; initials: string | null; avatar_url: string | null; hue: number; is_persona: boolean };
export type Authors = Record<string, Author>;

export function initialsOf(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}

export const GUIDE_AUTHOR: Author = { id: "seeguide", name: "SEE Guide", initials: "SG", avatarUrl: null, hue: 182, isDemo: true };

export function toAuthors(rows: AuthorRow[] | undefined, into: Authors = {}): Authors {
  for (const r of rows ?? []) {
    const name = r.name || "SEE member";
    into[r.id] = { id: r.id, name, initials: r.initials || initialsOf(name), avatarUrl: r.avatar_url, hue: r.hue, isDemo: r.is_persona };
  }
  return into;
}

export type Me = {
  id: string; email: string | null; display_name: string; avatar_url: string | null; bio: string | null;
  birth_date: string | null; is_student: boolean | null; university: string | null; intentions: Mode[]; interests: string[]; onboarded: boolean;
  city: string | null; connect_internationally: boolean; space_tour_done: boolean; has_password: boolean; has_google: boolean; email_verified: boolean;
} & NotificationSettings;
export type Comment = { id: string; user_id: string; body: string; created_at: string };
export type Post = { id: string; mode: Mode; user_id: string; tag: string; body: string; created_at: string; cursor: string; like_count: number; liked: boolean; comments: Comment[] };
export type Space = {
  id: string;
  name: string;
  mode: Mode;
  description: string;
  is_demo: boolean;
  city?: string | null;
  recommended_partners?: PartnerVenue[];
  member_count?: number;
  /** "meetup": the chat of an open feed meetup, for the people going. */
  kind?: "group" | "meetup";
};
/** user_id is null for messages from SEE Guide. */
export type Message = {
  id: string;
  space_id: string;
  user_id: string | null;
  kind: "text" | "guide" | "intro" | "meetup";
  body: string;
  meetup_id?: string | null;
  created_at: string;
  cursor: string;
};
export type Game = { id: string; user_id: string; type: "two_truths" | "would_you_rather"; options: string[]; revealed: boolean; lie_index: number | null; created_at: string; votes: { user_id: string; choice: number }[] };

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

export type MeetupAttendee = {
  user_id: string;
  rsvp_status: "going" | "checked_in" | "cancelled";
  checked_in_at: string | null;
};

export type Meetup = {
  id: string;
  space_id: string | null;
  /** The meetup's own chat (open feed meetups). Only people going can open it. */
  chat_space_id: string | null;
  creator_user_id: string;
  title: string;
  description: string;
  intention: Mode;
  city: string;
  district: string | null;
  partner_id: string | null;
  venue_name: string;
  venue_address: string | null;
  latitude: number | null;
  longitude: number | null;
  starts_at: string;
  max_seats: number;
  status: "scheduled" | "completed" | "cancelled";
  created_at: string;
  attendee_count: number;
  seats_left: number;
  my_rsvp: "going" | "checked_in" | "cancelled" | null;
  attendees: MeetupAttendee[];
};

export type MeetupsResponse = { items: Meetup[]; authors: AuthorRow[] };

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

export type SpaceAiSuggestionsResponse = {
  suggestions: MeetupSuggestion[];
  context: {
    intention: Mode;
    shared_ground_pct: number | null;
    shared_hooks: string[];
    suggested_slots: { slot: string; starts_at: string }[];
  };
  posted_message_id: string | null;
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

export type TranslateLang = "en" | "ka" | "ru";
export type TranslateResponse = {
  translatedText: string;
  sourceLang: string;
  alreadyInTargetLang: boolean;
  cached: boolean;
};

export type PostsPage = { items: Post[]; authors: AuthorRow[]; next: string | null };
export type MessagesPage = { items: Message[]; authors: AuthorRow[]; hasMore: boolean };
export type MatchRequestResponse = {
  ok: boolean;
  request: Record<string, unknown> | null;
  matchedSpaces: Space[];
  queued: boolean;
  matchingConfigured: boolean;
};

export const meQuery = () => queryOptions({ queryKey: ["me"], queryFn: () => api<Me>("/me"), retry: false });

export const postsQuery = (mode: Mode, scope: FeedScope) =>
  infiniteQueryOptions({
    queryKey: ["posts", mode, scope],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      api<PostsPage>(`/posts?mode=${mode}&scope=${scope}${pageParam ? `&before=${encodeURIComponent(pageParam)}` : ""}`),
    getNextPageParam: (last) => last.next,
  });

/** Unread messages per Space, with the latest one; checked every 15 s for badges and notifications. */
export type UnreadSpace = {
  space_id: string; name: string; mode: Mode; kind: "group" | "meetup"; unread: number;
  last_id: string | null; last_kind: string | null; last_body: string | null; last_author: string | null; last_at: string | null;
};
export const notificationsQuery = () =>
  queryOptions({
    queryKey: ["notifications"],
    queryFn: () => api<{ spaces: UnreadSpace[]; total: number }>("/notifications"),
    refetchInterval: 15_000,
    refetchIntervalInBackground: true,
  });

export const mySpacesQuery = () => queryOptions({ queryKey: ["my-spaces"], queryFn: () => api<Space[]>("/spaces") });

/** What other members can see about someone (GET /users/:id). */
export type PublicProfile = { id: string; display_name: string; avatar_url: string | null; bio: string | null; interests: string[] };
export const publicProfileQuery = (id: string) =>
  queryOptions({
    queryKey: ["public-profile", id],
    queryFn: () => api<PublicProfile>(`/users/${id}`),
    staleTime: 60_000,
  });

export const spaceQuery = (id: string) =>
  queryOptions({
    queryKey: ["space", id],
    queryFn: async () => {
      const r = await api<{ space: Space; memberIds: string[]; authors: AuthorRow[] }>(`/spaces/${id}`);
      return { ...r, authors: toAuthors(r.authors) };
    },
  });

/**
 * Pages of a Space chat, newest page first; each page's items are oldest first.
 * New messages are merged into the first page by useSpaceMessages (polling with ?after=).
 */
export const messagesQuery = (id: string) =>
  infiniteQueryOptions({
    queryKey: ["messages", id],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => api<MessagesPage>(`/spaces/${id}/messages${pageParam ? `?before=${encodeURIComponent(pageParam)}` : ""}`),
    getNextPageParam: (last) => (last.hasMore && last.items[0] ? last.items[0].cursor : null),
    staleTime: Infinity, // kept fresh by polling, not by refetching every page
  });

export const gamesQuery = (id: string) =>
  queryOptions({
    queryKey: ["games", id],
    queryFn: async () => {
      const r = await api<{ items: Game[]; authors: AuthorRow[] }>(`/spaces/${id}/games`);
      return { items: r.items, authors: toAuthors(r.authors) };
    },
    refetchInterval: 5000,
  });

export const partnersQuery = (city = "Tbilisi", intention?: Mode) =>
  queryOptions({
    queryKey: ["partners", city, intention ?? "all"],
    queryFn: async () => {
      const params = new URLSearchParams({ city });
      if (intention) params.set("intention", intention);
      const r = await api<{ items: PartnerVenue[] }>(`/partners?${params}`);
      return r.items;
    },
  });

export const feedMeetupsQuery = (intention: Mode | "all" = "all", city = "Tbilisi") =>
  queryOptions({
    queryKey: ["meetups", "feed", intention, city],
    queryFn: async () => {
      const params = new URLSearchParams({ scope: "feed", city });
      if (intention !== "all") params.set("intention", intention);
      const r = await api<MeetupsResponse>(`/meetups?${params}`);
      return { items: r.items, authors: toAuthors(r.authors) };
    },
  });

export const spaceMeetupsQuery = (spaceId: string) =>
  queryOptions({
    queryKey: ["meetups", "space", spaceId],
    queryFn: async () => {
      const r = await api<MeetupsResponse>(`/meetups?scope=space&spaceId=${encodeURIComponent(spaceId)}`);
      return { items: r.items, authors: toAuthors(r.authors) };
    },
  });

export const feedRecommendationsQuery = (intention: Mode | "all" = "all", city = "Tbilisi") =>
  queryOptions({
    queryKey: ["meetups", "ai-recommendations", intention, city],
    queryFn: async () => {
      const params = new URLSearchParams({ city });
      if (intention !== "all") params.set("intention", intention);
      const r = await api<{ items: FeedRecommendation[] }>(`/meetups/ai-recommendations?${params}`);
      return r.items;
    },
  });

export function googleMapsUrl(meetup: {
  venue_name: string;
  venue_address?: string | null;
  city?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}) {
  const query =
    meetup.latitude !== null &&
    meetup.latitude !== undefined &&
    meetup.longitude !== null &&
    meetup.longitude !== undefined
      ? `${meetup.latitude},${meetup.longitude}`
      : [meetup.venue_name, meetup.venue_address, meetup.city].filter(Boolean).join(", ");
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

export function resolveAuthor(map: Authors | undefined, userId: string | null): Author {
  const key = userId ?? "";
  return map?.[key] ?? { id: key, name: "SEE member", initials: initialsOf("SEE member"), avatarUrl: null, hue: 100, isDemo: false };
}

export function timeAgo(iso: string) {
  const s = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}
