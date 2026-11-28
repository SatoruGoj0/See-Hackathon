import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, MapPin, Search, Sparkles } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { googleMapsUrl, MODE_LABEL, MODES, partnersQuery, type Mode, type PartnerVenue } from "@/lib/see";
import { cn } from "@/lib/utils";
import { LIMITS } from "../../../shared/validation";

type PhotonFeature = {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    name?: string;
    street?: string;
    housenumber?: string;
    district?: string;
    city?: string;
    country?: string;
  };
};

type PlaceSuggestion = {
  id: string;
  name: string;
  address: string;
  district: string | null;
  city: string;
  latitude: number;
  longitude: number;
};

function defaultDateTimeLocal() {
  const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
  d.setMinutes(0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function osmEmbedUrl(lat: number, lon: number) {
  const delta = 0.004;
  const bbox = `${lon - delta},${lat - delta},${lon + delta},${lat + delta}`;
  return `https://www.openstreetmap.org/export/embed.html?bbox=${encodeURIComponent(bbox)}&layer=mapnik&marker=${lat},${lon}`;
}

function toDateTimeLocalValue(iso?: string | null) {
  if (!iso) return defaultDateTimeLocal();
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return defaultDateTimeLocal();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export type MeetupPrefill = {
  title?: string;
  description?: string;
  intention?: Mode;
  partner_id?: string | null;
  venue_name?: string;
  venue_address?: string | null;
  district?: string | null;
  city?: string;
  starts_at?: string;
  max_seats?: number;
};

export function CreateMeetupDialog({
  open,
  onOpenChange,
  spaceId = null,
  defaultIntention,
  recommendedPartners = [],
  prefill = null,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  spaceId?: string | null;
  defaultIntention: Mode;
  recommendedPartners?: PartnerVenue[];
  prefill?: MeetupPrefill | null;
  onCreated?: () => void;
}) {
  const qc = useQueryClient();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [intention, setIntention] = useState<Mode>(defaultIntention);
  const [startsAt, setStartsAt] = useState(defaultDateTimeLocal);
  const [maxSeats, setMaxSeats] = useState<number>(6);
  const [partnerId, setPartnerId] = useState<string | null>(null);
  const [venueName, setVenueName] = useState("");
  const [venueAddress, setVenueAddress] = useState("");
  const [district, setDistrict] = useState("");
  const [city, setCity] = useState("Tbilisi");
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);

  const [placeQuery, setPlaceQuery] = useState("");
  const [searchingPlaces, setSearchingPlaces] = useState(false);
  const [places, setPlaces] = useState<PlaceSuggestion[]>([]);

  useEffect(() => {
    if (!open) return;
    setIntention(prefill?.intention ?? defaultIntention);
    if (prefill) {
      setTitle(prefill.title ?? "");
      setDescription(prefill.description ?? "");
      setStartsAt(toDateTimeLocalValue(prefill.starts_at));
      setMaxSeats(Math.min(6, Math.max(4, prefill.max_seats ?? 6)));
      setPartnerId(prefill.partner_id ?? null);
      setVenueName(prefill.venue_name ?? "");
      setVenueAddress(prefill.venue_address ?? "");
      setDistrict(prefill.district ?? "");
      setCity(prefill.city ?? "Tbilisi");
      setCoords(null);
    }
  }, [open, defaultIntention, prefill]);

  const partners = useQuery({
    ...partnersQuery("Tbilisi", intention),
    enabled: open,
  });

  const partnerSuggestions = useMemo(() => {
    const seen = new Set<string>();
    const list: PartnerVenue[] = [];
    for (const p of [...recommendedPartners, ...(partners.data ?? [])]) {
      if (seen.has(p.partner_id)) continue;
      seen.add(p.partner_id);
      list.push(p);
    }
    return list;
  }, [recommendedPartners, partners.data]);

  // Debounced Photon (OpenStreetMap) place search biased toward Tbilisi.
  useEffect(() => {
    const q = placeQuery.trim();
    if (!open || q.length < 2) {
      setPlaces([]);
      setSearchingPlaces(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setSearchingPlaces(true);
      try {
        const res = await fetch(
          `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=5&lat=41.7151&lon=44.8271`,
          { signal: controller.signal },
        );
        if (!res.ok) return;
        const data = (await res.json()) as { features?: PhotonFeature[] };
        const mapped: PlaceSuggestion[] = (data.features ?? [])
          .map((f, idx): PlaceSuggestion | null => {
            const [lng, lat] = f.geometry?.coordinates ?? [];
            const props = f.properties ?? {};
            const name = props.name || [props.street, props.housenumber].filter(Boolean).join(" ");
            if (!name || typeof lat !== "number" || typeof lng !== "number") return null;
            const addr = [
              [props.street, props.housenumber].filter(Boolean).join(" "),
              props.district,
              props.city ?? "Tbilisi",
            ]
              .filter(Boolean)
              .join(", ");
            return {
              id: `${lat}-${lng}-${idx}`,
              name,
              address: addr || "Tbilisi",
              district: props.district ?? null,
              city: props.city ?? "Tbilisi",
              latitude: lat,
              longitude: lng,
            };
          })
          .filter((x): x is PlaceSuggestion => x !== null);
        setPlaces(mapped);
      } catch {
        // Ignore aborted or offline Photon queries; manual input remains available.
      } finally {
        setSearchingPlaces(false);
      }
    }, 350);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, placeQuery]);

  const selectPartner = (p: PartnerVenue) => {
    setPartnerId(p.partner_id);
    setVenueName(p.name);
    setVenueAddress(p.address);
    setDistrict(p.district);
    setCity(p.city || "Tbilisi");
    setCoords(null);
    setPlaces([]);
  };

  const selectPlace = (p: PlaceSuggestion) => {
    setPartnerId(null);
    setVenueName(p.name);
    setVenueAddress(p.address);
    setDistrict(p.district ?? "");
    setCity(p.city || "Tbilisi");
    setCoords({ lat: p.latitude, lng: p.longitude });
    setPlaceQuery("");
    setPlaces([]);
  };

  const create = useMutation({
    mutationFn: () => {
      const parsedMs = Date.parse(startsAt);
      const iso = Number.isNaN(parsedMs) ? "" : new Date(parsedMs).toISOString();
      return api("/meetups", {
        method: "POST",
        body: {
          space_id: spaceId ?? null,
          title: title.trim(),
          description: description.trim(),
          intention,
          city: city.trim() || "Tbilisi",
          district: district.trim() || null,
          partner_id: partnerId,
          venue_name: venueName.trim(),
          venue_address: venueAddress.trim() || null,
          latitude: coords?.lat ?? null,
          longitude: coords?.lng ?? null,
          starts_at: iso,
          max_seats: maxSeats,
        },
      });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["meetups"] });
      if (spaceId) await qc.invalidateQueries({ queryKey: ["messages", spaceId] });
      toast.success(spaceId ? "Meetup posted to Space chat!" : "IRL Meetup published!");
      setTitle("");
      setDescription("");
      setPartnerId(null);
      setVenueName("");
      setVenueAddress("");
      setDistrict("");
      setCoords(null);
      setPlaceQuery("");
      onOpenChange(false);
      onCreated?.();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not create meetup"),
  });

  const canSubmit = title.trim().length > 0 && venueName.trim().length > 0 && !Number.isNaN(Date.parse(startsAt)) && !create.isPending;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          "max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-xl overflow-y-auto rounded-3xl bg-card p-5 sm:p-6",
          intention === "friendship" ? "theme-friendship" : "theme-collaboration",
        )}
      >
        <DialogHeader className="text-left">
          <DialogTitle className="font-display text-2xl">
            {spaceId ? "Plan a Space Meetup" : "Create an IRL Meetup"}
          </DialogTitle>
          <DialogDescription>
            {spaceId
              ? "Pick a Tbilisi partner spot or custom place and post it straight to your Space."
              : "Host a 4–6 person micro-table in Tbilisi for friendship or collaboration."}
          </DialogDescription>
        </DialogHeader>

        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (canSubmit) create.mutate();
          }}
        >
          <div>
            <label htmlFor="meetup-title" className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Meetup title
            </label>
            <input
              id="meetup-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={LIMITS.meetupTitle}
              placeholder={intention === "friendship" ? "Coffee & walk around Vera" : "Co-founder coffee & demo feedback"}
              className="mt-1.5 h-11 w-full rounded-2xl border border-input bg-background px-4 text-sm outline-hidden focus:border-accent"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <span className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">Intention</span>
              <div className="mt-1.5 flex gap-2">
                {MODES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    disabled={Boolean(spaceId)}
                    onClick={() => setIntention(m)}
                    className={cn(
                      "h-10 flex-1 rounded-full text-xs font-semibold transition-colors",
                      intention === m
                        ? m === "friendship"
                          ? "bg-friend text-primary-foreground"
                          : "bg-collab text-primary-foreground"
                        : "bg-muted text-muted-foreground",
                      spaceId && intention !== m && "opacity-40",
                    )}
                  >
                    {MODE_LABEL[m]}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <span className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">Max seats (4–6)</span>
              <div className="mt-1.5 flex gap-2">
                {[4, 5, 6].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setMaxSeats(n)}
                    className={cn(
                      "h-10 flex-1 rounded-full text-xs font-semibold transition-colors",
                      maxSeats === n ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground",
                    )}
                  >
                    {n} seats
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div>
            <label htmlFor="meetup-when" className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Date & time
            </label>
            <input
              id="meetup-when"
              type="datetime-local"
              value={startsAt}
              onChange={(e) => setStartsAt(e.target.value)}
              className="mt-1.5 h-11 w-full rounded-2xl border border-input bg-background px-4 text-sm outline-hidden focus:border-accent"
            />
          </div>

          {partnerSuggestions.length > 0 && (
            <div>
              <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-primary">
                <Sparkles className="h-3.5 w-3.5" strokeWidth={1.75} />
                {spaceId ? "Recommended Tbilisi partners" : "Tbilisi partner venues"}
              </p>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {partnerSuggestions.slice(0, 4).map((p) => {
                  const selected = partnerId === p.partner_id;
                  return (
                    <button
                      key={p.partner_id}
                      type="button"
                      onClick={() => selectPartner(p)}
                      className={cn(
                        "rounded-2xl border p-3 text-left transition-colors",
                        selected ? "border-primary bg-tint" : "border-border bg-background hover:bg-muted",
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-semibold">{p.name}</span>
                        <span className="shrink-0 rounded-full bg-card px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                          {p.district}
                        </span>
                      </div>
                      <p className="mt-1 truncate text-xs text-muted-foreground">{p.address}</p>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div>
            <label htmlFor="place-search" className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Search Tbilisi places (OpenStreetMap)
            </label>
            <div className="relative mt-1.5">
              <Search className="pointer-events-none absolute left-3.5 top-3 h-4 w-4 text-muted-foreground" strokeWidth={1.75} />
              <input
                id="place-search"
                value={placeQuery}
                onChange={(e) => setPlaceQuery(e.target.value)}
                placeholder="Search cafe, park, coworking in Tbilisi…"
                className="h-11 w-full rounded-2xl border border-input bg-background pl-10 pr-4 text-sm outline-hidden focus:border-accent"
              />
            </div>
            {searchingPlaces && <p className="mt-1.5 text-xs text-muted-foreground">Searching places…</p>}
            {places.length > 0 && (
              <div className="mt-1.5 divide-y divide-border rounded-2xl border border-border bg-background">
                {places.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => selectPlace(p)}
                    className="flex w-full items-start gap-2.5 px-3.5 py-2.5 text-left text-sm hover:bg-muted"
                  >
                    <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-primary" strokeWidth={1.75} />
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{p.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">{p.address}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="venue-name" className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Venue name
              </label>
              <input
                id="venue-name"
                value={venueName}
                onChange={(e) => {
                  setVenueName(e.target.value);
                  setPartnerId(null);
                }}
                maxLength={LIMITS.meetupLocation}
                placeholder="e.g. Stamba Cafe"
                className="mt-1.5 h-11 w-full rounded-2xl border border-input bg-background px-4 text-sm outline-hidden focus:border-accent"
              />
            </div>
            <div>
              <label htmlFor="venue-district" className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                District (optional)
              </label>
              <input
                id="venue-district"
                value={district}
                onChange={(e) => setDistrict(e.target.value)}
                maxLength={LIMITS.meetupDistrict}
                placeholder="e.g. Vera, Vake, Chugureti"
                className="mt-1.5 h-11 w-full rounded-2xl border border-input bg-background px-4 text-sm outline-hidden focus:border-accent"
              />
            </div>
          </div>

          <div>
            <label htmlFor="venue-address" className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Address (optional)
            </label>
            <input
              id="venue-address"
              value={venueAddress}
              onChange={(e) => setVenueAddress(e.target.value)}
              maxLength={LIMITS.meetupAddress}
              placeholder="Street address in Tbilisi"
              className="mt-1.5 h-11 w-full rounded-2xl border border-input bg-background px-4 text-sm outline-hidden focus:border-accent"
            />
          </div>

          {coords && (
            <div className="overflow-hidden rounded-2xl border border-border bg-background">
              <iframe
                title="Venue map preview"
                src={osmEmbedUrl(coords.lat, coords.lng)}
                className="h-36 w-full border-0"
                loading="lazy"
              />
              <div className="flex items-center justify-between px-3 py-2 text-xs text-muted-foreground">
                <span>
                  {coords.lat.toFixed(4)}, {coords.lng.toFixed(4)}
                </span>
                <a
                  href={googleMapsUrl({ venue_name: venueName || "Venue", venue_address: venueAddress, city, latitude: coords.lat, longitude: coords.lng })}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-semibold text-primary hover:underline"
                >
                  Open in Google Maps <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </div>
          )}

          <div>
            <label htmlFor="meetup-desc" className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Note (optional)
            </label>
            <textarea
              id="meetup-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={LIMITS.meetupDescription}
              rows={2}
              placeholder="What's the plan?"
              className="mt-1.5 w-full rounded-2xl border border-input bg-background p-3 text-sm outline-hidden focus:border-accent"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} className="h-11 rounded-full px-5">
              Cancel
            </Button>
            <Button type="submit" disabled={!canSubmit} className="h-11 rounded-full px-6 font-semibold">
              {create.isPending ? "Creating…" : spaceId ? "Post Meetup" : "Create Meetup"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
