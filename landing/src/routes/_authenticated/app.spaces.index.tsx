import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Users } from "lucide-react";
import { mySpacesQuery, MODE_LABEL } from "@/lib/see";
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

function Spaces() {
  const spaces = useQuery(mySpacesQuery());
  return (
    <div>
      <h1 className="text-3xl font-semibold">Your Spaces</h1>
      <p className="mt-2 text-muted-foreground">For now you're in demo Spaces with sample members. Real matching is coming soon.</p>
      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        {spaces.isPending && <p className="text-muted-foreground">Loading…</p>}
        {spaces.isError && <p className="text-destructive">Couldn't load your Spaces.</p>}
        {spaces.isSuccess && spaces.data.length === 0 && <p className="text-muted-foreground">You're not in any Space right now.</p>}
        {spaces.data?.map((s) => (
          <Link key={s.id} to="/app/spaces/$spaceId" params={{ spaceId: s.id }}
            className={cn("group rounded-3xl p-6 transition-transform duration-200 hover:-translate-y-0.5", s.mode === "friendship" ? "bg-friend-tint" : "bg-collab-tint")}>
            <span className={cn("text-xs font-semibold uppercase tracking-widest", s.mode === "friendship" ? "text-friend" : "text-collab")}>{MODE_LABEL[s.mode]}{s.is_demo && " · Demo"}</span>
            <h2 className="mt-3 text-2xl font-semibold">{s.name}</h2>
            <p className="mt-2 text-sm text-foreground/75">{s.description}</p>
            <p className="mt-5 inline-flex items-center gap-1.5 text-sm font-semibold"><Users className="h-4 w-4" strokeWidth={1.5} /> {s.persona_ids.length + (s.member_count ?? 1)} members</p>
          </Link>
        ))}
      </div>
    </div>
  );
}
