import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AtSign, CalendarCheck, CalendarPlus, ChevronLeft, Eye, Languages, MoreHorizontal, PanelRight, Send, Shuffle, Sparkle } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { CreateMeetupDialog, type MeetupPrefill } from "@/components/see/CreateMeetupDialog";
import { MeetupCard } from "@/components/see/MeetupCard";
import { PersonAvatar } from "@/components/see/PersonAvatar";
import { SeeGuideMeetupSuggestions } from "@/components/see/SeeGuideMeetupSuggestions";
import { SpaceTour } from "@/components/see/SpaceTour";
import { api } from "@/lib/api";
import { gamesQuery, GUIDE_AUTHOR, resolveAuthor, spaceMeetupsQuery, spaceQuery, type Author, type Authors, type Game, type Meetup, type Mode, type Space, type TranslateLang, type TranslateResponse } from "@/lib/see";
import { formatLangName, needsTranslation, useTranslatePreferences } from "@/lib/translate";
import { applyMention, filterMentionCandidates, findActiveMention, mentionsUser, parseMentions } from "@/lib/mentions";
import { useSpaceMessages } from "@/lib/use-space-messages";
import { usePreferences } from "@/lib/preferences";
import { LIMITS, TRANSLATE_LANGS } from "../../../shared/validation";
import { daySeed, ENCOURAGEMENT, pick, TOPICS, WOULD_YOU_RATHER } from "@/lib/seeguide";
import { cn } from "@/lib/utils";
import { formatWhen, timeAgo, useT } from "@/i18n";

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
const PANEL_TABS: { key: PanelTab; label: "space.tabGuide" | "space.tabMeetups" | "space.tabGames" | "space.tabPeople" }[] = [
  { key: "guide", label: "space.tabGuide" },
  { key: "meetups", label: "space.tabMeetups" },
  { key: "games", label: "space.tabGames" },
  { key: "people", label: "space.tabPeople" },
];

/**
 * A Space is chat first. Everything else (SEE Guide, meetups, games, members) lives in a panel:
 * beside the chat on wide screens, in a sheet from the bottom on phones.
 */
function SpacePage() {
  const { spaceId } = Route.useParams();
  const { me } = Route.useRouteContext();
  const { t } = useT();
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
  const openPanel = (next: PanelTab) => {
    setTab(next);
    // On wide screens the panel is already beside the chat; the sheet is for phones and tablets.
    if (!window.matchMedia("(min-width: 1024px)").matches) setSheetOpen(true);
  };

  if (space.isPending) return <p className="text-muted-foreground">{t("space.loading")}</p>;
  if (space.isError || !space.data.space) return <p>{t("space.unavailable")} <Link to="/app/spaces" className="underline">{t("space.backToSpaces")}</Link></p>;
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
        <Link to="/app/spaces" aria-label={t("space.backToSpaces")} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-muted"><ChevronLeft strokeWidth={1.5} /></Link>
        <button type="button" onClick={() => openPanel("people")} className="flex min-w-0 flex-1 items-center gap-3 rounded-2xl px-1 py-1 text-left hover:bg-muted/60">
          <div className="flex shrink-0 -space-x-2">
            {members.slice(0, 3).map((m) => <PersonAvatar key={m.id} author={m} size={30} className="border-2 border-background" />)}
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-lg font-semibold leading-tight">{s.name}</h1>
            <p className="truncate text-xs text-muted-foreground">{t("spaces.members", { count: members.length })} · {t(`mode.${s.mode}`)}</p>
          </div>
        </button>
        <button type="button" onClick={() => openPanel("guide")} aria-label={t("space.moreLabel")}
          className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm font-semibold text-primary hover:bg-muted lg:hidden">
          <PanelRight className="h-5 w-5" strokeWidth={1.5} />
          <span>{t("space.more")}</span>
        </button>
        <SpaceMenu space={s} />
      </div>
      {!me.space_tour_done && <SpaceTour />}

      <div className="mt-3 grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Chat spaceId={spaceId} members={members} onPlanMeetup={() => openPlanMeetup(null)} onOpenMeetups={() => openPanel("meetups")} onOpenPeople={() => openPanel("people")} />
        <aside aria-label={t("space.panel")} className="hidden min-h-0 flex-col overflow-hidden rounded-3xl border border-border bg-card lg:flex">
          {panel}
        </aside>
      </div>

      <Dialog open={sheetOpen} onOpenChange={setSheetOpen}>
        <DialogContent className="bottom-0 left-0 top-auto flex h-[85dvh] max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-t-3xl border-x-0 border-b-0 p-0 data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom data-[state=closed]:zoom-out-100 data-[state=open]:zoom-in-100 sm:rounded-b-none lg:hidden">
          <DialogTitle className="sr-only">{t("space.sheetTitle", { name: s.name })}</DialogTitle>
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
  const { t } = useT();
  const [confirm, setConfirm] = useState<"clear" | "leave" | null>(null);
  const clear = useMutation({
    mutationFn: () => api(`/spaces/${space.id}/clear`, { method: "POST" }),
    onSuccess: async () => {
      setConfirm(null);
      await qc.resetQueries({ queryKey: ["messages", space.id] });
      toast.success(t("space.cleared"));
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : t("space.clearFailed")),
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
      toast.success(t("space.left", { name: space.name }));
      navigate({ to: "/app/spaces", replace: true });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : t("space.leaveFailed")),
  });
  const pending = clear.isPending || leave.isPending;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button aria-label={t("space.options")} className="inline-flex h-11 w-11 items-center justify-center rounded-full hover:bg-muted">
            <MoreHorizontal className="h-5 w-5" strokeWidth={1.5} />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setConfirm("clear")}>{t("space.clearForMe")}</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setConfirm("leave")} className="text-destructive focus:text-destructive">{t("space.leave")}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={confirm !== null} onOpenChange={(open) => { if (!open && !pending) setConfirm(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm === "leave" ? t("space.leaveTitle", { name: space.name }) : t("space.clearTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === "leave"
                ? t("space.leaveText")
                : t("space.clearText")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              onClick={(e) => { e.preventDefault(); if (confirm === "leave") leave.mutate(); else clear.mutate(); }}
              className={confirm === "leave" ? "bg-destructive text-destructive-foreground hover:bg-destructive/90" : undefined}
            >
              {pending ? t("common.working") : confirm === "leave" ? t("space.leave") : t("space.clear")}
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

function MentionBody({
  text,
  people,
  mine,
  onMentionClick,
}: {
  text: string;
  people: Author[];
  mine: boolean;
  onMentionClick: () => void;
}) {
  const segments = useMemo(() => parseMentions(text, people), [text, people]);
  return (
    <p className="whitespace-pre-wrap break-words">
      {segments.map((seg, idx) =>
        seg.type === "mention" ? (
          <button
            key={idx}
            type="button"
            onClick={onMentionClick}
            className={cn(
              "inline rounded px-1 py-0.5 font-semibold transition-colors",
              mine
                ? "bg-primary-foreground/15 text-primary-foreground underline decoration-primary-foreground/50 underline-offset-2 hover:bg-primary-foreground/25"
                : "bg-primary/12 text-primary hover:bg-primary/20",
            )}
          >
            {seg.value}
          </button>
        ) : (
          <span key={idx}>{seg.value}</span>
        ),
      )}
    </p>
  );
}

function Chat({
  spaceId,
  members,
  onPlanMeetup,
  onOpenMeetups,
  onOpenPeople,
}: {
  spaceId: string;
  members: Author[];
  onPlanMeetup: () => void;
  onOpenMeetups: () => void;
  onOpenPeople: () => void;
}) {
  const { me } = Route.useRouteContext();
  const { t, lang } = useT();
  const chat = useSpaceMessages(spaceId);
  const spaceMeetups = useQuery(spaceMeetupsQuery(spaceId));
  const { messages, authors } = chat;
  const [text, setText] = useState("");
  const [cursor, setCursor] = useState(0);
  const [mentionIdx, setMentionIdx] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const { preferredLang, setPreferredLang, autoTranslateChat, setAutoTranslateChat } = useTranslatePreferences();
  const [msgTranslations, setMsgTranslations] = useState<Record<string, MsgTranslation>>({});
  const attemptedRef = useRef<Set<string>>(new Set());
  const scroller = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const lastId = useRef<string | undefined>(undefined);
  const heightBeforeOlder = useRef<number | null>(null);

  const allPeople = useMemo(() => {
    const map = new Map<string, Author>();
    for (const m of members) map.set(m.id, m);
    for (const a of Object.values(authors)) if (!map.has(a.id)) map.set(a.id, a);
    return [...map.values()];
  }, [members, authors]);

  const activeMention = useMemo(() => findActiveMention(text, cursor), [text, cursor]);
  const mentionCandidates = useMemo(
    () => (activeMention ? filterMentionCandidates(members, activeMention.query, me.id) : []),
    [activeMention, members, me.id],
  );
  const mentionOpen = Boolean(activeMention && dismissedAt !== activeMention.start && mentionCandidates.length > 0);
  const highlightedIdx = mentionCandidates.length > 0 ? Math.min(mentionIdx, mentionCandidates.length - 1) : 0;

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
    onSuccess: () => { setText(""); setCursor(0); setDismissedAt(null); nearBottom.current = true; void chat.poll(); },
    onError: (e) => toast.error(e instanceof Error ? e.message : t("chat.notSent")),
  });

  function selectMention(candidate: Author) {
    if (!activeMention) return;
    const next = applyMention(text, activeMention, candidate.name);
    setText(next.text);
    setCursor(next.cursor);
    setMentionIdx(0);
    setDismissedAt(null);
    requestAnimationFrame(() => {
      const el = composer.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(next.cursor, next.cursor);
    });
  }

  function triggerMentionPicker() {
    const el = composer.current;
    const caret = el ? (el.selectionStart ?? text.length) : text.length;
    const before = text.slice(0, caret);
    const after = text.slice(caret);
    const needsSpaceBefore = before.length > 0 && !/[\s([{"']$/.test(before);
    const prefix = `${needsSpaceBefore ? " " : ""}@`;
    const nextText = `${before}${prefix}${after}`;
    const nextCursor = before.length + prefix.length;
    setText(nextText);
    setCursor(nextCursor);
    setMentionIdx(0);
    setDismissedAt(null);
    requestAnimationFrame(() => {
      const target = composer.current;
      if (!target) return;
      target.focus();
      target.setSelectionRange(nextCursor, nextCursor);
    });
  }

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
        toast.error(e instanceof Error ? e.message : t("translate.failed"));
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
    <section aria-label={t("chat.label")} className="flex min-h-0 flex-col overflow-hidden rounded-3xl border border-border bg-card">
      {nextMeetup && (
        <button type="button" onClick={onOpenMeetups}
          className="flex w-full shrink-0 items-center gap-2.5 border-b border-border bg-tint/50 px-4 py-2.5 text-left text-sm hover:bg-tint">
          <CalendarCheck className="h-4 w-4 shrink-0 text-primary" strokeWidth={1.75} />
          <span className="min-w-0 flex-1 truncate">
            <span className="font-semibold">{nextMeetup.title}</span>
            <span className="text-muted-foreground"> · {formatWhen(nextMeetup.starts_at, lang)} · {nextMeetup.venue_name}</span>
          </span>
          <span className="shrink-0 text-xs font-semibold text-primary">{t("chat.going", { count: nextMeetup.attendee_count })}</span>
        </button>
      )}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Languages className="h-3.5 w-3.5 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
          <span className="font-semibold text-foreground">{t("translate.chatTo")}</span>
          <div
            role="group"
            aria-label={t("translate.chatTo")}
            className="inline-flex h-7 items-center gap-0.5 rounded-full border border-border bg-muted/45 p-0.5"
          >
            {TRANSLATE_LANGS.map((code) => {
              const active = preferredLang === code;
              return (
                <button
                  key={code}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setPreferredLang(code)}
                  className={cn(
                    "h-6 rounded-full px-2 text-[11px] font-semibold uppercase transition-colors",
                    active
                      ? "bg-background text-primary shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {code}
                </button>
              );
            })}
          </div>
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-muted-foreground">
          <span>{t("translate.auto")}</span>
          <Switch
            checked={autoTranslateChat}
            onCheckedChange={setAutoTranslateChat}
            aria-label={t("translate.auto")}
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
              {chat.isFetchingNextPage ? t("common.loading") : t("chat.loadEarlier")}
            </button>
          </div>
        )}
        {chat.isPending && <p className="text-sm text-muted-foreground">{t("chat.loading")}</p>}
        {chat.isError && <p className="text-sm text-destructive">{t("chat.loadFailed")}</p>}
        {chat.isSuccess && messages.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">{t("chat.empty")}</p>}
        {messages.map((m, i) => {
          if (m.kind === "meetup") {
            const linked = m.meetup_id ? meetupsById.get(m.meetup_id) : undefined;
            const by = m.user_id ? resolveAuthor(authors, m.user_id).name : t("chat.someone");
            return (
              <div key={m.id} className="animate-msg space-y-1.5 py-1">
                <p className="text-center text-xs text-muted-foreground">{t("chat.plannedMeetup", { name: by })} · {timeAgo(m.created_at, lang)}</p>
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
          const taggedMe = !mine && mentionsUser(m.body, me.id, allPeople);
          const canTranslate = !mine && !tr?.alreadyInTargetLang && needsTranslation(m.body, preferredLang);
          if (m.kind === "guide") {
            const by = m.user_id ? resolveAuthor(authors, m.user_id).name : null;
            return (
              <div key={m.id} className={cn("animate-msg mx-auto max-w-[92%] rounded-2xl bg-tint px-4 py-3 text-sm", taggedMe && "ring-1 ring-primary/40")}>
                <p className="flex items-center gap-1.5 text-xs font-semibold text-primary"><Sparkle className="h-3.5 w-3.5" strokeWidth={1.5} /> SEE Guide{by && ` · ${t("chat.sharedBy", { name: by })}`}</p>
                <div className="mt-1 leading-relaxed"><MentionBody text={m.body} people={allPeople} mine={false} onMentionClick={onOpenPeople} /></div>
                {tr?.showing && tr.translatedText && !tr.alreadyInTargetLang && (
                  <p className="mt-2 border-t border-border/60 pt-2 text-xs leading-relaxed text-foreground/90">{tr.translatedText}</p>
                )}
                {canTranslate && (
                  <button
                    type="button"
                    disabled={tr?.loading}
                    onClick={() => handleToggleMessageTranslation(m.id, m.body)}
                    className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-primary underline-offset-2 hover:underline disabled:opacity-60"
                  >
                    {tr?.loading
                      ? t("translate.working")
                      : tr?.showing
                        ? t("translate.showOriginal", { lang: formatLangName(tr.sourceLang ?? "auto", lang) })
                        : t("translate.button")}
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
            <div key={m.id} className={cn("animate-msg flex items-end gap-2", mine && "flex-row-reverse", grouped && "-mt-1.5")}>
              {mine ? null : grouped ? <span className="w-7 shrink-0" /> : <PersonAvatar author={a} size={28} />}
              <div className={cn("flex max-w-[80%] min-w-0 flex-col", mine ? "items-end" : "items-start")}>
                {!grouped && (
                  <p className="mb-0.5 px-1 text-xs text-muted-foreground">
                    {!mine && <span className="font-semibold">{a.name} · </span>}{timeAgo(m.created_at, lang)}{m.kind === "intro" && ` · ${t("chat.intro")}`}{taggedMe && <span className="font-semibold text-primary"> · {t("chat.mentionedYou")}</span>}
                  </p>
                )}
                <div className={cn("rounded-2xl px-3.5 py-2 text-sm leading-relaxed",
                  mine ? "rounded-br-md bg-primary text-primary-foreground" : taggedMe ? "rounded-bl-md bg-tint/75 ring-1 ring-primary/35" : "rounded-bl-md bg-muted")}>
                  <MentionBody text={m.body} people={allPeople} mine={mine} onMentionClick={onOpenPeople} />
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
                      className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:opacity-60"
                    >
                      {tr?.loading
                        ? t("translate.working")
                        : tr?.showing
                          ? t("translate.showOriginal", { lang: formatLangName(tr.sourceLang ?? "auto", lang) })
                          : t("translate.button")}
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); if (text.trim() && !send.isPending) send.mutate(text.trim()); }} className="relative flex shrink-0 items-end gap-2 border-t border-border p-2.5">
        {mentionOpen && (
          <div
            role="listbox"
            aria-label={t("chat.mentionPeople")}
            className="absolute bottom-full left-2.5 right-2.5 z-20 mb-2 max-h-56 overflow-y-auto rounded-2xl border border-border bg-card p-1.5 shadow-lg"
          >
            {mentionCandidates.map((candidate, idx) => {
              const selected = idx === highlightedIdx;
              return (
                <button
                  key={candidate.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    selectMention(candidate);
                  }}
                  className={cn(
                    "flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-sm transition-colors",
                    selected ? "bg-tint text-primary" : "hover:bg-muted",
                  )}
                >
                  <PersonAvatar author={candidate} size={28} />
                  <span className="min-w-0 flex-1 truncate font-medium">{candidate.name}</span>
                  <span className="text-xs text-muted-foreground">@{candidate.name}</span>
                </button>
              );
            })}
          </div>
        )}
        <button type="button" onClick={onPlanMeetup} aria-label={t("chat.planMeetup")} title={t("chat.planMeetup")}
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">
          <CalendarPlus className="h-5 w-5" strokeWidth={1.5} />
        </button>
        <div className="flex min-w-0 flex-1 items-end rounded-3xl border border-input bg-background pl-4 pr-1.5 focus-within:border-accent">
          <textarea
            ref={composer}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setCursor(e.target.selectionStart ?? e.target.value.length);
              setMentionIdx(0);
              setDismissedAt(null);
            }}
            onClick={(e) => setCursor(e.currentTarget.selectionStart ?? e.currentTarget.value.length)}
            onKeyUp={(e) => setCursor(e.currentTarget.selectionStart ?? e.currentTarget.value.length)}
            maxLength={LIMITS.message}
            placeholder={t("chat.placeholder")}
            aria-label={t("chat.messageLabel")}
            rows={1}
            enterKeyHint={prefs.enterToSend ? "send" : "enter"}
            onKeyDown={(e) => {
              if (mentionOpen) {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setMentionIdx((i) => (i + 1) % mentionCandidates.length);
                  return;
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setMentionIdx((i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length);
                  return;
                }
                if ((e.key === "Enter" || e.key === "Tab") && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  const pickCandidate = mentionCandidates[highlightedIdx];
                  if (pickCandidate) selectMention(pickCandidate);
                  return;
                }
                if (e.key === "Escape" && activeMention) {
                  e.preventDefault();
                  setDismissedAt(activeMention.start);
                  return;
                }
              }
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              const sendKey = prefs.enterToSend ? !e.shiftKey : e.ctrlKey || e.metaKey;
              if (!sendKey) return;
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }}
            className="max-h-40 min-h-11 min-w-0 flex-1 resize-none bg-transparent py-2.5 text-[16px] leading-6 outline-hidden sm:text-sm"
          />
          {members.some((m) => m.id !== me.id) && (
            <button
              type="button"
              onClick={triggerMentionPicker}
              aria-label={t("chat.mention")}
              title={t("chat.mention")}
              className="mb-1 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <AtSign className="h-4 w-4" strokeWidth={1.75} />
            </button>
          )}
        </div>
        <button disabled={!text.trim() || send.isPending} aria-label={t("chat.send")} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground disabled:opacity-40">
          <Send className="h-5 w-5" strokeWidth={1.5} />
        </button>
      </form>
    </section>
  );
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
  const { t } = useT();
  return (
    <>
      <div role="tablist" aria-label={t("space.panel")} className="flex shrink-0 gap-1 border-b border-border px-2 pt-2">
        {PANEL_TABS.map((p) => (
          <button key={p.key} role="tab" aria-selected={tab === p.key} onClick={() => onTab(p.key)}
            title={t(p.label)}
            className={cn("relative h-11 min-w-0 flex-1 truncate rounded-t-xl px-1.5 text-sm font-semibold",
              tab === p.key ? "text-primary after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-full after:bg-primary" : "text-muted-foreground hover:text-foreground")}>
            {t(p.label)}
          </button>
        ))}
      </div>
      <div key={tab} role="tabpanel" className="animate-fade min-h-0 flex-1 overflow-y-auto p-4">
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
  const { t, lang } = useT();
  const [offset, setOffset] = useState(0);
  const [ideas, setIdeas] = useState(false);
  const topic = pick(TOPICS[lang][mode], daySeed() + offset);
  const nudge = pick(ENCOURAGEMENT[lang][mode], daySeed());
  const share = useMutation({
    mutationFn: (body: string) => api(`/spaces/${spaceId}/messages`, { method: "POST", body: { body, kind: "guide" } }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["messages", spaceId] }); toast.success(t("guide.shared")); onShared(); },
  });
  return (
    <div className="space-y-4">
      <div className="rounded-2xl bg-tint p-4">
        <p className="text-xs font-semibold text-primary">{t("guide.topicOfDay")}</p>
        <p key={topic} className="animate-fade mt-2 text-base font-medium leading-snug">{topic}</p>
        <div className="mt-3 flex gap-2">
          <button onClick={() => share.mutate(topic)} disabled={share.isPending} className="h-10 flex-1 rounded-full bg-primary text-sm font-semibold text-primary-foreground disabled:opacity-60">{t("guide.shareInChat")}</button>
          <button onClick={() => setOffset(offset + 1)} aria-label={t("guide.anotherTopic")} className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-border bg-card"><Shuffle className="h-4 w-4" strokeWidth={1.5} /></button>
        </div>
      </div>
      <p className="px-1 text-sm leading-relaxed text-muted-foreground">{nudge}</p>
      {ideas ? (
        <SeeGuideMeetupSuggestions spaceId={spaceId} onCustomize={(prefill) => onPlanMeetup(prefill)} onScheduled={() => setIdeas(false)} />
      ) : (
        <div className="flex flex-col gap-2">
          <button onClick={() => setIdeas(true)} className="h-11 rounded-full border border-border bg-card text-sm font-semibold text-primary hover:bg-muted">
            {t("guide.ideas")}
          </button>
          <button onClick={() => onPlanMeetup(null)} className="h-11 rounded-full text-sm font-semibold text-muted-foreground hover:bg-muted hover:text-foreground">
            {t("guide.planOwn")}
          </button>
        </div>
      )}
    </div>
  );
}

function MeetupsTab({ spaceId, onPlanMeetup }: { spaceId: string; onPlanMeetup: () => void }) {
  const meetups = useQuery(spaceMeetupsQuery(spaceId));
  const { t } = useT();
  const items = meetups.data?.items ?? [];
  return (
    <div className="space-y-3">
      <button onClick={onPlanMeetup} className="h-11 w-full rounded-full bg-primary text-sm font-semibold text-primary-foreground">
        {t("chat.planMeetup")}
      </button>
      {meetups.isPending && <p className="text-sm text-muted-foreground">{t("meetups.loading")}</p>}
      {meetups.isError && <p className="text-sm text-destructive">{t("meetups.loadFailed")}</p>}
      {meetups.isSuccess && items.length === 0 && <p className="text-sm text-muted-foreground">{t("meetups.none")}</p>}
      <div className="stagger space-y-3">{items.map((m) => <MeetupCard key={m.id} meetup={m} authors={meetups.data?.authors} compact />)}</div>
    </div>
  );
}

function PeopleTab({ members }: { members: Author[] }) {
  const { me } = Route.useRouteContext();
  const { t } = useT();
  return (
    <ul className="space-y-1">
      {members.map((m) => (
        <li key={m.id} className="flex items-center gap-3 rounded-2xl px-2 py-2">
          <PersonAvatar author={m} size={40} />
          <span className="min-w-0 truncate font-medium">{m.id === me.id ? t("people.you", { name: m.name }) : m.name}</span>
        </li>
      ))}
    </ul>
  );
}

function Games({ spaceId }: { spaceId: string }) {
  const games = useQuery(gamesQuery(spaceId));
  const { t } = useT();
  const authors = games.data?.authors;
  return (
    <div className="space-y-4">
      <NewTwoTruths spaceId={spaceId} />
      <NewWouldYouRather spaceId={spaceId} />
      <div className="stagger space-y-4">{games.data?.items.map((g) => <GameCard key={g.id} game={g} spaceId={spaceId} authors={authors} />)}</div>
      {games.data?.items.length === 0 && <p className="text-sm text-muted-foreground">{t("games.none")}</p>}
    </div>
  );
}

function NewTwoTruths({ spaceId }: { spaceId: string }) {
  const qc = useQueryClient();
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const [opts, setOpts] = useState(["", "", ""]);
  const [lie, setLie] = useState<number | null>(null);
  const m = useMutation({
    mutationFn: () => api(`/spaces/${spaceId}/games`, { method: "POST", body: { type: "two_truths", options: opts, lie_index: lie } }),
    onSuccess: () => { setOpts(["", "", ""]); setLie(null); setOpen(false); qc.invalidateQueries({ queryKey: ["games", spaceId] }); },
    onError: (e) => toast.error(e instanceof Error ? e.message : t("games.startFailed")),
  });
  if (!open) return <button onClick={() => setOpen(true)} className="h-12 w-full rounded-full bg-primary font-semibold text-primary-foreground">{t("games.startTT")}</button>;
  return (
    <div className="animate-enter rounded-3xl border border-border bg-card p-5">
      <p className="font-semibold">{t("games.tt")}</p>
      <p className="text-sm text-muted-foreground">{t("games.ttHint")}</p>
      <div className="mt-4 space-y-2">
        {opts.map((o, i) => (
          <div key={i} className="flex gap-2">
            <input value={o} onChange={(e) => setOpts(opts.map((x, j) => (j === i ? e.target.value : x)))} placeholder={t("games.statement", { n: i + 1 })} aria-label={t("games.statement", { n: i + 1 })}
              className="h-11 min-w-0 flex-1 rounded-2xl border border-input bg-background px-4 text-sm outline-hidden focus:border-accent" />
            <button onClick={() => setLie(i)} aria-pressed={lie === i} className={cn("h-11 shrink-0 rounded-2xl px-3 text-xs font-semibold", lie === i ? "bg-terracotta text-primary-foreground" : "bg-muted")}>{t("games.lie")}</button>
          </div>
        ))}
      </div>
      <div className="mt-4 flex gap-2">
        <button disabled={opts.some((o) => !o.trim()) || lie === null || m.isPending} onClick={() => m.mutate()} className="h-10 rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground disabled:opacity-40">{t("games.post")}</button>
        <button onClick={() => setOpen(false)} className="h-10 rounded-full px-4 text-sm font-semibold text-muted-foreground">{t("common.cancel")}</button>
      </div>
    </div>
  );
}

function NewWouldYouRather({ spaceId }: { spaceId: string }) {
  const qc = useQueryClient();
  const { t, lang } = useT();
  const m = useMutation({
    mutationFn: () => {
      const pairs = WOULD_YOU_RATHER[lang];
      const pair = pairs[Math.floor(Math.random() * pairs.length)]!;
      return api(`/spaces/${spaceId}/games`, { method: "POST", body: { type: "would_you_rather", options: pair } });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["games", spaceId] }),
  });
  return <button onClick={() => m.mutate()} className="h-12 w-full rounded-full border border-border bg-card font-semibold">{t("games.askWyr")}</button>;
}

function GameCard({ game, spaceId, authors }: { game: Game; spaceId: string; authors: Authors | undefined }) {
  const { me } = Route.useRouteContext();
  const { t } = useT();
  const qc = useQueryClient();
  const author = resolveAuthor(authors, game.user_id);
  const mine = game.user_id === me.id;
  const myVote = game.votes.find((v) => v.user_id === me.id)?.choice;
  const refresh = () => qc.invalidateQueries({ queryKey: ["games", spaceId] });
  const vote = useMutation({ mutationFn: (choice: number) => api(`/games/${game.id}/vote`, { method: "POST", body: { choice } }), onSuccess: refresh, onError: (e) => toast.error(e instanceof Error ? e.message : t("games.voteFailed")) });
  const reveal = useMutation({ mutationFn: () => api(`/games/${game.id}/reveal`, { method: "POST" }), onSuccess: refresh });
  const isTT = game.type === "two_truths";
  return (
    <div className="rounded-3xl border border-border bg-card p-5">
      <div className="flex items-center gap-2">
        <PersonAvatar author={author} size={28} />
        <p className="min-w-0 truncate text-sm"><span className="font-semibold">{mine ? t("common.you") : author.name}</span> · {isTT ? t("games.tt") : t("games.wyr")}</p>
      </div>
      <p className="mt-3 text-sm text-muted-foreground">{isTT ? (game.revealed ? t("games.revealed") : mine ? t("games.waiting") : t("games.whichLie")) : t("games.pickOne")}</p>
      <div className="mt-3 space-y-2">
        {game.options.map((o, i) => {
          const count = game.votes.filter((v) => v.choice === i).length;
          const isLie = game.lie_index === i;
          return (
            <button key={i} disabled={mine || (isTT && game.revealed)} onClick={() => vote.mutate(i)}
              className={cn("flex w-full items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-left text-sm transition-[color,background-color,border-color,scale] duration-150 active:not-disabled:scale-[0.98]",
                myVote === i ? "border-primary bg-tint" : "border-border",
                game.revealed && isLie && "border-terracotta bg-terracotta/15")}>
              <span className="min-w-0">{o}</span>
              <span className="shrink-0 text-xs font-semibold text-muted-foreground">
                {game.revealed && isLie ? t("games.lieTag") : mine && isLie && !game.revealed ? t("games.yourLieTag") : ""}{t("games.votes", { count })}
              </span>
            </button>
          );
        })}
      </div>
      {isTT && mine && !game.revealed && (
        <button onClick={() => reveal.mutate()} className="mt-3 inline-flex h-10 items-center gap-2 rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground"><Eye className="h-4 w-4" strokeWidth={1.5} /> {t("games.reveal")}</button>
      )}
    </div>
  );
}
