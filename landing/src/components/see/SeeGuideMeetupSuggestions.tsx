import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Calendar, CalendarCheck, ExternalLink, MapPin, RefreshCw, Sparkle } from "lucide-react";
import { toast } from "sonner";
import type { MeetupPrefill } from "@/components/see/CreateMeetupDialog";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { googleMapsUrl, type MeetupSuggestion, type SpaceAiSuggestionsResponse } from "@/lib/see";

function formatSuggestedDate(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

export function SeeGuideMeetupSuggestions({
  spaceId,
  onCustomize,
  onScheduled,
}: {
  spaceId: string;
  onCustomize: (prefill: MeetupPrefill) => void;
  onScheduled?: () => void;
}) {
  const qc = useQueryClient();

  // Each refresh asks for ideas that haven't been shown yet; the server starts over when it runs out.
  const [round, setRound] = useState(0);
  const shown = useRef<string[]>([]);
  const suggestions = useQuery({
    queryKey: ["space-ai-meetups", spaceId, round],
    queryFn: async () => {
      const exclude = shown.current;
      const r = await api<SpaceAiSuggestionsResponse>(`/spaces/${spaceId}/ai-meetup-suggestions`, {
        method: "POST",
        body: { exclude },
      });
      const keys = r.suggestions.map(ideaKey);
      // Shown again means the server started over: begin a new cycle from these.
      shown.current = keys.some((k) => exclude.includes(k)) ? keys : [...exclude, ...keys];
      return { ...r, exclude };
    },
    staleTime: Infinity,
    placeholderData: keepPreviousData,
  });
  const refresh = () => setRound((n) => n + 1);

  const schedule = useMutation({
    mutationFn: (s: MeetupSuggestion) =>
      api("/meetups", {
        method: "POST",
        body: {
          space_id: spaceId,
          title: s.title,
          description: s.suggested_activity,
          intention: s.intention,
          city: s.city || "Tbilisi",
          district: s.district,
          partner_id: s.partner_id,
          venue_name: s.venue_name,
          venue_address: s.venue_address,
          starts_at: s.suggested_starts_at,
          max_seats: s.max_seats,
        },
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["meetups"] });
      await qc.invalidateQueries({ queryKey: ["messages", spaceId] });
      toast.success("Meetup scheduled and posted to Space chat!");
      onScheduled?.();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not schedule meetup"),
  });

  const shareInChat = useMutation({
    mutationFn: () =>
      api(`/spaces/${spaceId}/ai-meetup-suggestions`, {
        method: "POST",
        body: { post_to_chat: true, exclude: suggestions.data?.exclude ?? [] },
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["messages", spaceId] });
      toast.success("Shared SEE Guide's top suggestion in chat");
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not share suggestion"),
  });

  const items = suggestions.data?.suggestions ?? [];
  const hooks = suggestions.data?.context.shared_hooks ?? [];

  return (
    <div className="rounded-3xl border border-border bg-tint/50 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-widest text-primary">
            <Sparkle className="h-3.5 w-3.5" strokeWidth={1.75} /> SEE Guide Suggests
          </p>
          {hooks.length > 0 && (
            <p className="mt-0.5 text-xs text-muted-foreground">
              Tailored for: {hooks.slice(0, 3).join(" · ")}
            </p>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {items.length > 0 && (
            <button
              type="button"
              disabled={shareInChat.isPending}
              onClick={() => shareInChat.mutate()}
              className="h-8 rounded-full border border-border bg-card px-3 text-xs font-semibold text-foreground hover:bg-muted disabled:opacity-50"
            >
              {shareInChat.isPending ? "Sharing…" : "Share top idea"}
            </button>
          )}
          <button
            type="button"
            disabled={suggestions.isFetching}
            onClick={refresh}
            aria-label="Show other ideas"
            title="Show other ideas"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-border bg-card text-muted-foreground hover:bg-muted"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${suggestions.isFetching ? "animate-spin" : ""}`} strokeWidth={1.75} />
          </button>
        </div>
      </div>

      {suggestions.isPending && (
        <p className="mt-3 text-xs text-muted-foreground">Finding the best Tbilisi spots & events for your Space…</p>
      )}
      {suggestions.isError && (
        <p className="mt-3 text-xs text-destructive">Couldn't load SEE Guide meetup ideas right now.</p>
      )}

      {items.length > 0 && (
        <div className="mt-3 grid gap-2.5">
          {items.map((s) => (
            <div
              key={`${s.suggestion_type}-${s.event_id ?? s.partner_id}`}
              className="flex flex-col justify-between rounded-2xl border border-border bg-card p-3.5 text-left"
            >
              <div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded-full bg-tint px-2 py-0.5 text-[11px] font-semibold text-primary">
                    {s.suggestion_type === "event" ? "Tbilisi Event" : "Partner Spot"}
                  </span>
                  <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                    {s.source === "ai" ? "AI Pick" : "SEE Guide Pick"}
                  </span>
                </div>
                <h4 className="mt-2 font-sans text-sm font-semibold leading-snug">{s.title}</h4>
                <p className="mt-1 flex items-center gap-1 text-xs font-medium text-foreground">
                  <MapPin className="h-3.5 w-3.5 shrink-0 text-primary" strokeWidth={1.75} />
                  <span className="truncate">{s.venue_name} · {s.district}</span>
                </p>
                <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
                  <Calendar className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
                  <span>{formatSuggestedDate(s.suggested_starts_at)}</span>
                </p>
                <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{s.why_it_fits}</p>
                <p className="mt-1.5 text-xs font-medium text-primary">{s.suggested_activity}</p>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-1.5 pt-2">
                <Button
                  size="sm"
                  disabled={schedule.isPending}
                  onClick={() => schedule.mutate(s)}
                  className="h-8 flex-1 rounded-full px-3 text-xs font-semibold"
                >
                  <CalendarCheck className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>{schedule.isPending ? "Scheduling…" : "Schedule This Meetup"}</span>
                </Button>
                <button
                  type="button"
                  onClick={() =>
                    onCustomize({
                      title: s.title,
                      description: s.suggested_activity,
                      intention: s.intention,
                      partner_id: s.partner_id,
                      venue_name: s.venue_name,
                      venue_address: s.venue_address,
                      district: s.district,
                      city: s.city,
                      starts_at: s.suggested_starts_at,
                      max_seats: s.max_seats,
                    })
                  }
                  className="h-8 rounded-full border border-border px-2.5 text-xs font-semibold hover:bg-muted"
                >
                  Edit
                </button>
                <a
                  href={googleMapsUrl({
                    venue_name: s.venue_name,
                    venue_address: s.venue_address,
                    city: s.city,
                  })}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Open ${s.venue_name} in Google Maps`}
                  className="inline-flex h-8 items-center gap-1 rounded-full border border-border px-2.5 text-xs font-semibold hover:bg-muted"
                >
                  <span>Maps</span>
                  <ExternalLink className="h-3 w-3" strokeWidth={1.75} />
                </a>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const ideaKey = (s: MeetupSuggestion) => (s.suggestion_type === "event" && s.event_id ? `event:${s.event_id}` : `partner:${s.partner_id}`);
