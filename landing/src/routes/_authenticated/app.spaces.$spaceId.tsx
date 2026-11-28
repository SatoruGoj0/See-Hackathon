import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { CalendarPlus, ChevronLeft, Eye, Languages, MoreHorizontal, Send, Shuffle, Sparkle } from "lucide-react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { CreateMeetupDialog, type MeetupPrefill } from "@/components/see/CreateMeetupDialog";
import { MeetupCard } from "@/components/see/MeetupCard";
import { PersonAvatar } from "@/components/see/PersonAvatar";
import { SeeGuideMeetupSuggestions } from "@/components/see/SeeGuideMeetupSuggestions";
import { SpaceTour } from "@/components/see/SpaceTour";
import { api } from "@/lib/api";
import { gamesQuery, GUIDE_AUTHOR, resolveAuthor, spaceMeetupsQuery, spaceQuery, timeAgo, type Authors, type Game, type Meetup, type Mode, type Space, type TranslateLang, type TranslateResponse } from "@/lib/see";
import { formatLangName, needsTranslation, useTranslatePreferences } from "@/lib/translate";
import { useSpaceMessages } from "@/lib/use-space-messages";
import { LIMITS, TRANSLATE_LANGS } from "../../../shared/validation";
import { daySeed, ENCOURAGEMENT, pick, TOPICS, WOULD_YOU_RATHER } from "@/lib/seeguide";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/app/spaces/$spaceId")({
  head: () => ({ meta: [
    { title: "Space conversations | SEE" },
    { name: "description", content: "Chat, share ideas and play icebreaker games with your SEE Space." },
    { property: "og:title", content: "Space conversations | SEE" },
    { property: "og:description", content: "Chat, share ideas and play icebreaker games with your SEE Space." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: SpacePage,
});

function SpacePage() {
  const { spaceId } = Route.useParams();
  const { me } = Route.useRouteContext();
  const space = useQuery(spaceQuery(spaceId));
  const [tab, setTab] = useState<"chat" | "games">("chat");
  const [planOpen, setPlanOpen] = useState(false);
  const [meetupPrefill, setMeetupPrefill] = useState<MeetupPrefill | null>(null);
  const [showGuideIdeas, setShowGuideIdeas] = useState(false);

  const openPlanMeetup = (prefill: MeetupPrefill | null = null) => {
    setMeetupPrefill(prefill);
    setPlanOpen(true);
  };

  if (space.isPending) return <p className="text-muted-foreground">Loading Space…</p>;
  if (space.isError || !space.data.space) return <p>This Space isn't available. <Link to="/app/spaces" className="underline">Back to Spaces</Link></p>;
  const { space: s, memberIds, authors } = space.data;
  const members = memberIds.map((id) => resolveAuthor(authors, id));
  return (
    <div className={s.mode === "friendship" ? "theme-friendship" : "theme-collaboration"}>
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3">
        <Link to="/app/spaces" aria-label="Back to Spaces" className="inline-flex h-11 w-11 items-center justify-center rounded-full hover:bg-muted"><ChevronLeft strokeWidth={1.5} /></Link>
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-semibold">{s.name}</h1>
          <div className="mt-1 flex -space-x-2">
            {members.slice(0, 8).map((m) => <PersonAvatar key={m.id} author={m} size={26} className="border-2 border-background" />)}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => openPlanMeetup(null)}
            className="inline-flex h-10 items-center gap-1.5 rounded-full bg-primary px-3.5 text-xs font-semibold text-primary-foreground sm:px-4 sm:text-sm"
          >
            <CalendarPlus className="h-4 w-4" strokeWidth={1.75} />
            <span>Plan Meetup</span>
          </button>
          <SpaceMenu space={s} />
        </div>
      </div>
      {!me.space_tour_done && <SpaceTour />}
      <div className="mt-4 grid gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div role="tablist" className="inline-flex rounded-full bg-muted p-1">
              {(["chat", "games"] as const).map((t) => (
                <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
                  className={cn("h-9 rounded-full px-4 text-sm font-semibold", tab === t ? "bg-primary text-primary-foreground" : "text-muted-foreground")}>
                  {t === "chat" ? "Chat" : "Games"}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => {
                setTab("chat");
                setShowGuideIdeas((v) => !v);
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-full border border-border bg-card px-3.5 text-xs font-semibold text-primary hover:bg-muted"
            >
              <Sparkle className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>Ask SEEGuide for Meetup Ideas</span>
            </button>
          </div>
          {tab === "chat" ? (
            <Chat
              spaceId={spaceId}
              showGuideIdeas={showGuideIdeas}
              onCloseGuideIdeas={() => setShowGuideIdeas(false)}
              onPlanMeetup={() => openPlanMeetup(null)}
              onCustomizeSuggestion={(prefill) => openPlanMeetup(prefill)}
            />
          ) : (
            <Games spaceId={spaceId} />
          )}
        </div>
        <GuidePanel
          spaceId={spaceId}
          mode={s.mode}
          onPlay={() => setTab("games")}
          onPlanMeetup={() => openPlanMeetup(null)}
          onAskGuideIdeas={() => {
            setTab("chat");
            setShowGuideIdeas(true);
          }}
        />
      </div>
      <CreateMeetupDialog
        open={planOpen}
        onOpenChange={(open) => {
          setPlanOpen(open);
          if (!open) setMeetupPrefill(null);
        }}
        spaceId={spaceId}
        defaultIntention={s.mode}
        recommendedPartners={s.recommended_partners ?? []}
        prefill={meetupPrefill}
        onCreated={() => {
          setTab("chat");
          setShowGuideIdeas(false);
        }}
      />
    </div>
  );
}

/** Space options: clear the chat for yourself, or leave the Space. Both ask for confirmation. */
function SpaceMenu({ space }: { space: Space }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState<"clear" | "leave" | null>(null);
  const clear = useMutation({
    mutationFn: () => api(`/spaces/${space.id}/clear`, { method: "POST" }),
    onSuccess: async () => {
      setConfirm(null);
      await qc.resetQueries({ queryKey: ["messages", space.id] });
      toast.success("Chat cleared for you");
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't clear the chat"),
  });
  const leave = useMutation({
    mutationFn: () => api(`/spaces/${space.id}/leave`, { method: "POST" }),
    onSuccess: async () => {
      setConfirm(null);
      qc.removeQueries({ queryKey: ["space", space.id] });
      qc.removeQueries({ queryKey: ["messages", space.id] });
      qc.removeQueries({ queryKey: ["games", space.id] });
      await qc.invalidateQueries({ queryKey: ["my-spaces"] });
      await qc.invalidateQueries({ queryKey: ["posts"] });
      toast.success(`You left ${space.name}`);
      navigate({ to: "/app/spaces", replace: true });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't leave the Space"),
  });
  const pending = clear.isPending || leave.isPending;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button aria-label="Space options" className="inline-flex h-11 w-11 items-center justify-center rounded-full hover:bg-muted">
            <MoreHorizontal className="h-5 w-5" strokeWidth={1.5} />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setConfirm("clear")}>Clear chat for me</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setConfirm("leave")} className="text-destructive focus:text-destructive">Leave Space</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={confirm !== null} onOpenChange={(open) => { if (!open && !pending) setConfirm(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm === "leave" ? `Leave ${space.name}?` : "Clear chat for you?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === "leave"
                ? "You'll stop seeing this chat and its games, and we won't add you back automatically. Your messages stay visible to other members."
                : "Messages up to now disappear from your view. Other members still see them."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              onClick={(e) => { e.preventDefault(); if (confirm === "leave") leave.mutate(); else clear.mutate(); }}
              className={confirm === "leave" ? "bg-destructive text-destructive-foreground hover:bg-destructive/90" : undefined}
            >
              {pending ? "Working…" : confirm === "leave" ? "Leave Space" : "Clear chat"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

type MsgTranslation = {
  translatedText?: string;
  sourceLang?: string;
  alreadyInTargetLang?: boolean;
  showing: boolean;
  loading: boolean;
};

function Chat({
  spaceId,
  showGuideIdeas,
  onCloseGuideIdeas,
  onPlanMeetup,
  onCustomizeSuggestion,
}: {
  spaceId: string;
  showGuideIdeas: boolean;
  onCloseGuideIdeas: () => void;
  onPlanMeetup: () => void;
  onCustomizeSuggestion: (prefill: MeetupPrefill) => void;
}) {
  const { me } = Route.useRouteContext();
  const chat = useSpaceMessages(spaceId);
  const spaceMeetups = useQuery(spaceMeetupsQuery(spaceId));
  const { messages, authors } = chat;
  const [text, setText] = useState("");
  const { preferredLang, setPreferredLang, autoTranslateChat, setAutoTranslateChat } = useTranslatePreferences();
  const [msgTranslations, setMsgTranslations] = useState<Record<string, MsgTranslation>>({});
  const attemptedRef = useRef<Set<string>>(new Set());
  const scroller = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const lastId = useRef<string | undefined>(undefined);
  const heightBeforeOlder = useRef<number | null>(null);

  const meetupItems = spaceMeetups.data?.items ?? [];
  const meetupAuthors = useMemo(() => ({ ...authors, ...(spaceMeetups.data?.authors ?? {}) }), [authors, spaceMeetups.data?.authors]);
  const meetupsById = useMemo(() => {
    const map = new Map<string, Meetup>();
    for (const m of meetupItems) map.set(m.id, m);
    return map;
  }, [meetupItems]);
  const activeMeetup = meetupItems.find((m) => m.status === "scheduled");
  const shouldShowGuideCard = showGuideIdeas || (spaceMeetups.isSuccess && !activeMeetup);

  // Keep the view steady: jump to the bottom for new messages (if the reader was there, or sent it),
  // and keep the reading position when older messages are added on top.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const newest = messages[messages.length - 1];
    if (heightBeforeOlder.current !== null && newest?.id === lastId.current) {
      el.scrollTop += el.scrollHeight - heightBeforeOlder.current;
      heightBeforeOlder.current = null;
    } else if (newest && newest.id !== lastId.current && (nearBottom.current || newest.user_id === me.id || lastId.current === undefined)) {
      el.scrollTop = el.scrollHeight;
    }
    lastId.current = newest?.id;
  }, [messages, me.id]);

  const loadOlder = () => {
    heightBeforeOlder.current = scroller.current?.scrollHeight ?? null;
    void chat.fetchNextPage();
  };

  const send = useMutation({
    mutationFn: (body: string) => api(`/spaces/${spaceId}/messages`, { method: "POST", body: { body } }),
    onSuccess: () => { setText(""); nearBottom.current = true; void chat.poll(); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Message not sent"),
  });

  async function translateMessage(messageId: string, body: string, lang: TranslateLang, silent = false) {
    const cacheKey = `${messageId}:${lang}`;
    if (attemptedRef.current.has(cacheKey)) return;
    attemptedRef.current.add(cacheKey);
    setMsgTranslations((prev) => ({ ...prev, [cacheKey]: { showing: false, loading: true } }));

    try {
      const res = await api<TranslateResponse>("/translate", {
        method: "POST",
        body: { text: body, targetLang: lang },
      });
      setMsgTranslations((prev) => ({
        ...prev,
        [cacheKey]: {
          translatedText: res.translatedText,
          sourceLang: res.sourceLang,
          alreadyInTargetLang: res.alreadyInTargetLang,
          showing: !res.alreadyInTargetLang,
          loading: false,
        },
      }));
    } catch (e) {
      attemptedRef.current.delete(cacheKey);
      setMsgTranslations((prev) => {
        const next = { ...prev };
        delete next[cacheKey];
        return next;
      });
      if (!silent) {
        toast.error(e instanceof Error ? e.message : "Translation service temporarily unavailable");
      }
    }
  }

  function handleToggleMessageTranslation(messageId: string, body: string) {
    const cacheKey = `${messageId}:${preferredLang}`;
    const existing = msgTranslations[cacheKey];
    if (existing?.translatedText) {
      setMsgTranslations((prev) => ({
        ...prev,
        [cacheKey]: { ...existing, showing: !existing.showing },
      }));
      return;
    }
    void translateMessage(messageId, body, preferredLang, false);
  }

  useEffect(() => {
    if (!autoTranslateChat) return;
    for (const m of messages) {
      if (m.kind === "meetup" || m.user_id === me.id) continue;
      if (!needsTranslation(m.body, preferredLang)) continue;
      const cacheKey = `${m.id}:${preferredLang}`;
      if (attemptedRef.current.has(cacheKey)) continue;
      void translateMessage(m.id, m.body, preferredLang, true);
    }
  }, [autoTranslateChat, messages, preferredLang, me.id]);

  return (
    <div className="space-y-3">
      {shouldShowGuideCard && (
        <SeeGuideMeetupSuggestions
          spaceId={spaceId}
          onCustomize={onCustomizeSuggestion}
          onScheduled={onCloseGuideIdeas}
        />
      )}
      <div className="flex h-[calc(100vh-260px)] min-h-[420px] flex-col rounded-3xl border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Languages className="h-3.5 w-3.5 text-primary" strokeWidth={1.75} />
            <span className="font-semibold text-foreground">Translate chat to</span>
            <select
              value={preferredLang}
              onChange={(e) => setPreferredLang(e.target.value as TranslateLang)}
              aria-label="Preferred translation language"
              className="h-7 rounded-full border border-border bg-background px-2.5 text-xs font-semibold text-foreground outline-hidden focus:border-accent"
            >
              {TRANSLATE_LANGS.map((lang) => (
                <option key={lang} value={lang}>
                  {lang.toUpperCase()}
                </option>
              ))}
            </select>
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-muted-foreground">
            <span>Auto-translate</span>
            <Switch
              checked={autoTranslateChat}
              onCheckedChange={setAutoTranslateChat}
              aria-label="Auto-translate incoming messages"
            />
          </label>
        </div>
        {activeMeetup && (
          <div className="border-b border-border bg-tint/40 p-3">
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-widest text-primary">Active Space Meetup</p>
            <MeetupCard meetup={activeMeetup} authors={meetupAuthors} compact />
          </div>
        )}
      <div
        ref={scroller}
        onScroll={(e) => { const el = e.currentTarget; nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}
        className="flex-1 space-y-3 overflow-y-auto p-4"
      >
        {chat.hasNextPage && (
          <div className="flex justify-center">
            <button onClick={loadOlder} disabled={chat.isFetchingNextPage} className="h-9 rounded-full px-4 text-sm font-semibold text-muted-foreground hover:bg-muted disabled:opacity-60">
              {chat.isFetchingNextPage ? "Loading…" : "Load earlier messages"}
            </button>
          </div>
        )}
        {chat.isPending && <p className="text-sm text-muted-foreground">Loading messages…</p>}
        {chat.isError && <p className="text-sm text-destructive">Couldn't load messages.</p>}
        {chat.isSuccess && messages.length === 0 && <p className="text-sm text-muted-foreground">No messages yet. Say hello.</p>}
        {messages.map((m) => {
          if (m.kind === "meetup") {
            const linked = m.meetup_id ? meetupsById.get(m.meetup_id) : undefined;
            const by = m.user_id ? resolveAuthor(authors, m.user_id).name : "Someone";
            return (
              <div key={m.id} className="space-y-1.5">
                <p className="text-xs text-muted-foreground">{by} planned a meetup · {timeAgo(m.created_at)}</p>
                {linked ? (
                  <MeetupCard meetup={linked} authors={meetupAuthors} compact />
                ) : (
                  <div className="rounded-2xl border border-border bg-tint/40 p-3 text-sm">{m.body}</div>
                )}
              </div>
            );
          }
          const cacheKey = `${m.id}:${preferredLang}`;
          const tr = msgTranslations[cacheKey];
          const mine = m.user_id === me.id;
          const canTranslate = !mine && !tr?.alreadyInTargetLang && needsTranslation(m.body, preferredLang);
          if (m.kind === "guide") {
            const by = m.user_id ? resolveAuthor(authors, m.user_id).name : null;
            return (
              <div key={m.id} className="rounded-2xl bg-tint p-4 text-sm">
                <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-widest text-primary"><Sparkle className="h-3.5 w-3.5" strokeWidth={1.5} /> SEEGuide{by && ` · shared by ${by}`}</p>
                <p className="mt-1.5 leading-relaxed">{m.body}</p>
                {tr?.showing && tr.translatedText && !tr.alreadyInTargetLang && (
                  <p className="mt-2 border-t border-border/60 pt-2 text-xs leading-relaxed text-foreground/90">{tr.translatedText}</p>
                )}
                {canTranslate && (
                  <button
                    type="button"
                    disabled={tr?.loading}
                    onClick={() => handleToggleMessageTranslation(m.id, m.body)}
                    className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium text-primary underline-offset-2 hover:underline disabled:opacity-60"
                  >
                    {tr?.loading
                      ? "Translating…"
                      : tr?.showing
                        ? `Translated from ${formatLangName(tr.sourceLang ?? "auto")} · Show original`
                        : "Translate"}
                  </button>
                )}
              </div>
            );
          }
          const a = m.user_id ? resolveAuthor(authors, m.user_id) : GUIDE_AUTHOR;
          return (
            <div key={m.id} className={cn("flex gap-2", mine && "flex-row-reverse")}>
              <PersonAvatar author={a} size={32} />
              <div className={cn("max-w-[78%] min-w-0", mine && "text-right")}>
                <p className="text-xs text-muted-foreground">{mine ? "You" : a.name} · {timeAgo(m.created_at)}{m.kind === "intro" && " · intro"}</p>
                <div className={cn("mt-1 inline-block rounded-2xl px-4 py-2.5 text-left text-sm leading-relaxed", mine ? "bg-primary text-primary-foreground" : "bg-muted")}>
                  <p className="whitespace-pre-wrap">{m.body}</p>
                  {tr?.showing && tr.translatedText && !tr.alreadyInTargetLang && (
                    <div className="mt-2 border-t border-border/60 pt-2 text-xs leading-relaxed text-foreground/85">
                      <p className="whitespace-pre-wrap">{tr.translatedText}</p>
                    </div>
                  )}
                </div>
                {canTranslate && (
                  <div className="mt-1">
                    <button
                      type="button"
                      disabled={tr?.loading}
                      onClick={() => handleToggleMessageTranslation(m.id, m.body)}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:opacity-60"
                    >
                      {tr?.loading
                        ? "Translating…"
                        : tr?.showing
                          ? `Translated from ${formatLangName(tr.sourceLang ?? "auto")} · Show original`
                          : "Translate"}
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); if (text.trim() && !send.isPending) send.mutate(text.trim()); }} className="flex gap-2 border-t border-border p-3">
        <button
          type="button"
          onClick={onPlanMeetup}
          aria-label="Plan Meetup"
          title="Plan Meetup"
          className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-border bg-background text-foreground hover:bg-muted"
        >
          <CalendarPlus className="h-5 w-5" strokeWidth={1.5} />
        </button>
        <input value={text} onChange={(e) => setText(e.target.value)} maxLength={LIMITS.message} placeholder="Message your Space" aria-label="Message your Space"
          className="h-12 min-w-0 flex-1 rounded-full border border-input bg-background px-5 outline-hidden focus:border-accent" />
        <button disabled={!text.trim() || send.isPending} aria-label="Send" className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground disabled:opacity-40">
          <Send className="h-5 w-5" strokeWidth={1.5} />
        </button>
      </form>
      </div>
    </div>
  );
}

function GuidePanel({
  spaceId,
  mode,
  onPlay,
  onPlanMeetup,
  onAskGuideIdeas,
}: {
  spaceId: string;
  mode: Mode;
  onPlay: () => void;
  onPlanMeetup: () => void;
  onAskGuideIdeas: () => void;
}) {
  const qc = useQueryClient();
  const [offset, setOffset] = useState(0);
  const topic = pick(TOPICS[mode], daySeed() + offset);
  const nudge = pick(ENCOURAGEMENT[mode], daySeed());
  const share = useMutation({
    mutationFn: (body: string) => api(`/spaces/${spaceId}/messages`, { method: "POST", body: { body, kind: "guide" } }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["messages", spaceId] }); toast.success("Shared with your Space"); },
  });
  return (
    <aside className="space-y-4">
      <div className="rounded-3xl border border-border bg-card p-5">
        <p className="text-xs font-semibold uppercase tracking-widest text-primary">Topic of the day</p>
        <p className="mt-3 font-display text-lg leading-snug">{topic}</p>
        <div className="mt-4 flex gap-2">
          <button onClick={() => share.mutate(topic)} className="h-10 flex-1 rounded-full bg-primary text-sm font-semibold text-primary-foreground">Share in chat</button>
          <button onClick={() => setOffset(offset + 1)} aria-label="Another topic" className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-border"><Shuffle className="h-4 w-4" strokeWidth={1.5} /></button>
        </div>
      </div>
      <div className="rounded-3xl bg-tint p-5">
        <p className="text-xs font-semibold uppercase tracking-widest text-primary">SEEGuide says</p>
        <p className="mt-2 text-sm leading-relaxed">{nudge}</p>
        <div className="mt-3 flex flex-wrap gap-3">
          <button onClick={onAskGuideIdeas} className="text-sm font-semibold text-primary underline-offset-4 hover:underline">
            Ask SEEGuide for meetup ideas
          </button>
          <button onClick={onPlanMeetup} className="text-sm font-semibold text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
            Custom meetup
          </button>
        </div>
      </div>
      <button onClick={onPlay} className="w-full rounded-3xl border border-border bg-card p-5 text-left hover:bg-muted">
        <span><span className="block font-semibold">Play a game</span><span className="text-sm text-muted-foreground">Two Truths and a Lie, Would You Rather</span></span>
      </button>
    </aside>
  );
}

function Games({ spaceId }: { spaceId: string }) {
  const games = useQuery(gamesQuery(spaceId));
  const authors = games.data?.authors;
  return (
    <div className="space-y-4">
      <NewTwoTruths spaceId={spaceId} />
      <NewWouldYouRather spaceId={spaceId} />
      {games.data?.items.map((g) => <GameCard key={g.id} game={g} spaceId={spaceId} authors={authors} />)}
      {games.data?.items.length === 0 && <p className="text-sm text-muted-foreground">No games yet. Start one above.</p>}
    </div>
  );
}

function NewTwoTruths({ spaceId }: { spaceId: string }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [opts, setOpts] = useState(["", "", ""]);
  const [lie, setLie] = useState<number | null>(null);
  const m = useMutation({
    mutationFn: () => api(`/spaces/${spaceId}/games`, { method: "POST", body: { type: "two_truths", options: opts, lie_index: lie } }),
    onSuccess: () => { setOpts(["", "", ""]); setLie(null); setOpen(false); qc.invalidateQueries({ queryKey: ["games", spaceId] }); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't start game"),
  });
  if (!open) return <button onClick={() => setOpen(true)} className="h-12 w-full rounded-full bg-primary font-semibold text-primary-foreground">Start Two Truths and a Lie</button>;
  return (
    <div className="rounded-3xl border border-border bg-card p-5">
      <p className="font-semibold">Two Truths and a Lie</p>
      <p className="text-sm text-muted-foreground">Write three statements about yourself, then mark the lie.</p>
      <div className="mt-4 space-y-2">
        {opts.map((o, i) => (
          <div key={i} className="flex gap-2">
            <input value={o} onChange={(e) => setOpts(opts.map((x, j) => (j === i ? e.target.value : x)))} placeholder={`Statement ${i + 1}`} aria-label={`Statement ${i + 1}`}
              className="h-11 min-w-0 flex-1 rounded-2xl border border-input bg-background px-4 text-sm outline-hidden focus:border-accent" />
            <button onClick={() => setLie(i)} aria-pressed={lie === i} className={cn("h-11 shrink-0 rounded-2xl px-3 text-xs font-semibold", lie === i ? "bg-terracotta text-primary-foreground" : "bg-muted")}>Lie</button>
          </div>
        ))}
      </div>
      <div className="mt-4 flex gap-2">
        <button disabled={opts.some((o) => !o.trim()) || lie === null || m.isPending} onClick={() => m.mutate()} className="h-10 rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground disabled:opacity-40">Post game</button>
        <button onClick={() => setOpen(false)} className="h-10 rounded-full px-4 text-sm font-semibold text-muted-foreground">Cancel</button>
      </div>
    </div>
  );
}

function NewWouldYouRather({ spaceId }: { spaceId: string }) {
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: () => {
      const pair = WOULD_YOU_RATHER[Math.floor(Math.random() * WOULD_YOU_RATHER.length)]!;
      return api(`/spaces/${spaceId}/games`, { method: "POST", body: { type: "would_you_rather", options: pair } });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["games", spaceId] }),
  });
  return <button onClick={() => m.mutate()} className="h-12 w-full rounded-full border border-border bg-card font-semibold">Ask a Would You Rather</button>;
}

function GameCard({ game, spaceId, authors }: { game: Game; spaceId: string; authors: Authors | undefined }) {
  const { me } = Route.useRouteContext();
  const qc = useQueryClient();
  const author = resolveAuthor(authors, game.user_id);
  const mine = game.user_id === me.id;
  const myVote = game.votes.find((v) => v.user_id === me.id)?.choice;
  const refresh = () => qc.invalidateQueries({ queryKey: ["games", spaceId] });
  const vote = useMutation({ mutationFn: (choice: number) => api(`/games/${game.id}/vote`, { method: "POST", body: { choice } }), onSuccess: refresh, onError: (e) => toast.error(e instanceof Error ? e.message : "Vote not saved") });
  const reveal = useMutation({ mutationFn: () => api(`/games/${game.id}/reveal`, { method: "POST" }), onSuccess: refresh });
  const isTT = game.type === "two_truths";
  return (
    <div className="rounded-3xl border border-border bg-card p-5">
      <div className="flex items-center gap-2">
        <PersonAvatar author={author} size={28} />
        <p className="min-w-0 truncate text-sm"><span className="font-semibold">{mine ? "You" : author.name}</span> · {isTT ? "Two Truths and a Lie" : "Would You Rather"}</p>
      </div>
      <p className="mt-3 text-sm text-muted-foreground">{isTT ? (game.revealed ? "The lie is revealed." : mine ? "Waiting for votes. Reveal when ready." : "Which one is the lie?") : "Pick one."}</p>
      <div className="mt-3 space-y-2">
        {game.options.map((o, i) => {
          const count = game.votes.filter((v) => v.choice === i).length;
          const isLie = game.lie_index === i;
          return (
            <button key={i} disabled={mine || (isTT && game.revealed)} onClick={() => vote.mutate(i)}
              className={cn("flex w-full items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-left text-sm transition-colors",
                myVote === i ? "border-primary bg-tint" : "border-border",
                game.revealed && isLie && "border-terracotta bg-terracotta/15")}>
              <span className="min-w-0">{o}</span>
              <span className="shrink-0 text-xs font-semibold text-muted-foreground">
                {game.revealed && isLie ? "Lie · " : mine && isLie && !game.revealed ? "Your lie · " : ""}{count} vote{count === 1 ? "" : "s"}
              </span>
            </button>
          );
        })}
      </div>
      {isTT && mine && !game.revealed && (
        <button onClick={() => reveal.mutate()} className="mt-3 inline-flex h-10 items-center gap-2 rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground"><Eye className="h-4 w-4" strokeWidth={1.5} /> Reveal the lie</button>
      )}
    </div>
  );
}
