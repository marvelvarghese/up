"use client";

/**
 * Sharing a place or a contact (up-actions AC-8): the cards a bubble shows,
 * and the dialogs the attach menu opens. The cards are drawn with spans,
 * links and buttons only: they sit in the bubble's text paragraph.
 */
import { t } from "@/lib/i18n";
import * as React from "react";
import Link from "next/link";
import { MapPin, Search, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatCoordinates, locationErrorText, mapsLink, sendContact, sendLocation } from "@/lib/up/actions/share";
import { LOCATION_MAX_LABEL_LENGTH, type SharedContact, type SharedLocation } from "@/lib/up/actions/wire";
import { personName } from "@/lib/up/people";
import { chatPanelPath } from "@/lib/up/routes";
import { useMessenger } from "../messenger-provider";
import { usePeople, useWorkspace } from "../workspace-context";

const CHIP =
  "inline-flex min-h-9 items-center rounded-full border border-foreground/15 px-3 text-xs font-medium outline-none hover:bg-black/5 focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-white/10";

/** Apple devices open Apple Maps from its own link; everything else takes `geo:`. */
function mapsPlatform(): "ios" | "other" {
  if (typeof navigator === "undefined") return "other";
  return /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent) ? "ios" : "other";
}

/** A shared place: what it is called, where it is, and a way into the device's own maps app. No map is fetched. */
export function LocationCard({ location }: { location: SharedLocation }) {
  const [copied, setCopied] = React.useState(false);
  const coordinates = formatCoordinates(location);
  return (
    <span className="block min-w-[14rem]" data-testid="location-card">
      <span className="flex items-center gap-1.5 font-medium">
        <MapPin className="h-4 w-4 shrink-0 text-up-accent" aria-hidden />
        <span dir="auto" className="min-w-0 break-words [overflow-wrap:anywhere]" data-testid="location-label">
          {location.label || t("share.location")}
        </span>
      </span>
      <span className="block text-xs text-muted-foreground" data-testid="location-coordinates">
        {coordinates}
        {location.accuracyMeters !== undefined && ` ${t("share.withinM", { metres: Math.max(1, Math.round(location.accuracyMeters)) })}`}
      </span>
      <span className="mt-1.5 flex flex-wrap gap-1.5">
        <a href={mapsLink(location, mapsPlatform())} target="_blank" rel="noreferrer noopener" data-testid="location-open" className={CHIP}>
          {t("share.openInMaps")}
        </a>
        <button
          type="button"
          data-testid="location-copy"
          className={CHIP}
          onClick={() => {
            void navigator.clipboard?.writeText(coordinates).catch(() => undefined);
            setCopied(true);
          }}
        >
          {copied ? t("common.copied") : t("share.copyCoordinates")}
        </button>
      </span>
    </span>
  );
}

/** A member's contact card: their name as it is now, and a way to their profile. */
export function ContactCard({ contact }: { contact: SharedContact }) {
  const { org } = useWorkspace();
  const people = usePeople(org.id);
  const person = people.data?.people.find((candidate) => candidate.userId === contact.userId) ?? null;
  return (
    <span className="block min-w-[13rem]" data-testid="contact-card" data-user-id={contact.userId}>
      <span className="flex items-center gap-2">
        <span aria-hidden className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-up-accent-soft text-up-accent">
          <UserRound className="h-5 w-5" />
        </span>
        <span className="min-w-0">
          <span className="block truncate font-medium" data-testid="contact-card-name">
            {person ? personName(person) : contact.name}
          </span>
          <span className="block text-xs text-muted-foreground">{person ? t("share.contact") : t("share.noLongerInThisWorkspace")}</span>
        </span>
      </span>
      {person && (
        <span className="mt-1.5 flex">
          <Link href={chatPanelPath(org.slug, person.userId, "info")} data-testid="contact-open" className={CHIP}>
            {t("share.viewProfile")}
          </Link>
        </span>
      )}
    </span>
  );
}

type Fix = { latitude: number; longitude: number; accuracyMeters?: number };

/** Ask the device where it is, once, show it, and send it if the member says so. */
export function LocationDialog({ conversationId, onClose }: { conversationId: string; onClose: () => void }) {
  const { messenger } = useMessenger();
  const [state, setState] = React.useState<{ phase: "idle" | "locating" } | { phase: "found"; fix: Fix } | { phase: "error"; text: string }>({ phase: "idle" });
  const [label, setLabel] = React.useState("");
  const [sending, setSending] = React.useState(false);

  const locate = () => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setState({ phase: "error", text: t("share.thisDeviceCannotTellUpWhere") });
      return;
    }
    setState({ phase: "locating" });
    navigator.geolocation.getCurrentPosition(
      (position) =>
        setState({
          phase: "found",
          fix: {
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
            ...(Number.isFinite(position.coords.accuracy) ? { accuracyMeters: position.coords.accuracy } : {}),
          },
        }),
      (error) => setState({ phase: "error", text: locationErrorText(error?.code) }),
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 0 },
    );
  };

  const send = async () => {
    if (!messenger || state.phase !== "found" || sending) return;
    setSending(true);
    try {
      await sendLocation(messenger, conversationId, { ...state.fix, ...(label.trim() ? { label: label.trim() } : {}) });
      onClose();
    } catch (failure) {
      setState({ phase: "error", text: failure instanceof Error ? failure.message : t("share.theLocationCouldNotBeSent") });
      setSending(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md gap-3 p-4" data-testid="location-dialog">
        <DialogHeader className="px-1">
          <DialogTitle>{t("share.shareYourLocation")}</DialogTitle>
          <DialogDescription>
            {t("share.upReadsWhereThisDeviceIs")}
          </DialogDescription>
        </DialogHeader>
        {state.phase === "found" ? (
          <>
            <p className="rounded-lg bg-up-row px-3 py-2 text-sm" data-testid="location-found">
              <MapPin className="me-1 inline h-4 w-4 align-[-3px] text-up-accent" aria-hidden />
              {formatCoordinates(state.fix)}
              {state.fix.accuracyMeters !== undefined && <span className="text-muted-foreground"> {t("share.withinM", { metres: Math.max(1, Math.round(state.fix.accuracyMeters)) })}</span>}
            </p>
            <label className="block">
              <span className="mb-1 block px-1 text-xs font-medium text-muted-foreground">{t("share.nameThisPlaceOptional")}</span>
              <input
                value={label}
                maxLength={LOCATION_MAX_LABEL_LENGTH}
                onChange={(event) => setLabel(event.target.value)}
                placeholder={t("share.theNorthQuay")}
                data-testid="location-label-input"
                className="h-11 w-full rounded-lg border border-transparent bg-up-row px-3 text-[16px] outline-none placeholder:text-muted-foreground focus-visible:border-up-accent wide:h-10 wide:text-sm"
              />
            </label>
          </>
        ) : state.phase === "error" ? (
          <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive" data-testid="location-error">
            {state.text}
          </p>
        ) : (
          <p className="px-1 text-sm text-muted-foreground" data-testid="location-waiting">
            {state.phase === "locating" ? t("share.findingWhereThisDeviceIs") : t("share.yourDeviceWillAskWhetherUp")}
          </p>
        )}
        <DialogFooter className="gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          {state.phase === "found" ? (
            <Button type="button" onClick={() => void send()} disabled={sending || !messenger} data-testid="location-send">
              {t("share.sendLocation")}
            </Button>
          ) : (
            <Button type="button" onClick={locate} disabled={state.phase === "locating"} data-testid="location-locate">
              {state.phase === "error" ? t("common.tryAgain") : t("share.useMyLocation")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Choose a member of the workspace and send their card. */
export function ContactDialog({ conversationId, onClose }: { conversationId: string; onClose: () => void }) {
  const { org } = useWorkspace();
  const people = usePeople(org.id);
  const { messenger } = useMessenger();
  const [query, setQuery] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [sending, setSending] = React.useState(false);
  const needle = query.trim().toLowerCase();
  const rows = (people.data?.people ?? [])
    .map((person) => ({ person, name: personName(person) }))
    .filter((row) => !needle || row.name.toLowerCase().includes(needle))
    .sort((a, b) => a.name.localeCompare(b.name));

  const send = async (userId: string, name: string) => {
    if (!messenger || sending) return;
    setSending(true);
    setError(null);
    try {
      await sendContact(messenger, conversationId, { userId, name });
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("share.theContactCouldNotBeSent"));
      setSending(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md gap-3 p-4" data-testid="contact-dialog">
        <DialogHeader className="px-1">
          <DialogTitle>{t("share.shareAContact")}</DialogTitle>
          <DialogDescription>{t("share.chooseSomeoneInTheirCardOpens", { name: org.name })}</DialogDescription>
        </DialogHeader>
        <label className="relative block">
          <span className="sr-only">{t("common.searchPeople")}</span>
          <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("common.searchPeople")}
            className="h-9 w-full rounded-full border border-transparent bg-up-row ps-9 pe-3 text-[16px] outline-none placeholder:text-muted-foreground focus-visible:border-up-accent wide:text-sm"
          />
        </label>
        <ul className="scrollbar-thin -mx-1 max-h-[45dvh] overflow-y-auto" aria-label={t("share.people")}>
          {rows.map(({ person, name }) => (
            <li key={person.userId}>
              <button
                type="button"
                disabled={sending}
                data-testid="contact-option"
                onClick={() => void send(person.userId, name)}
                className="flex min-h-11 w-full items-center gap-3 rounded-lg px-2.5 py-1.5 text-start text-sm outline-none hover:bg-up-row focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
              >
                <span aria-hidden className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-up-accent-soft text-up-accent">
                  <UserRound className="h-5 w-5" />
                </span>
                <span dir="auto" className="up-line min-w-0 flex-1 truncate font-medium">{name}</span>
              </button>
            </li>
          ))}
          {rows.length === 0 && <li className="px-3 py-6 text-center text-xs text-muted-foreground">{t("share.noOneMatches")}</li>}
        </ul>
        {error && (
          <p role="alert" className="px-1 text-xs text-destructive">
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
