import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Calendar, CheckCircle2, ExternalLink, MapPin, Users } from "lucide-react";
import { toast } from "sonner";
import { InlineTranslator } from "@/components/see/InlineTranslator";
import { PersonAvatar } from "@/components/see/PersonAvatar";
import { ProfileTrigger } from "@/components/see/ProfileViewer";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { googleMapsUrl, resolveAuthor, type Authors, type Meetup } from "@/lib/see";
import { useTranslatePreferences } from "@/lib/translate";
import { cn } from "@/lib/utils";
import { formatWhen, useT } from "@/i18n";

export function MeetupCard({
  meetup,
  authors,
  compact = false,
}: {
  meetup: Meetup;
  authors?: Authors;
  compact?: boolean;
}) {
  const qc = useQueryClient();
  const { t, lang } = useT();
  const { preferredLang, autoTranslateChat, autoTranslateFeed } = useTranslatePreferences();
  // Compact cards sit in a Space chat; full cards are in the feed.
  const autoTranslate = compact ? autoTranslateChat : autoTranslateFeed;
  const isGoing = meetup.my_rsvp === "going";
  const isCheckedIn = meetup.my_rsvp === "checked_in";
  const inSeat = isGoing || isCheckedIn;
  const isFull = meetup.seats_left <= 0;

  const invalidate = async () => {
    await qc.invalidateQueries({ queryKey: ["meetups"] });
    // Going adds you to the meetup's chat, leaving removes you.
    if (meetup.chat_space_id) await qc.invalidateQueries({ queryKey: ["spaces"] });
    if (meetup.space_id) {
      await qc.invalidateQueries({ queryKey: ["messages", meetup.space_id] });
    }
  };

  const rsvp = useMutation({
    mutationFn: (status: "going" | "cancelled") =>
      api(`/meetups/${meetup.id}/rsvp`, { method: "POST", body: { status } }),
    onSuccess: async (_data, status) => {
      await invalidate();
      toast.success(status === "going" ? t("meetups.seatReserved") : t("meetups.left"));
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : t("meetups.rsvpFailed")),
  });

  const checkin = useMutation({
    mutationFn: () => api(`/meetups/${meetup.id}/checkin`, { method: "POST" }),
    onSuccess: async () => {
      await invalidate();
      toast.success(t("meetups.checkedInToast"));
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : t("meetups.checkinFailed")),
  });

  const busy = rsvp.isPending || checkin.isPending;
  const mapsHref = googleMapsUrl(meetup);

  return (
    <div
      className={cn(
        "rounded-3xl border border-border bg-card text-left",
        compact ? "p-4" : "p-5",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={cn(
              "rounded-full px-2.5 py-0.5 text-xs font-semibold",
              meetup.intention === "friendship"
                ? "bg-friend-tint text-friend"
                : "bg-collab-tint text-collab",
            )}
          >
            {t(`mode.${meetup.intention}`)}
          </span>
          {meetup.partner_id && (
            <span className="rounded-full bg-tint px-2.5 py-0.5 text-xs font-semibold text-primary">
              {t("meetups.partner")}
            </span>
          )}
          <span className="text-xs font-medium text-muted-foreground">
            {meetup.district ? `${meetup.district} · ${meetup.city}` : meetup.city}
          </span>
        </div>
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold",
            isFull && !inSeat ? "bg-muted text-muted-foreground" : "bg-muted text-foreground",
          )}
        >
          <Users className="h-3 w-3" strokeWidth={1.75} />
          {meetup.seats_left > 0
            ? t("meetups.goingOf", { going: meetup.attendee_count, max: meetup.max_seats })
            : t("meetups.full")}
        </span>
      </div>

      <h3 className={cn("mt-2.5 font-sans font-semibold tracking-normal", compact ? "text-base" : "text-lg")}>
        {meetup.title}
      </h3>
      <InlineTranslator
        itemId={`meetup-title:${meetup.id}`}
        text={meetup.title}
        targetLang={preferredLang}
        label={t("translate.button")}
        auto={autoTranslate}
      />
      {meetup.description && (
        <div className="mt-1">
          <p className="text-sm text-muted-foreground">{meetup.description}</p>
          <InlineTranslator
            itemId={`meetup-desc:${meetup.id}`}
            text={meetup.description}
            targetLang={preferredLang}
            label={t("translate.button")}
            auto={autoTranslate}
          />
        </div>
      )}

      <div className="mt-3 space-y-1.5 text-sm text-muted-foreground">
        <p className="flex items-center gap-2 text-foreground">
          <Calendar className="h-4 w-4 shrink-0 text-primary" strokeWidth={1.75} />
          <span>{formatWhen(meetup.starts_at, lang)}</span>
        </p>
        <p className="flex items-start gap-2">
          <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-primary" strokeWidth={1.75} />
          <span>
            <span className="font-medium text-foreground">{meetup.venue_name}</span>
            {meetup.venue_address && <span> · {meetup.venue_address}</span>}
          </span>
        </p>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="flex -space-x-2">
            {meetup.attendees.slice(0, 6).map((a) => {
              const person = resolveAuthor(authors, a.user_id);
              return (
                <ProfileTrigger key={a.user_id} userId={a.user_id} name={person.name}>
                  <PersonAvatar author={person} size={28} className="border-2 border-card" />
                </ProfileTrigger>
              );
            })}
          </div>
          {isCheckedIn && (
            <span className="inline-flex items-center gap-1 rounded-full bg-tint px-2.5 py-0.5 text-xs font-semibold text-primary">
              <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.75} /> {t("meetups.checkedIn")}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!inSeat ? (
            <Button
              size="sm"
              disabled={busy || isFull}
              onClick={() => rsvp.mutate("going")}
              className="h-9 rounded-full px-4 text-xs font-semibold"
            >
              {isFull ? t("meetups.tableFull") : rsvp.isPending ? t("meetups.joining") : meetup.space_id ? t("meetups.going") : t("meetups.joinSeat")}
            </Button>
          ) : (
            <>
              {!isCheckedIn && (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => checkin.mutate()}
                  className="h-9 rounded-full px-4 text-xs font-semibold"
                >
                  {checkin.isPending ? t("meetups.checkingIn") : t("meetups.checkIn")}
                </Button>
              )}
              {meetup.chat_space_id && (
                <Link
                  to="/app/spaces/$spaceId"
                  params={{ spaceId: meetup.chat_space_id }}
                  className="inline-flex h-9 items-center rounded-full border border-border bg-background px-3 text-xs font-semibold text-foreground hover:bg-muted"
                >
                  {t("meetups.openChat")}
                </Link>
              )}
              {!isCheckedIn && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => rsvp.mutate("cancelled")}
                  className="h-9 rounded-full px-3 text-xs font-semibold"
                >
                  {t("meetups.leave")}
                </Button>
              )}
            </>
          )}
          <a
            href={mapsHref}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-border bg-background px-3 text-xs font-semibold text-foreground hover:bg-muted"
          >
            <span>{t("meetups.openMaps")}</span>
            <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.75} />
          </a>
        </div>
      </div>
    </div>
  );
}
