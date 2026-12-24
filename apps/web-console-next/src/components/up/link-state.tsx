import { t } from "@/lib/i18n";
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
      label: t("linkState.online"),
      detail: nearby > 0 ? t("linkState.peopleNearbyOnTheMeshToo", { nearby }) : null,
    };
  }
  if (nearby > 0) {
    return {
      tone: "mesh",
      label: t("linkState.nearbyMesh"),
      detail: t("linkState.noInternetMessagesGoThroughPeople", { nearby }),
    };
  }
  if (connection === "connecting" || connection === "stopped") {
    return { tone: "connecting", label: t("linkState.connecting"), detail: null };
  }
  return {
    tone: "waiting",
    label: t("linkState.offline"),
    detail: meshOn ? t("linkState.noOneNearbyYetMessagesWait") : t("linkState.messagesWaitAndSendWhenYoure"),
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
