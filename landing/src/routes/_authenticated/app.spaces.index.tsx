import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Clock, HeartHandshake, Lightbulb, Loader2, RefreshCw, Sparkles, Users } from "lucide-react";
import { useMode } from "@/components/see/mode";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { MODE_LABEL, mySpacesQuery, notificationsQuery, type MatchRequestResponse, type Mode } from "@/lib/see";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/app/spaces/")({
  head: () => ({ meta: [
    { title: "Your Spaces | SEE" },
    { name: "description", content: "Your friendship and collaboration micro-groups on SEE." },
    { property: "og:title", content: "Your Spaces | SEE" },
    { property: "og:description", content: "Your friendship and collaboration micro-groups on SEE." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: Spaces,
});

function IntentionPicker({
  intentions,
  selected,
  onSelect,
}: {
  intentions: Mode[];
  selected: Mode;
  onSelect: (mode: Mode) => void;
}) {
  if (intentions.length <= 1) return null;
  return (
    <div role="radiogroup" aria-label="Match intention" className="inline-flex rounded-full bg-muted p-1">
      {intentions.map((m) => (
        <button
          key={m}
          type="button"
          role="radio"
          aria-checked={selected === m}
          onClick={() => onSelect(m)}
          className={cn(
            "inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-semibold transition-colors",
            selected === m
              ? m === "friendship"
                ? "bg-friend text-primary-foreground"
                : "bg-collab text-primary-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {m === "friendship" ? <HeartHandshake className="h-3.5 w-3.5" strokeWidth={1.5} /> : <Lightbulb className="h-3.5 w-3.5" strokeWidth={1.5} />}
          <span>{MODE_LABEL[m]}</span>
        </button>
      ))}
    </div>
  );
}

function Spaces() {
  const { me } = Route.useRouteContext();
  const { mode } = useMode();
  const qc = useQueryClient();
  const navigate = useNavigate();

  const availableIntentions: Mode[] = me.intentions.length ? me.intentions : ["friendship"];
  const defaultMode: Mode = availableIntentions.includes(mode) ? mode : availableIntentions[0]!;
  const [chosenMode, setChosenMode] = useState<Mode | null>(null);
  const selectedMode: Mode = chosenMode && availableIntentions.includes(chosenMode) ? chosenMode : defaultMode;
  const [queuedMode, setQueuedMode] = useState<Mode | null>(null);

  const spaces = useQuery(mySpacesQuery());
  const notifications = useQuery(notificationsQuery());
  const unreadIn = (id: string) => notifications.data?.spaces.find((x) => x.space_id === id)?.unread ?? 0;

  const findMatch = useMutation({
    mutationFn: (targetMode: Mode) =>
      api<MatchRequestResponse>("/matching/request", {
        method: "POST",
        body: { mode: targetMode },
      }),
    onSuccess: async (res, targetMode) => {
      await qc.invalidateQueries({ queryKey: mySpacesQuery().queryKey });
      if (res.matchedSpaces.length > 0) {
        setQueuedMode(null);
        toast.success("Space formed!");
        await navigate({ to: "/app/spaces/$spaceId", params: { spaceId: res.matchedSpaces[0]!.id } });
        return;
      }
      setQueuedMode(res.queued ? targetMode : null);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Couldn't run matching right now.");
    },
  });

  const hasSpaces = spaces.isSuccess && spaces.data.length > 0;

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl font-semibold">Your Spaces</h1>
        {hasSpaces && (
          <div className="flex flex-wrap items-center gap-2">
            <IntentionPicker intentions={availableIntentions} selected={selectedMode} onSelect={setChosenMode} />
            <Button
              type="button"
              onClick={() => findMatch.mutate(selectedMode)}
              disabled={findMatch.isPending}
              className="rounded-full"
            >
              {findMatch.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Finding your Space...</span>
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" strokeWidth={1.75} />
                  <span>Find Match</span>
                </>
              )}
            </Button>
          </div>
        )}
      </div>

      {queuedMode && (
        <div
          role="status"
          className="mt-5 flex flex-col justify-between gap-4 rounded-3xl border border-border bg-card p-5 sm:flex-row sm:items-center"
        >
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-tint text-primary">
              <Clock className="h-4 w-4" strokeWidth={1.75} />
            </div>
            <div>
              <p className="text-sm font-semibold">
                {MODE_LABEL[queuedMode]} matching pool
              </p>
              <p className="mt-0.5 text-sm text-muted-foreground">
                You're in the matching pool — we'll form your 2–6 person Space as soon as enough compatible people in your city join.
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={() => findMatch.mutate(queuedMode)}
            disabled={findMatch.isPending}
            className="shrink-0 rounded-full"
          >
            {findMatch.isPending ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Finding your Space...</span>
              </>
            ) : (
              <>
                <RefreshCw className="h-4 w-4" strokeWidth={1.75} />
                <span>Try Matching Again</span>
              </>
            )}
          </Button>
        </div>
      )}

      {spaces.isPending && <p className="mt-6 text-muted-foreground">Loading…</p>}
      {spaces.isError && <p className="mt-6 text-destructive">Couldn't load your Spaces.</p>}

      {spaces.isSuccess && spaces.data.length === 0 && (
        <div className="mt-6 rounded-3xl border border-border bg-card p-6 sm:p-8">
          <div className="max-w-lg">
            <h2 className="text-xl font-semibold">Ready to meet your micro-group?</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              We match you into a 2–6 person {MODE_LABEL[selectedMode].toLowerCase()} Space based on shared interests, values, and location.
            </p>
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <IntentionPicker intentions={availableIntentions} selected={selectedMode} onSelect={setChosenMode} />
              <Button
                type="button"
                size="lg"
                onClick={() => findMatch.mutate(selectedMode)}
                disabled={findMatch.isPending}
                className="rounded-full"
              >
                {findMatch.isPending ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Finding your Space...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="h-4 w-4" strokeWidth={1.75} />
                    <span>Find Match</span>
                  </>
                )}
              </Button>
            </div>
          </div>
        </div>
      )}

      {hasSpaces && (
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          {spaces.data.map((s) => (
            <Link key={s.id} to="/app/spaces/$spaceId" params={{ spaceId: s.id }}
              className={cn("group rounded-3xl p-6 transition-transform duration-200 hover:-translate-y-0.5", s.mode === "friendship" ? "bg-friend-tint" : "bg-collab-tint")}>
              <span className={cn("text-xs font-semibold uppercase tracking-widest", s.mode === "friendship" ? "text-friend" : "text-collab")}>{MODE_LABEL[s.mode]}</span>
              <h2 className="mt-3 text-2xl font-semibold">{s.name}</h2>
              <p className="mt-2 text-sm text-foreground/75">{s.description}</p>
              <div className="mt-5 flex items-center justify-between gap-3">
                <p className="inline-flex items-center gap-1.5 text-sm font-semibold"><Users className="h-4 w-4" strokeWidth={1.5} /> {s.member_count ?? 1} members</p>
                {unreadIn(s.id) > 0 && (
                  <span className="rounded-full bg-primary px-2.5 py-0.5 text-xs font-semibold text-primary-foreground">{unreadIn(s.id)} new</span>
                )}
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
