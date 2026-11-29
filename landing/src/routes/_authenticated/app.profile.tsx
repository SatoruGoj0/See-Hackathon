import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { InterestInput } from "@/components/see/InterestInput";
import { PersonAvatar } from "@/components/see/PersonAvatar";
import { api, uploadAvatar } from "@/lib/api";
import { PhotoError, squarePhoto } from "@/lib/avatar";
import { initialsOf, meQuery, MODES, type Mode } from "@/lib/see";
import { LIMITS } from "../../../shared/validation";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

export const Route = createFileRoute("/_authenticated/app/profile")({
  head: () => ({ meta: [
    { title: "Your profile | SEE" },
    { name: "description", content: "Your SEE profile, interests and Out network connection preferences." },
    { property: "og:title", content: "Your profile | SEE" },
    { property: "og:description", content: "Your SEE profile, interests and Out network connection preferences." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: Profile,
});

function Profile() {
  const { t } = useT();
  const { me: signedIn } = Route.useRouteContext();
  // Read through the query so a new photo shows right after upload.
  const { data: me = signedIn } = useQuery(meQuery());
  const qc = useQueryClient();
  const [name, setName] = useState(me.display_name);
  const [bio, setBio] = useState(me.bio ?? "");
  const [intentions, setIntentions] = useState<Mode[]>(me.intentions);
  const [interests, setInterests] = useState<string[]>(me.interests);
  const [city, setCity] = useState(me.city ?? "");
  const [international, setInternational] = useState(me.connect_internationally);
  const photoInput = useRef<HTMLInputElement>(null);
  const photo = useMutation({
    mutationFn: async (file: File) => uploadAvatar(await squarePhoto(file)),
    // Every list carries authors with their photo, so refresh everything.
    onSuccess: async () => { await qc.invalidateQueries(); toast.success(t("photo.updated")); },
    onError: (e) => toast.error(e instanceof PhotoError ? t(`photo.${e.code}`) : e instanceof Error ? e.message : t("photo.uploadFailed")),
  });
  const removePhoto = useMutation({
    mutationFn: () => api("/me/avatar", { method: "DELETE" }),
    onSuccess: async () => { await qc.invalidateQueries(); toast.success(t("photo.removed")); },
    onError: (e) => toast.error(e instanceof Error ? e.message : t("photo.removeFailed")),
  });
  const save = useMutation({
    mutationFn: () => api("/me", { method: "PATCH", body: { display_name: name, bio, intentions, interests, city, connect_internationally: international } }),
    onSuccess: async () => { await qc.invalidateQueries(); toast.success(t("profile.saved")); },
    onError: (e) => toast.error(e instanceof Error ? e.message : t("common.couldntSave")),
  });
  return (
    <div className="max-w-xl">
      <h1 className="text-3xl font-semibold">{t("profile.title")}</h1>
      <div className="mt-6 flex items-center gap-4">
        <PersonAvatar size={80} author={{ id: me.id, name, initials: initialsOf(name), avatarUrl: me.avatar_url, hue: 30, isDemo: false }} />
        <div className="min-w-0">
          <p className="truncate font-semibold">{me.email}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input ref={photoInput} id="photo" type="file" accept="image/*" className="sr-only"
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) photo.mutate(f); }} />
            <Button type="button" size="sm" variant="outline" disabled={photo.isPending || removePhoto.isPending}
              onClick={() => photoInput.current?.click()} className="h-9 rounded-full px-4 text-xs font-semibold">
              {photo.isPending ? t("photo.uploading") : me.avatar_url ? t("photo.change") : t("photo.add")}
            </Button>
            {me.avatar_url && (
              <Button type="button" size="sm" variant="ghost" disabled={photo.isPending || removePhoto.isPending}
                onClick={() => removePhoto.mutate()} className="h-9 rounded-full px-3 text-xs font-semibold text-muted-foreground">
                {t("common.remove")}
              </Button>
            )}
          </div>
          {me.is_student && me.university && (
            <p className="mt-1 inline-flex items-center gap-1.5 text-sm text-muted-foreground">
              {me.university}
            </p>
          )}
        </div>
      </div>
      <label htmlFor="name" className="mt-8 block text-sm font-semibold">{t("profile.displayName")}</label>
      <input id="name" maxLength={LIMITS.displayName} value={name} onChange={(e) => setName(e.target.value)} className="mt-2 h-14 w-full rounded-2xl border border-input bg-card px-4 outline-hidden focus:border-accent" />
      <label htmlFor="bio" className="mt-6 block text-sm font-semibold">{t("profile.intro")}</label>
      <textarea id="bio" value={bio} onChange={(e) => setBio(e.target.value.slice(0, LIMITS.bio))} rows={4} className="mt-2 w-full rounded-2xl border border-input bg-card p-4 outline-hidden focus:border-accent" />
      <InterestInput value={interests} onChange={setInterests} className="mt-6" />
      <section aria-labelledby="out-network-settings" className="mt-8 border-t border-border pt-6">
        <h2 id="out-network-settings" className="text-lg font-semibold">{t("profile.outNetwork")}</h2>
        <label htmlFor="city" className="mt-5 block text-sm font-semibold">{t("profile.yourCity")}</label>
        <input id="city" autoComplete="address-level2" maxLength={LIMITS.city} value={city} onChange={(e) => setCity(e.target.value)} className="mt-2 h-14 w-full rounded-2xl border border-input bg-card px-4 outline-hidden focus:border-accent" />
        <div className="mt-5 flex items-center justify-between gap-4">
          <label htmlFor="international-connections" className="min-w-0 cursor-pointer text-sm font-medium">
            {t("profile.international")}
          </label>
          <Switch id="international-connections" checked={international} onCheckedChange={setInternational} />
        </div>
      </section>
      <p className="mt-6 text-sm font-semibold">{t("profile.hereFor")}</p>
      <div className="mt-2 flex gap-2">
        {MODES.map((m) => {
          const on = intentions.includes(m);
          return (
            <button key={m} role="checkbox" aria-checked={on} onClick={() => setIntentions(on ? intentions.filter((x) => x !== m) : [...intentions, m])}
              className={cn("h-11 rounded-full px-5 text-sm font-semibold", on ? (m === "friendship" ? "bg-friend text-primary-foreground" : "bg-collab text-primary-foreground") : "bg-muted text-muted-foreground")}>
              {t(`mode.${m}`)}
            </button>
          );
        })}
      </div>
      <Button disabled={save.isPending || intentions.length === 0 || !name.trim()} onClick={() => save.mutate()} className="mt-8 h-14 w-full rounded-full font-semibold disabled:opacity-40">{save.isPending ? t("common.saving") : t("common.saveChanges")}</Button>
    </div>
  );
}
