import { createFileRoute, Link } from "@tanstack/react-router";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Calendar, CalendarPlus, ExternalLink, Heart, Languages, MapPin, MessageCircle, PenLine, Send, Settings2, Sparkle, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { CreateMeetupDialog, type MeetupPrefill } from "@/components/see/CreateMeetupDialog";
import { InlineTranslator } from "@/components/see/InlineTranslator";
import { MeetupCard } from "@/components/see/MeetupCard";
import { useMode } from "@/components/see/mode";
import { PersonAvatar } from "@/components/see/PersonAvatar";
import { api } from "@/lib/api";
import { FEED_SCOPES, FEED_SCOPE_LABEL, feedMeetupsQuery, feedRecommendationsQuery, googleMapsUrl, initialsOf, MODE_LABEL, postsQuery, resolveAuthor, timeAgo, toAuthors, type Authors, type FeedRecommendation, type FeedScope, type Mode, type Post, type TranslateLang } from "@/lib/see";
import { useTranslatePreferences } from "@/lib/translate";
import { LIMITS, TRANSLATE_LANGS } from "../../../shared/validation";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/app/")({
  head: () => ({ meta: [
    { title: "Your feeds | SEE" },
    { name: "description", content: "Friendship and collaboration posts from your Spaces and beyond your network on SEE." },
    { property: "og:title", content: "Your feeds | SEE" },
    { property: "og:description", content: "Friendship and collaboration posts from your Spaces and beyond your network on SEE." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: Feed,
});

type FeedTab = FeedScope | "meetups";

function Feed() {
  const { mode } = useMode();
  const { preferredLang, setPreferredLang } = useTranslatePreferences();
  const qc = useQueryClient();
  const [tab, setTab] = useState<FeedTab>("in");
  // Meetups follow the Friendship / Collaboration switch, like the posts.
  const meetupIntention: Mode = mode;
  const [createMeetupOpen, setCreateMeetupOpen] = useState(false);
  const [meetupPrefill, setMeetupPrefill] = useState<MeetupPrefill | null>(null);

  const scope: FeedScope = tab === "out" ? "out" : "in";
  const posts = useInfiniteQuery({ ...postsQuery(mode, scope), enabled: tab !== "meetups" });
  const meetups = useQuery({ ...feedMeetupsQuery(meetupIntention, "Tbilisi"), enabled: tab === "meetups" });
  const recommendations = useQuery({ ...feedRecommendationsQuery(meetupIntention, "Tbilisi"), enabled: tab === "meetups" });

  const joinRecommended = useMutation({
    mutationFn: (meetupId: string) => api(`/meetups/${meetupId}/rsvp`, { method: "POST", body: { status: "going" } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["meetups"] });
      toast.success("Seat reserved!");
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not join seat"),
  });

  const openHostModal = (prefill: MeetupPrefill | null = null) => {
    setMeetupPrefill(prefill);
    setCreateMeetupOpen(true);
  };

  const pages = posts.data?.pages;
  const visible = useMemo(() => pages?.flatMap((p) => p.items) ?? [], [pages]);
  const authors = useMemo(() => {
    const map: Authors = {};
    for (const p of pages ?? []) toAuthors(p.authors, map);
    return map;
  }, [pages]);

  // Load the next page when the end of the list scrolls into view; the button stays as a fallback.
  const sentinel = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = posts;
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasNextPage || tab === "meetups") return;
    const io = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting && !isFetchingNextPage) void fetchNextPage();
    }, { rootMargin: "400px" });
    io.observe(el);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, tab]);

  const tabs: { key: FeedTab; label: string }[] = [
    ...FEED_SCOPES.map((s) => ({ key: s, label: FEED_SCOPE_LABEL[s] })),
    { key: "meetups", label: "IRL Meetups" },
  ];

  return (
    <div>
      <h1 className="pb-3 font-sans text-xl font-semibold tracking-normal">
        {tab === "meetups" ? `${MODE_LABEL[mode]} meetups · Tbilisi` : `${MODE_LABEL[mode]} feed`}
      </h1>
      <TooltipProvider delayDuration={200}>
        <div aria-label="Feed controls" className="sticky top-[var(--app-header-height)] z-30 -mx-4 flex min-h-16 flex-wrap items-center justify-between gap-2 border-b border-border bg-background/95 px-4 py-1.5 backdrop-blur-sm sm:flex-nowrap sm:py-0 md:mx-0 md:px-0">
          <div role="tablist" aria-label="Network" className="flex h-12 min-w-0 items-center gap-1 sm:h-16">
            {tabs.map((t, idx) => (
              <Button key={t.key} variant="ghost" role="tab" aria-selected={tab === t.key} tabIndex={tab === t.key ? 0 : -1} onClick={() => setTab(t.key)}
                onKeyDown={(e) => {
                  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
                  e.preventDefault();
                  const nextIdx = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : e.key === "ArrowRight" ? (idx + 1) % tabs.length : (idx - 1 + tabs.length) % tabs.length;
                  const next = tabs[nextIdx]!;
                  setTab(next.key);
                  const els = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
                  els?.[nextIdx]?.focus();
                }}
                className={cn("relative h-full rounded-none px-2 text-sm font-medium hover:bg-transparent sm:px-4",
                  tab === t.key ? "text-primary hover:text-primary after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:bg-primary sm:after:inset-x-4" : "text-muted-foreground hover:text-foreground")}>
                {t.label}
              </Button>
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <div
              role="group"
              aria-label="Preferred translation language"
              title="Translate posts & meetups to"
              className="inline-flex h-8 items-center gap-0.5 rounded-full border border-border bg-muted/45 p-0.5"
            >
              <Languages className="ml-1.5 mr-0.5 h-3.5 w-3.5 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
              {TRANSLATE_LANGS.map((lang) => {
                const active = preferredLang === lang;
                return (
                  <button
                    key={lang}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setPreferredLang(lang)}
                    className={cn(
                      "h-7 rounded-full px-2 text-[11px] font-semibold uppercase transition-colors",
                      active
                        ? "bg-background text-primary shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {lang}
                  </button>
                );
              })}
            </div>
            {tab === "out" && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button asChild variant="ghost" size="icon" className="h-11 w-11 rounded-[8px] text-muted-foreground">
                    <Link to="/app/profile" aria-label="Out network preferences"><Settings2 strokeWidth={1.5} /></Link>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Out network preferences</TooltipContent>
              </Tooltip>
            )}
            {tab === "meetups" ? (
              <Button onClick={() => openHostModal(null)} className="h-11 rounded-[8px] px-3 sm:px-4">
                <CalendarPlus strokeWidth={1.5} /><span>+ Create Meetup</span>
              </Button>
            ) : (
              <Composer mode={mode} onPublished={() => { setTab("in"); requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: "auto" })); }} />
            )}
          </div>
        </div>
      </TooltipProvider>

      {tab === "meetups" ? (
        <div role="tabpanel" aria-label="IRL Meetups" className="pt-4">
          {recommendations.data && recommendations.data.length > 0 && (
            <section aria-label="Recommended for You by SEE Guide" className="mb-5 rounded-3xl border border-border bg-tint/45 p-4">
              <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-widest text-primary">
                <Sparkle className="h-3.5 w-3.5" strokeWidth={1.75} /> Recommended for You by SEE Guide
              </p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {recommendations.data.map((rec: FeedRecommendation) => (
                  <div key={rec.id} className="flex flex-col justify-between rounded-2xl border border-border bg-card p-3.5">
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold", rec.intention === "friendship" ? "bg-friend-tint text-friend" : "bg-collab-tint text-collab")}>
                          {MODE_LABEL[rec.intention]}
                        </span>
                        <span className="rounded-full bg-tint px-2 py-0.5 text-[11px] font-semibold text-primary">
                          {rec.kind === "join_table" ? `${rec.seats_left ?? 1} seats left` : "Partner Event"}
                        </span>
                      </div>
                      <h3 className="mt-2 font-sans text-sm font-semibold">{rec.title}</h3>
                      <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
                        <MapPin className="h-3.5 w-3.5 shrink-0 text-primary" strokeWidth={1.75} />
                        <span className="truncate">{rec.venue_name}{rec.district ? ` · ${rec.district}` : ""}</span>
                      </p>
                      <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
                        <Calendar className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
                        <span>{new Date(rec.starts_at).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                      </p>
                      <p className="mt-1.5 text-xs text-muted-foreground">{rec.why_it_fits}</p>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-1.5 pt-1">
                      {rec.kind === "join_table" && rec.meetup_id ? (
                        <Button
                          size="sm"
                          disabled={joinRecommended.isPending}
                          onClick={() => joinRecommended.mutate(rec.meetup_id!)}
                          className="h-8 rounded-full px-3.5 text-xs font-semibold"
                        >
                          {joinRecommended.isPending ? "Joining…" : "Join Seat"}
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          onClick={() =>
                            openHostModal({
                              title: rec.title,
                              description: rec.suggested_activity,
                              intention: rec.intention,
                              partner_id: rec.partner_id,
                              venue_name: rec.venue_name,
                              venue_address: rec.venue_address,
                              district: rec.district,
                              city: rec.city,
                              starts_at: rec.starts_at,
                              max_seats: rec.max_seats,
                            })
                          }
                          className="h-8 rounded-full px-3.5 text-xs font-semibold"
                        >
                          Host a Table Here
                        </Button>
                      )}
                      <a
                        href={googleMapsUrl({ venue_name: rec.venue_name, venue_address: rec.venue_address, city: rec.city })}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex h-8 items-center gap-1 rounded-full border border-border px-2.5 text-xs font-semibold hover:bg-muted"
                      >
                        <span>Maps</span>
                        <ExternalLink className="h-3 w-3" strokeWidth={1.75} />
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <div className="space-y-4">
            {meetups.isPending && <p className="text-muted-foreground">Loading IRL meetups…</p>}
            {meetups.isError && <p className="text-destructive">Couldn't load meetups.</p>}
            {meetups.data?.items.map((m) => (
              <MeetupCard key={m.id} meetup={m} authors={meetups.data.authors} />
            ))}
            {meetups.isSuccess && meetups.data.items.length === 0 && (
              <div className="rounded-3xl border border-border bg-card p-6 text-center">
                <p className="text-sm text-muted-foreground">No open IRL tables in Tbilisi right now.</p>
                <Button onClick={() => openHostModal(null)} className="mt-4 h-10 rounded-full px-5 text-sm font-semibold">
                  + Create Meetup
                </Button>
              </div>
            )}
          </div>
          <CreateMeetupDialog
            open={createMeetupOpen}
            onOpenChange={(open) => {
              setCreateMeetupOpen(open);
              if (!open) setMeetupPrefill(null);
            }}
            defaultIntention={mode}
            prefill={meetupPrefill}
          />
        </div>
      ) : (
        <>
          <div className="divide-y divide-border" role="tabpanel" aria-label={FEED_SCOPE_LABEL[scope]}>
          {posts.isPending && <p className="text-muted-foreground">Loading posts…</p>}
          {posts.isError && <p className="text-destructive">Couldn't load the feed.</p>}
          {visible.map((p) => <PostCard key={p.id} post={p} authors={authors} mode={mode} preferredLang={preferredLang} />)}
          {!posts.isPending && !posts.isError && visible.length === 0 && (
            <p className="py-8 text-sm text-muted-foreground">{scope === "in" ? "No posts from your Spaces yet. Say hello in a Space." : "Nothing outside your network yet. New people land here as they join."}</p>
          )}
          </div>
          <div ref={sentinel} />
          {hasNextPage && (
            <div className="flex justify-center py-6">
              <Button variant="ghost" onClick={() => void fetchNextPage()} disabled={isFetchingNextPage} className="h-11 rounded-[8px] px-5">
                {isFetchingNextPage ? "Loading…" : "Load more"}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Composer({ mode, onPublished }: { mode: Mode; onPublished: () => void }) {
  const qc = useQueryClient();
  const { me } = Route.useRouteContext();
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState("");
  const [tag, setTag] = useState("");
  const m = useMutation({
    mutationFn: () => api("/posts", { method: "POST", body: { mode, body, tag: tag.trim() } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["posts", mode] });
      setBody(""); setTag(""); setOpen(false); onPublished();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't post"),
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DialogTrigger asChild>
            <Button aria-label="New post" className="h-11 w-11 rounded-[8px] px-0 sm:w-auto sm:px-4">
              <PenLine strokeWidth={1.5} /><span className="hidden sm:inline">New post</span>
            </Button>
          </DialogTrigger>
        </TooltipTrigger>
        <TooltipContent>New post</TooltipContent>
      </Tooltip>
      <DialogContent className={cn("max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] overflow-y-auto rounded-[8px] bg-card p-5 sm:rounded-[8px] sm:p-6", mode === "friendship" ? "theme-friendship" : "theme-collaboration")}>
        <DialogHeader className="text-left">
          <DialogTitle className="font-sans tracking-normal">New post</DialogTitle>
          <DialogDescription>{MODE_LABEL[mode]} feed</DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-3">
          <PersonAvatar author={{ id: me.id, name: me.display_name, initials: initialsOf(me.display_name), avatarUrl: me.avatar_url, hue: 30, isDemo: false }} size={36} />
          <p className="min-w-0 truncate text-sm font-semibold">{me.display_name}</p>
        </div>
        <form onSubmit={(e) => { e.preventDefault(); if (body.trim() && !m.isPending) m.mutate(); }}>
          <label htmlFor="composer" className="sr-only">New post</label>
          <textarea id="composer" maxLength={LIMITS.postBody} value={body} onChange={(e) => setBody(e.target.value)} rows={5}
            placeholder={mode === "friendship" ? "What's on your mind?" : "What are you working on?"}
            className="w-full resize-none bg-transparent py-2 text-base leading-relaxed outline-hidden placeholder:text-muted-foreground" />
          <label htmlFor="post-topic" className="block text-xs font-medium text-muted-foreground">Topic (optional)</label>
          <input id="post-topic" value={tag} onChange={(e) => setTag(e.target.value.slice(0, LIMITS.postTag))} maxLength={LIMITS.postTag}
            className="mt-2 h-11 w-full rounded-[8px] border border-input bg-background px-3 text-sm outline-hidden placeholder:text-muted-foreground focus:ring-2 focus:ring-ring" />
          <div className="mt-5 flex justify-end border-t border-border pt-4">
            <Button type="submit" disabled={!body.trim() || m.isPending} className="h-11 rounded-[8px] px-5">
              <Send strokeWidth={1.5} /> {m.isPending ? "Posting…" : "Post"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function PostCard({
  post,
  authors,
  mode,
  preferredLang,
}: {
  post: Post;
  authors: Authors;
  mode: Mode;
  preferredLang: TranslateLang;
}) {
  const { me } = Route.useRouteContext();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [comment, setComment] = useState("");
  const author = resolveAuthor(authors, post.user_id);
  const refresh = () => qc.invalidateQueries({ queryKey: ["posts", mode] });
  const like = useMutation({ mutationFn: () => api(`/posts/${post.id}/like`, { method: "POST" }), onSuccess: refresh });
  const del = useMutation({ mutationFn: () => api(`/posts/${post.id}`, { method: "DELETE" }), onSuccess: refresh });
  const send = useMutation({
    mutationFn: () => api(`/posts/${post.id}/comments`, { method: "POST", body: { body: comment } }),
    onSuccess: () => { setComment(""); refresh(); },
  });
  return (
    <article className="py-6 sm:px-2">
      <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3">
        <PersonAvatar author={author} size={40} />
        <div className="min-w-0">
          <p className="truncate font-semibold">{author.name}</p>
          <p className="text-xs text-muted-foreground">{timeAgo(post.created_at)}{author.isDemo && " · demo member"}</p>
        </div>
      </div>
      {post.tag && <p className="mt-3 break-words text-xs font-medium text-primary">{post.tag}</p>}
      <p className="mt-3 whitespace-pre-wrap break-words text-[15px] leading-relaxed">{post.body}</p>
      <InlineTranslator itemId={`post:${post.id}`} text={post.body} targetLang={preferredLang} label="Translate post" />
      <div className="mt-2 flex items-center gap-1 text-sm text-muted-foreground">
        <Button variant="ghost" onClick={() => like.mutate()} aria-label={post.liked ? "Unlike post" : "Like post"} aria-pressed={post.liked} className={cn("h-11 gap-1.5 rounded-[8px] px-3 text-muted-foreground", post.liked && "text-primary")}>
          <Heart className={cn("h-4 w-4", post.liked && "fill-current")} strokeWidth={1.5} /> {post.like_count}
        </Button>
        <Button variant="ghost" aria-label="Comments" aria-expanded={open} onClick={() => setOpen(!open)} className="h-11 gap-1.5 rounded-[8px] px-3 text-muted-foreground">
          <MessageCircle className="h-4 w-4" strokeWidth={1.5} /> {post.comments.length}
        </Button>
        {post.user_id === me.id && (
          <Button variant="ghost" size="icon" onClick={() => del.mutate()} aria-label="Delete post" className="ml-auto h-11 w-11 rounded-[8px] text-muted-foreground">
            <Trash2 className="h-4 w-4" strokeWidth={1.5} />
          </Button>
        )}
      </div>
      {open && (
        <div className="mt-3 space-y-3 border-t border-border pt-3">
          {post.comments.map((c) => {
            const a = resolveAuthor(authors, c.user_id);
            return (
              <div key={c.id} className="flex gap-2">
                <PersonAvatar author={a} size={28} />
                <div className="min-w-0 flex-1 break-words rounded-[8px] bg-muted px-3 py-2 text-sm">
                  <span className="font-semibold">{a.name}</span> {c.body}
                  <InlineTranslator itemId={`comment:${c.id}`} text={c.body} targetLang={preferredLang} label="Translate" className="mt-1" />
                </div>
              </div>
            );
          })}
          <form onSubmit={(e) => { e.preventDefault(); if (comment.trim()) send.mutate(); }} className="flex gap-2">
            <input value={comment} onChange={(e) => setComment(e.target.value)} maxLength={LIMITS.comment} placeholder="Write a comment" aria-label="Write a comment"
              className="h-11 min-w-0 flex-1 rounded-[8px] border border-input bg-background px-3 text-sm outline-hidden focus:border-accent" />
            <Button type="submit" disabled={!comment.trim() || send.isPending} className="h-11 rounded-[8px] px-4">Reply</Button>
          </form>
        </div>
      )}
    </article>
  );
}
