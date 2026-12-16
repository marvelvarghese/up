import * as React from "react";
import type { ConnectionState } from "@/lib/up/mailbox-socket";
import type { MeshStatus } from "@/lib/up/mesh/mesh-runtime";
import { cn } from "@/lib/cn";

export type LinkTone = "online" | "mesh" | "waiting" | "connecting";

export interface LinkDescription {
  tone: LinkTone;
  /** What the dot stands for, in a word or two. */
  label: string;
  /** What that means for a message sent now. */
  detail: string | null;
}

/**
 * How a message sent now would travel (UP-21): over the internet, through
 * people nearby on the mesh, or not yet. The one line the chat list always
 * shows, because it is what sets Up apart.
 */
export function describeLink(connection: ConnectionState, mesh: Pick<MeshStatus, "state" | "nearby"> | null): LinkDescription {
  const meshOn = mesh?.state === "on";
  const nearby = meshOn ? mesh.nearby : 0;
  if (connection === "open") {
    return {
      tone: "online",
      label: "Online",
      detail: nearby > 0 ? `${nearby} ${nearby === 1 ? "person" : "people"} nearby on the mesh too` : null,
    };
  }
  if (nearby > 0) {
    return {
      tone: "mesh",
      label: "Nearby mesh",
      detail: `No internet. Messages go through ${nearby} ${nearby === 1 ? "person" : "people"} nearby.`,
    };
  }
  if (connection === "connecting" || connection === "stopped") {
    return { tone: "connecting", label: "Connecting", detail: null };
  }
  return {
    tone: "waiting",
    label: "Offline",
    detail: meshOn ? "No one nearby yet. Messages wait and send when someone is in reach." : "Messages wait and send when you're back online.",
  };
}

const DOT: Record<LinkTone, string> = {
  online: "bg-up-online",
  mesh: "bg-up-mesh",
  waiting: "bg-muted-foreground",
  connecting: "bg-muted-foreground/60 animate-pulse",
};

/** The line under the chat list's title. */
export function LinkStateLine({ connection, mesh, className }: { connection: ConnectionState; mesh: MeshStatus | null; className?: string }) {
  const link = describeLink(connection, mesh);
  return (
    <p
      role="status"
      data-testid="link-state"
      data-tone={link.tone}
      className={cn("flex min-w-0 items-center gap-2 text-[13px] leading-5 text-muted-foreground", className)}
    >
      <span className={cn("h-2 w-2 shrink-0 rounded-full", DOT[link.tone])} aria-hidden />
      <span className={cn("shrink-0 font-medium", link.tone === "mesh" ? "text-up-mesh" : "text-foreground")}>{link.label}</span>
      {link.detail && <span className="min-w-0 truncate">{link.detail}</span>}
    </p>
  );
}
