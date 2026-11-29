import { createContext, useContext, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { PersonAvatar } from "@/components/see/PersonAvatar";
import { initialsOf, publicProfileQuery } from "@/lib/see";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

/**
 * Tapping someone's photo or name opens their public profile: name, photo, introduction and
 * interests (GET /users/:id returns nothing else). One dialog for the whole app, in app.tsx.
 */
const OpenProfile = createContext<(userId: string) => void>(() => {});

export function ProfileViewerProvider({ meId, children }: { meId: string; children: ReactNode }) {
  const [userId, setUserId] = useState<string | null>(null);
  return (
    <OpenProfile.Provider value={setUserId}>
      {children}
      <Dialog open={userId !== null} onOpenChange={(open) => { if (!open) setUserId(null); }}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-3xl p-6">
          {userId && <ProfileBody userId={userId} isMe={userId === meId} onClose={() => setUserId(null)} />}
        </DialogContent>
      </Dialog>
    </OpenProfile.Provider>
  );
}

function ProfileBody({ userId, isMe, onClose }: { userId: string; isMe: boolean; onClose: () => void }) {
  const { t } = useT();
  const profile = useQuery(publicProfileQuery(userId));
  if (profile.isPending) {
    return (<><DialogTitle className="sr-only">{t("common.loading")}</DialogTitle><p className="text-sm text-muted-foreground">{t("common.loading")}</p></>);
  }
  if (profile.isError) {
    return (<><DialogTitle className="sr-only">{t("profileView.loadFailed")}</DialogTitle><p className="text-sm text-destructive">{t("profileView.loadFailed")}</p></>);
  }
  const p = profile.data;
  return (
    <div className="animate-fade">
      <div className="flex items-center gap-4">
        <PersonAvatar size={72} author={{ id: p.id, name: p.display_name, initials: initialsOf(p.display_name), avatarUrl: p.avatar_url, hue: 30, isDemo: false }} />
        <DialogTitle className="min-w-0 break-words text-2xl font-semibold">{p.display_name}</DialogTitle>
      </div>
      <DialogDescription asChild>
        <div className="mt-6 space-y-5 text-foreground">
          <section>
            <h3 className="text-sm font-semibold text-muted-foreground">{t("profile.intro")}</h3>
            <p className="mt-1.5 whitespace-pre-wrap break-words text-base leading-relaxed">{p.bio ?? <span className="text-muted-foreground">{t("profileView.noIntro")}</span>}</p>
          </section>
          <section>
            <h3 className="text-sm font-semibold text-muted-foreground">{t("interests.label")}</h3>
            {p.interests.length > 0 ? (
              <ul className="mt-2 flex flex-wrap gap-2">
                {p.interests.map((i) => <li key={i} className="rounded-full bg-tint px-3 py-1 text-sm font-medium text-primary">{i}</li>)}
              </ul>
            ) : (
              <p className="mt-1.5 text-sm text-muted-foreground">{t("profileView.noInterests")}</p>
            )}
          </section>
        </div>
      </DialogDescription>
      {isMe && (
        <Link to="/app/profile" onClick={onClose} className="mt-6 inline-flex h-11 items-center rounded-full border border-border px-5 text-sm font-semibold hover:bg-muted">
          {t("profileView.edit")}
        </Link>
      )}
    </div>
  );
}

/** Wraps a photo or name so that tapping it opens that person's profile. */
export function ProfileTrigger({ userId, name, className, children }: { userId: string | null | undefined; name: string; className?: string; children: ReactNode }) {
  const open = useContext(OpenProfile);
  const { t } = useT();
  if (!userId) return <>{children}</>;
  return (
    <button type="button" onClick={() => open(userId)} aria-label={t("profileView.open", { name })}
      className={cn("shrink-0 cursor-pointer rounded-full text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring", className)}>
      {children}
    </button>
  );
}
