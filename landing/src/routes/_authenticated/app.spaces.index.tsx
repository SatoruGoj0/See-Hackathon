import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Clock, HeartHandshake, Lightbulb, Loader2, RefreshCw, Sparkles, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { mySpacesQuery, notificationsQuery, type MatchRequestResponse, type Mode } from "@/lib/see";
import { useT } from "@/i18n";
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

/**
 * All the person's Spaces in one list, friendship and collaboration together; each card shows its mode.
 * "Find a match" asks the matching engine for every intention the person chose.
 */
function Spaces() {
  const { t } = useT();
  const { me } = Route.useRouteContext();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const intentions: Mode[] = me.intentions.length ? me.intentions : ["friendship"];
  const [queued, setQueued] = useState(false);

  const spaces = useQuery(mySpacesQuery());
  const notifications = useQuery(notificationsQuery());
  const unreadIn = (id: string) => notifications.data?.spaces.find((x) => x.space_id === id)?.unread ?? 0;

  const findMatch = useMutation({
    mutationFn: async () => {
      const results: MatchRequestResponse[] = [];
      for (const mode of intentions) {
        results.push(await api<MatchRequestResponse>("/matching/request", { method: "POST", body: { mode } }));
      }
      return results;
    },
    onSuccess: async (results) => {
      await qc.invalidateQueries({ queryKey: mySpacesQuery().queryKey });
      const formed = results.flatMap((r) => r.matchedSpaces);
      if (formed.length > 0) {
        setQueued(false);
        toast.success(t("spaces.formed"));
        await navigate({ to: "/app/spaces/$spaceId", params: { spaceId: formed[0]!.id } });
        return;
      }
      setQueued(results.some((r) => r.queued));
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : t("spaces.matchFailed")),
  });

  const hasSpaces = spaces.isSuccess && spaces.data.length > 0;
  const matchButton = (size?: "lg") => (
    <Button type="button" size={size} onClick={() => findMatch.mutate()} disabled={findMatch.isPending} className="rounded-full">
      {findMatch.isPending ? (
        <><Loader2 className="h-4 w-4 animate-spin" /><span>{t("spaces.finding")}</span></>
      ) : (
        <><Sparkles className="h-4 w-4" strokeWidth={1.75} /><span>{t("spaces.findMatch")}</span></>
      )}
    </Button>
  );

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl font-semibold">{t("spaces.title")}</h1>
        {hasSpaces && matchButton()}
      </div>

      {queued && (
        <div role="status" className="mt-5 flex flex-col justify-between gap-4 rounded-3xl border border-border bg-card p-5 sm:flex-row sm:items-center">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-tint text-primary">
              <Clock className="h-4 w-4" strokeWidth={1.75} />
            </div>
            <div>
              <p className="text-sm font-semibold">{t("spaces.poolTitle")}</p>
              <p className="mt-0.5 text-sm text-muted-foreground">{t("spaces.poolText")}</p>
            </div>
          </div>
          <Button type="button" variant="outline" onClick={() => findMatch.mutate()} disabled={findMatch.isPending} className="shrink-0 rounded-full">
            {findMatch.isPending ? (
              <><Loader2 className="h-4 w-4 animate-spin" /><span>{t("spaces.finding")}</span></>
            ) : (
              <><RefreshCw className="h-4 w-4" strokeWidth={1.75} /><span>{t("spaces.tryAgain")}</span></>
            )}
          </Button>
        </div>
      )}

      {spaces.isPending && <p className="mt-6 text-muted-foreground">{t("common.loading")}</p>}
      {spaces.isError && <p className="mt-6 text-destructive">{t("spaces.loadFailed")}</p>}

      {spaces.isSuccess && spaces.data.length === 0 && (
        <div className="mt-6 rounded-3xl border border-border bg-card p-6 sm:p-8">
          <div className="max-w-lg">
            <h2 className="text-xl font-semibold">{t("spaces.emptyTitle")}</h2>
            <p className="mt-2 text-sm text-muted-foreground">{t("spaces.emptyText")}</p>
            <div className="mt-5">{matchButton("lg")}</div>
          </div>
        </div>
      )}

      {hasSpaces && (
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          {spaces.data.map((s) => (
            <Link key={s.id} to="/app/spaces/$spaceId" params={{ spaceId: s.id }}
              className={cn("group rounded-3xl p-6 transition-transform duration-200 hover:-translate-y-0.5", s.mode === "friendship" ? "bg-friend-tint" : "bg-collab-tint")}>
              <span className={cn("inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-widest", s.mode === "friendship" ? "text-friend" : "text-collab")}>
                {s.mode === "friendship" ? <HeartHandshake className="h-3.5 w-3.5" strokeWidth={1.75} /> : <Lightbulb className="h-3.5 w-3.5" strokeWidth={1.75} />}
                {t(`mode.${s.mode}`)}{s.kind === "meetup" && ` · ${t("spaces.meetupChat")}`}
              </span>
              <h2 className="mt-3 text-2xl font-semibold">{s.name}</h2>
              <p className="mt-2 text-sm text-foreground/75">{s.description}</p>
              <div className="mt-5 flex items-center justify-between gap-3">
                <p className="inline-flex items-center gap-1.5 text-sm font-semibold"><Users className="h-4 w-4" strokeWidth={1.5} /> {t("spaces.members", { count: s.member_count ?? 1 })}</p>
                {unreadIn(s.id) > 0 && (
                  <span className="rounded-full bg-primary px-2.5 py-0.5 text-xs font-semibold text-primary-foreground">{t("spaces.new", { count: unreadIn(s.id) })}</span>
                )}
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
