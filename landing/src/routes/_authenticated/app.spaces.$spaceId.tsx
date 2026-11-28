import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { CalendarCheck, CalendarPlus, ChevronLeft, Eye, Languages, MoreHorizontal, PanelRight, Send, Shuffle, Sparkle } from "lucide-react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { CreateMeetupDialog, type MeetupPrefill } from "@/components/see/CreateMeetupDialog";
import { MeetupCard } from "@/components/see/MeetupCard";
import { PersonAvatar } from "@/components/see/PersonAvatar";
import { SeeGuideMeetupSuggestions } from "@/components/see/SeeGuideMeetupSuggestions";
import { SpaceTour } from "@/components/see/SpaceTour";
import { api } from "@/lib/api";
import { gamesQuery, GUIDE_AUTHOR, MODE_LABEL, resolveAuthor, spaceMeetupsQuery, spaceQuery, timeAgo, type Author, type Authors, type Game, type Meetup, type Mode, type Space, type TranslateLang, type TranslateResponse } from "@/lib/see";
import { formatLangName, needsTranslation, useTranslatePreferences } from "@/lib/translate";
import { useSpaceMessages } from "@/lib/use-space-messages";
import { usePreferences } from "@/lib/preferences";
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

type PanelTab = "guide" | "meetups" | "games" | "people";
const PANEL_TABS: { key: PanelTab; label: string }[] = [
  { key: "guide", label: "SEE Guide" },
  { key: "meetups", label: "Meetups" },
  { key: "games", label: "Games" },
  { key: "people", label: "People" },
];

/**
 * A Space is chat first. Everything else (SEE Guide, meetups, games, members) lives in a panel:
 * beside the chat on wide screens, in a sheet from the bottom on phones.
 */
function SpacePage() {
  const { spaceId } = Route.useParams();
  const { me } = Route.useRouteContext();
  const space = useQuery(spaceQuery(spaceId));
  const [tab, setTab] = useState<PanelTab>("guide");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  const [meetupPrefill, setMeetupPrefill] = useState<MeetupPrefill | null>(null);

  const openPlanMeetup = (prefill: MeetupPrefill | null = null) => {
    setMeetupPrefill(prefill);
    setSheetOpen(false);
    setPlanOpen(true);
  };
  const openPanel = (t: PanelTab) => {
    setTab(t);
    // On wide screens the panel is already beside the chat; the sheet is for phones and tablets.
    if (!window.matchMedia("(min-width: 1024px)").matches) setSheetOpen(true);
  };

  if (space.isPending) return <p className="text-muted-foreground">Loading Space…</p>;
  if (space.isError || !space.data.space) return <p>This Space isn't available. <Link to="/app/spaces" className="underline">Back to Spaces</Link></p>;
  const { space: s, memberIds, authors } = space.data;
  const members = memberIds.map((id) => resolveAuthor(authors, id));

  const panel = (
    <SpacePanel
      spaceId={spaceId}
      mode={s.mode}
      tab={tab}
      onTab={setTab}
      members={members}
      onPlanMeetup={openPlanMeetup}
      onShared={() => setSheetOpen(false)}
    />
  );

  return (
    <div className={cn(
      "flex h-[calc(100dvh-var(--app-header-height)-1.5rem)] flex-col md:h-[calc(100dvh-var(--app-header-height)-3rem)]",
      s.mode === "friendship" ? "theme-friendship" : "theme-collaboration",
    )}>
      <div className="flex items-center gap-1.5">
        <Link to="/app/spaces" aria-label="Back to Spaces" className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-muted"><ChevronLeft strokeWidth={1.5} /></Link>
        <button type="button" onClick={() => openPanel("people")} className="flex min-w-0 flex-1 items-center gap-3 rounded-2xl px-1 py-1 text-left hover:bg-muted/60">
          <div className="flex shrink-0 -space-x-2">
            {members.slice(0, 3).map((m) => <PersonAvatar key={m.id} author={m} size={30} className="border-2 border-background" />)}
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-lg font-semibold leading-tight">{s.name}</h1>
            <p className="truncate text-xs text-muted-foreground">{members.length} {members.length === 1 ? "member" : "members"} · {MODE_LABEL[s.mode]}</p>
          </div>
        </button>
        <button type="button" onClick={() => openPanel("guide")} aria-label="SEE Guide, meetups and games"
          className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm font-semibold text-primary hover:bg-muted lg:hidden">
          <PanelRight className="h-5 w-5" strokeWidth={1.5} />
          <span>More</span>
        </button>
        <SpaceMenu space={s} />
      </div>
      {!me.space_tour_done && <SpaceTour />}

      <div className="mt-3 grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Chat spaceId={spaceId} onPlanMeetup={() => openPlanMeetup(null)} onOpenMeetups={() => openPanel("meetups")} />
        <aside aria-label="Space panel" className="hidden min-h-0 flex-col overflow-hidden rounded-3xl border border-border bg-card lg:flex">
          {panel}
        </aside>
      </div>

      <Dialog open={sheetOpen} onOpenChange={setSheetOpen}>
        <DialogContent className="bottom-0 left-0 top-auto flex h-[85dvh] max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-t-3xl border-x-0 border-b-0 p-0 data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom data-[state=closed]:zoom-out-100 data-[state=open]:zoom-in-100 sm:rounded-b-none lg:hidden">
          <DialogTitle className="sr-only">{s.name}: SEE Guide, meetups, games and people</DialogTitle>
          <div className={cn("flex min-h-0 flex-1 flex-col", s.mode === "friendship" ? "theme-friendship" : "theme-collaboration")}>
            {/* Room on the right for the sheet's close button */}
            <p className="flex h-14 shrink-0 items-center truncate pl-5 pr-14 font-semibold">{s.name}</p>
            {panel}
          </div>
        </DialogContent>
      </Dialog>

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

function Chat({ spaceId, onPlanMeetup, onOpenMeetups }: { spaceId: string; onPlanMeetup: () => void; onOpenMeetups: () => void }) {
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
  const nextMeetup = meetupItems.find((m) => m.status === "scheduled");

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

  const prefs = usePreferences();
  // The message box grows with its text, up to max-h-40, then scrolls.
  const composer = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = composer.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);
  // Opening the chat marks it read on the server; refresh the unread badges.
  const qcChat = useQueryClient();
  const loaded = chat.isSuccess;
  useEffect(() => {
    if (loaded) void qcChat.invalidateQueries({ queryKey: ["notifications"] });
  }, [loaded, spaceId, qcChat]);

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
    <section aria-label="Chat" className="flex min-h-0 flex-col overflow-hidden rounded-3xl border border-border bg-card">
      {nextMeetup && (
        <button type="button" onClick={onOpenMeetups}
          className="flex w-full shrink-0 items-center gap-2.5 border-b border-border bg-tint/50 px-4 py-2.5 text-left text-sm hover:bg-tint">
          <CalendarCheck className="h-4 w-4 shrink-0 text-primary" strokeWidth={1.75} />
          <span className="min-w-0 flex-1 truncate">
            <span className="font-semibold">{nextMeetup.title}</span>
            <span className="text-muted-foreground"> · {shortWhen(nextMeetup.starts_at)} · {nextMeetup.venue_name}</span>
          </span>
          <span className="shrink-0 text-xs font-semibold text-primary">{nextMeetup.attendee_count} going</span>
        </button>
      )}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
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
      <div
        ref={scroller}
        onScroll={(e) => { const el = e.currentTarget; nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}
        className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-3 py-4 sm:px-4"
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
        {chat.isSuccess && messages.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">No messages yet. Say hello.</p>}
        {messages.map((m, i) => {
          if (m.kind === "meetup") {
            const linked = m.meetup_id ? meetupsById.get(m.meetup_id) : undefined;
            const by = m.user_id ? resolveAuthor(authors, m.user_id).name : "Someone";
            return (
              <div key={m.id} className="space-y-1.5 py-1">
                <p className="text-center text-xs text-muted-foreground">{by} planned a meetup · {timeAgo(m.created_at)}</p>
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
              <div key={m.id} className="mx-auto max-w-[92%] rounded-2xl bg-tint px-4 py-3 text-sm">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-primary"><Sparkle className="h-3.5 w-3.5" strokeWidth={1.5} /> SEE Guide{by && ` · shared by ${by}`}</p>
                <p className="mt-1 leading-relaxed">{m.body}</p>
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
          // Consecutive messages from the same person are grouped: one avatar and name per run.
          const prev = messages[i - 1];
          const grouped = prev && prev.user_id === m.user_id && (prev.kind === "text" || prev.kind === "intro");
          return (
            <div key={m.id} className={cn("flex items-end gap-2", mine && "flex-row-reverse", grouped && "-mt-1.5")}>
              {mine ? null : grouped ? <span className="w-7 shrink-0" /> : <PersonAvatar author={a} size={28} />}
              <div className={cn("flex max-w-[80%] min-w-0 flex-col", mine ? "items-end" : "items-start")}>
                {!grouped && (
                  <p className="mb-0.5 px-1 text-xs text-muted-foreground">
                    {!mine && <span className="font-semibold">{a.name} · </span>}{timeAgo(m.created_at)}{m.kind === "intro" && " · intro"}
                  </p>
                )}
                <div className={cn("rounded-2xl px-3.5 py-2 text-sm leading-relaxed",
                  mine ? "rounded-br-md bg-primary text-primary-foreground" : "rounded-bl-md bg-muted")}>
                  <p className="whitespace-pre-wrap">{m.body}</p>
                  {tr?.showing && tr.translatedText && !tr.alreadyInTargetLang && (
                    <div className="mt-2 border-t border-border/60 pt-2 text-xs leading-relaxed text-foreground/85">
                      <p className="whitespace-pre-wrap">{tr.translatedText}</p>
                    </div>
                  )}
                </div>
                {canTranslate && (
                  <div className="mt-1 px-1">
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
      <form onSubmit={(e) => { e.preventDefault(); if (text.trim() && !send.isPending) send.mutate(text.trim()); }} className="flex shrink-0 items-end gap-2 border-t border-border p-2.5">
        <button type="button" onClick={onPlanMeetup} aria-label="Plan a meetup" title="Plan a meetup"
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">
          <CalendarPlus className="h-5 w-5" strokeWidth={1.5} />
        </button>
        <textarea ref={composer} value={text} onChange={(e) => setText(e.target.value)} maxLength={LIMITS.message} placeholder="Message" aria-label="Message your Space"
          rows={1} enterKeyHint={prefs.enterToSend ? "send" : "enter"}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            const sendKey = prefs.enterToSend ? !e.shiftKey : e.ctrlKey || e.metaKey;
            if (!sendKey) return;
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }}
          className="max-h-40 min-h-11 min-w-0 flex-1 resize-none rounded-3xl border border-input bg-background px-4 py-2.5 text-[16px] leading-6 outline-hidden focus:border-accent sm:text-sm" />
        <button disabled={!text.trim() || send.isPending} aria-label="Send" className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground disabled:opacity-40">
          <Send className="h-5 w-5" strokeWidth={1.5} />
        </button>
      </form>
    </section>
  );
}

function shortWhen(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(d);
}

function SpacePanel({
  spaceId, mode, tab, onTab, members, onPlanMeetup, onShared,
}: {
  spaceId: string;
  mode: Mode;
  tab: PanelTab;
  onTab: (t: PanelTab) => void;
  members: Author[];
  onPlanMeetup: (prefill?: MeetupPrefill | null) => void;
  onShared: () => void;
}) {
  return (
    <>
      <div role="tablist" aria-label="Space panel" className="flex shrink-0 gap-1 border-b border-border px-2 pt-2">
        {PANEL_TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => onTab(t.key)}
            className={cn("relative h-11 flex-1 rounded-t-xl px-2 text-sm font-semibold",
              tab === t.key ? "text-primary after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-full after:bg-primary" : "text-muted-foreground hover:text-foreground")}>
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" className="min-h-0 flex-1 overflow-y-auto p-4">
        {tab === "guide" && <GuideTab spaceId={spaceId} mode={mode} onPlanMeetup={onPlanMeetup} onShared={onShared} />}
        {tab === "meetups" && <MeetupsTab spaceId={spaceId} onPlanMeetup={() => onPlanMeetup(null)} />}
        {tab === "games" && <Games spaceId={spaceId} />}
        {tab === "people" && <PeopleTab members={members} />}
      </div>
    </>
  );
}

function GuideTab({
  spaceId, mode, onPlanMeetup, onShared,
}: {
  spaceId: string;
  mode: Mode;
  onPlanMeetup: (prefill?: MeetupPrefill | null) => void;
  onShared: () => void;
}) {
  const qc = useQueryClient();
  const [offset, setOffset] = useState(0);
  const [ideas, setIdeas] = useState(false);
  const topic = pick(TOPICS[mode], daySeed() + offset);
  const nudge = pick(ENCOURAGEMENT[mode], daySeed());
  const share = useMutation({
    mutationFn: (body: string) => api(`/spaces/${spaceId}/messages`, { method: "POST", body: { body, kind: "guide" } }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["messages", spaceId] }); toast.success("Shared with your Space"); onShared(); },
  });
  return (
    <div className="space-y-4">
      <div className="rounded-2xl bg-tint p-4">
        <p className="text-xs font-semibold text-primary">Topic of the day</p>
        <p className="mt-2 text-base font-medium leading-snug">{topic}</p>
        <div className="mt-3 flex gap-2">
          <button onClick={() => share.mutate(topic)} disabled={share.isPending} className="h-10 flex-1 rounded-full bg-primary text-sm font-semibold text-primary-foreground disabled:opacity-60">Share in chat</button>
          <button onClick={() => setOffset(offset + 1)} aria-label="Another topic" className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-border bg-card"><Shuffle className="h-4 w-4" strokeWidth={1.5} /></button>
        </div>
      </div>
      <p className="px-1 text-sm leading-relaxed text-muted-foreground">{nudge}</p>
      {ideas ? (
        <SeeGuideMeetupSuggestions spaceId={spaceId} onCustomize={(prefill) => onPlanMeetup(prefill)} onScheduled={() => setIdeas(false)} />
      ) : (
        <div className="flex flex-col gap-2">
          <button onClick={() => setIdeas(true)} className="inline-flex h-11 items-center justify-center gap-2 rounded-full border border-border bg-card text-sm font-semibold text-primary hover:bg-muted">
            <Sparkle className="h-4 w-4" strokeWidth={1.75} /> Meetup ideas from SEE Guide
          </button>
          <button onClick={() => onPlanMeetup(null)} className="h-11 rounded-full text-sm font-semibold text-muted-foreground hover:bg-muted hover:text-foreground">
            Plan your own meetup
          </button>
        </div>
      )}
    </div>
  );
}

function MeetupsTab({ spaceId, onPlanMeetup }: { spaceId: string; onPlanMeetup: () => void }) {
  const meetups = useQuery(spaceMeetupsQuery(spaceId));
  const items = meetups.data?.items ?? [];
  return (
    <div className="space-y-3">
      <button onClick={onPlanMeetup} className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-full bg-primary text-sm font-semibold text-primary-foreground">
        <CalendarPlus className="h-4 w-4" strokeWidth={1.75} /> Plan a meetup
      </button>
      {meetups.isPending && <p className="text-sm text-muted-foreground">Loading meetups…</p>}
      {meetups.isError && <p className="text-sm text-destructive">Couldn't load meetups.</p>}
      {meetups.isSuccess && items.length === 0 && <p className="text-sm text-muted-foreground">No meetups yet. Plan one, or ask SEE Guide for ideas.</p>}
      {items.map((m) => <MeetupCard key={m.id} meetup={m} authors={meetups.data?.authors} compact />)}
    </div>
  );
}

function PeopleTab({ members }: { members: Author[] }) {
  const { me } = Route.useRouteContext();
  return (
    <ul className="space-y-1">
      {members.map((m) => (
        <li key={m.id} className="flex items-center gap-3 rounded-2xl px-2 py-2">
          <PersonAvatar author={m} size={40} />
          <span className="min-w-0 truncate font-medium">{m.id === me.id ? `${m.name} (you)` : m.name}</span>
        </li>
      ))}
    </ul>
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
