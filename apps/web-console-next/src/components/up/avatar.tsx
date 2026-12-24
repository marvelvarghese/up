import { t } from "@/lib/i18n";
import * as React from "react";
import { Overlay } from "./a11y/overlay";
import { Users, X } from "lucide-react";
import { cn } from "@/lib/cn";
import type { PhotoRef } from "@/lib/up/api";
import { hueFor, personInitials } from "@/lib/up/people";
import { ringSegments } from "@/lib/up/status";
import type { GroupPhoto } from "@/lib/up/wire";
import { usePhotoUrl } from "./photos";

const SIZES = {
  sm: "h-8 w-8 text-[11px]",
  md: "h-10 w-10 text-[13px]",
  lg: "h-12 w-12 text-sm",
  xl: "h-20 w-20 text-2xl",
} as const;

export interface AvatarPerson {
  userId: string;
  displayName: string | null;
  email: string | null;
  photo?: PhotoRef | null;
}

/**
 * A round avatar: the person's profile photo (UP7) when they have one, else
 * initials on a colour derived from their id, so the same person is the same
 * colour in every list.
 */
export function PersonAvatar({
  person,
  size = "md",
  className,
}: {
  person: AvatarPerson;
  size?: keyof typeof SIZES;
  className?: string;
}) {
  const hue = hueFor(person.userId);
  const url = usePhotoUrl(person.userId, person.photo);
  return (
    <span
      aria-hidden
      data-testid="avatar"
      data-photo={url ? "true" : undefined}
      // RC-4: the initials are drawn, not written into the page. An avatar is a picture of the
      // person; the name is always beside it or on the control it sits in, and a control's
      // name must not differ from text inside it.
      data-initials={url ? undefined : personInitials(person)}
      className={cn(
        "relative inline-grid shrink-0 select-none place-items-center overflow-hidden rounded-full font-semibold text-white after:content-[attr(data-initials)]",
        SIZES[size],
        className,
      )}
      style={{ backgroundColor: `hsl(${hue} 42% 46%)` }}
    >
      {url ? <img src={url} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover" /> : null}
    </span>
  );
}

/** A round group avatar: the encrypted group photo when set, else a group mark on a colour derived from the conversation id. */
export function GroupAvatar({
  conversationId,
  photo,
  size = "md",
  className,
}: {
  conversationId: string;
  photo?: GroupPhoto | null | undefined;
  size?: keyof typeof SIZES;
  className?: string;
}) {
  const hue = hueFor(conversationId);
  const src = photo ? `data:${photo.contentType};base64,${photo.data}` : null;
  return (
    <span
      aria-hidden
      data-testid="group-avatar"
      data-photo={src ? "true" : undefined}
      className={cn(
        "relative inline-grid shrink-0 select-none place-items-center overflow-hidden rounded-full font-semibold text-white",
        SIZES[size],
        className,
      )}
      style={{ backgroundColor: `hsl(${hue} 42% 46%)` }}
    >
      {src ? (
        <img src={src} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover" />
      ) : (
        <Users className="h-[52%] w-[52%]" aria-hidden />
      )}
    </span>
  );
}

/**
 * The Status ring (UP7): one arc per live item around the avatar, the accent
 * for unseen ones and grey for seen, with a small gap between arcs.
 */
export function StatusRing({
  seen,
  children,
  className,
}: {
  /** One entry per item, oldest first: true when seen. */
  seen: readonly boolean[];
  children: React.ReactNode;
  className?: string;
}) {
  const r = 23;
  const c = 2 * Math.PI * r;
  const segments = ringSegments(seen.length, c);
  return (
    <span className={cn("relative inline-grid shrink-0 place-items-center p-[4px]", className)} data-testid="status-ring" data-segments={seen.length} data-unseen={seen.filter((s) => !s).length}>
      <svg viewBox="0 0 50 50" className="pointer-events-none absolute inset-0 h-full w-full -rotate-90" aria-hidden>
        {segments.map((segment, i) => (
          <circle
            key={i}
            cx="25"
            cy="25"
            r={r}
            fill="none"
            strokeWidth="2.2"
            strokeLinecap="round"
            className={seen[i] ? "stroke-muted-foreground/45" : "stroke-up-accent"}
            strokeDasharray={`${segment.length} ${c - segment.length}`}
            strokeDashoffset={-segment.offset}
          />
        ))}
      </svg>
      {children}
    </span>
  );
}

/** A person's photo, full size, over everything (contact info, your own profile). */
export function PhotoViewer({
  open,
  onClose,
  person,
  title,
}: {
  open: boolean;
  onClose: () => void;
  person: AvatarPerson;
  title: string;
}) {
  const url = usePhotoUrl(person.userId, open ? person.photo : null);
  React.useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <Overlay
      label={title}
      onClose={onClose}
      data-testid="photo-viewer"
      className="fixed inset-0 z-[60] flex flex-col bg-black/95 text-white"
      onClick={onClose}
    >
      <div className="flex h-14 shrink-0 items-center gap-3 px-4">
        <span dir="auto" className="up-line min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
        <button type="button" aria-label={t("common.close")} className="grid h-9 w-9 place-items-center rounded-full hover:bg-white/10" onClick={onClose}>
          <X className="h-5 w-5" />
        </button>
      </div>
      <div className="grid min-h-0 flex-1 place-items-center p-4">
        {url ? (
          <img src={url} alt={title} className="max-h-full max-w-full rounded-sm object-contain" onClick={(event) => event.stopPropagation()} />
        ) : (
          <PersonAvatar person={person} size="xl" className="h-48 w-48 text-6xl" />
        )}
      </div>
    </Overlay>
  );
}
