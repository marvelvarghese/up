"use client";

import { t } from "@/lib/i18n";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronRight, LockKeyhole, ShieldAlert, ShieldCheck, Timer, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/cn";
import type { ConversationRecord } from "@/lib/up/message-store";
import { formatDisappearingDuration } from "@/lib/up/messenger";
import { personName, type Person } from "@/lib/up/people";
import { encodeQr, qrPath } from "@/lib/up/qr";
import { chatPanelPath, chatPath, workspacePath } from "@/lib/up/routes";
import { safetyNumberRows } from "@/lib/up/thread-layout";
import { StarredInChat } from "./actions/starred";
import { PersonAvatar, PhotoViewer } from "./avatar";
import { DetailHeader, useChatTarget } from "./conversation";
import { ChatActionsSection } from "./flow/chat-row-actions";
import { GroupInfo } from "./group-info";
import { ChatMediaPanel, ChatMediaRow } from "./media/chat-media";
import { useContact, useMessenger } from "./messenger-provider";
import { BlockPersonSection } from "./safety/blocking";
import { ReportPersonRow } from "./safety/reporting";
import { usePeople, useWorkspace } from "./workspace-context";

/**
 * The third pane (design §3.1, §3.4): contact info, group info (UP4), or the
 * safety number. On a phone it is its own screen with a back arrow; on a wide
 * screen it sits beside the conversation with a close button.
 */
export function ChatPanel({ chatId, panel, backHref }: { chatId: string; panel: "info" | "safety" | "media"; backHref: string }) {
  const { org } = useWorkspace();
  const { person, conversation, loading } = useChatTarget(chatId);
  const closeHref = chatPath(org.slug, chatId);
  const infoHref = chatPanelPath(org.slug, chatId, "info");
  const isGroup = conversation?.kind === "group";
  const everyone = usePeople(org.id).data?.people;
  const nameOf = (userId: string) => {
    const found = everyone?.find((candidate) => candidate.userId === userId);
    return found ? personName(found) : t("common.someone");
  };

  return (
    <section
      className="flex h-full min-h-0 flex-col bg-up-pane"
      data-testid={panel === "media" ? "chat-media-panel" : isGroup ? "group-info-panel" : panel === "info" ? "contact-info" : "safety-screen"}
    >
      <PanelHeader
        title={panel === "media" ? t("contactInfo.mediaLinksAndFiles") : isGroup ? t("contactInfo.groupInfo") : panel === "info" ? t("contactInfo.contactInfo") : t("contactInfo.safetyNumber")}
        backHref={backHref}
        closeHref={panel === "media" ? infoHref : panel === "info" || isGroup ? closeHref : infoHref}
      />
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
        {loading ? (
          <div className="flex flex-col items-center gap-3 p-8" aria-hidden>
            <Skeleton className="h-24 w-24 rounded-full" />
            <Skeleton className="h-4 w-40" />
          </div>
        ) : panel === "media" ? (
          conversation ? (
            <ChatMediaPanel conversationId={conversation.id} nameOf={nameOf} />
          ) : (
            <p className="p-8 text-center text-sm text-muted-foreground">{t("contactInfo.nothingHasBeenSharedInThis")}</p>
          )
        ) : isGroup && conversation ? (
          <GroupInfo conversation={conversation} />
        ) : !person ? (
          <p className="p-8 text-center text-sm text-muted-foreground">{t("contactInfo.thereIsNoOneHereBy")}</p>
        ) : panel === "info" ? (
          <ContactInfo person={person} conversation={conversation} safetyHref={chatPanelPath(org.slug, chatId, "safety")} />
        ) : (
          <SafetyNumber person={person} />
        )}
      </div>
    </section>
  );
}

function PanelHeader({ title, backHref, closeHref }: { title: string; backHref: string; closeHref: string }) {
  return (
    <DetailHeader backHref={backHref}>
      <Link
        href={closeHref}
        aria-label={t("common.close")}
        data-testid="panel-close"
        className="hidden h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-up-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring wide:grid"
      >
        <X className="h-5 w-5" />
      </Link>
      <h2 className="text-[15px] font-semibold">{title}</h2>
    </DetailHeader>
  );
}

const DISAPPEARING_OPTIONS = [
  { get label() { return t("common.off"); }, seconds: 0 },
  { get label() { return t("contactInfo.n30Seconds"); }, seconds: 30 },
  { get label() { return t("contactInfo.n5Minutes"); }, seconds: 300 },
  { get label() { return t("contactInfo.n1Hour"); }, seconds: 3600 },
  { get label() { return t("contactInfo.n24Hours"); }, seconds: 86_400 },
  { get label() { return t("contactInfo.n7Days"); }, seconds: 604_800 },
] as const;

function ContactInfo({
  person,
  conversation,
  safetyHref,
}: {
  person: Person;
  conversation: ConversationRecord | null;
  safetyHref: string;
}) {
  const { messenger } = useMessenger();
  const { org } = useWorkspace();
  const router = useRouter();
  const contact = useContact(person.userId);
  const name = personName(person);
  const change = contact?.change ?? null;
  const [viewing, setViewing] = React.useState(false);

  return (
    <>
      <div className="flex flex-col items-center px-6 pb-6 pt-8 text-center">
        <button
          type="button"
          className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
          aria-label={t("contactInfo.viewSPhoto", { name })}
          data-testid="contact-photo"
          disabled={!person.photo}
          onClick={() => setViewing(true)}
        >
          <PersonAvatar person={person} size="xl" className="h-40 w-40 text-5xl" />
        </button>
        <PhotoViewer open={viewing} onClose={() => setViewing(false)} person={person} title={name} />
        <h3 className="mt-4 text-xl font-semibold tracking-tight" data-testid="contact-name">
          {name}
        </h3>
        {person.email && (
          <p className="mt-1 text-sm text-muted-foreground" data-testid="contact-email">
            {person.email}
          </p>
        )}
      </div>
      {person.about?.trim() && (
        <div className="mb-4 border-y bg-up-pane px-5 py-3.5">
          <p className="text-xs text-muted-foreground">{t("contactInfo.about")}</p>
          <p className="mt-0.5 break-words text-sm" data-testid="contact-about">
            {person.about}
          </p>
        </div>
      )}

      {change && (
        <div className="mx-4 mb-4 rounded-xl border border-destructive/30 bg-destructive/5 p-4" role="alert" data-testid="identity-banner">
          <div className="flex gap-3">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-destructive" aria-hidden />
            <div className="min-w-0 flex-1 text-sm">
              <p className="font-medium">{t("contactInfo.sSecurityCodeChanged", { name })}</p>
              <p className="mt-1 text-muted-foreground">
                {t("contactInfo.startedOver", { name })}
                {change.wasVerified && ` ${t("contactInfo.hadMarkedVerified")}`}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" asChild>
                  <Link href={safetyHref}>{t("contactInfo.viewSafetyNumber")}</Link>
                </Button>
                <Button size="sm" data-testid="acknowledge-identity" onClick={() => void messenger?.acknowledgeIdentityChange(person.userId)}>
                  {t("contactInfo.ok")}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="border-y bg-up-pane">
        {conversation && <ChatMediaRow href={safetyHref.replace(/\/safety$/, "/media")} />}
        <Link
          href={safetyHref}
          data-testid="encryption-row"
          className="flex items-center gap-4 px-5 py-3.5 outline-none hover:bg-up-row focus-visible:bg-up-row"
        >
          <LockKeyhole className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">{t("contactInfo.encryption")}</span>
            <span className="block text-xs text-muted-foreground">
              {t("contactInfo.messagesAreEndToEndEncrypted")}
            </span>
          </span>
          {contact?.verified && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-up-accent" data-testid="verified-badge">
              <ShieldCheck className="h-4 w-4" aria-hidden /> {t("contactInfo.verified")}
            </span>
          )}
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        </Link>
        {conversation && (
          <div className="flex items-center gap-4 border-t px-5 py-3.5">
            <Timer className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
            <div className="min-w-0 flex-1">
              <label htmlFor="disappearing-select" className="block text-sm font-medium">
                {t("contactInfo.disappearingMessages")}
              </label>
              <p className="text-xs text-muted-foreground">
                {formatDisappearingDuration(conversation.disappearingSeconds ?? 0)}
              </p>
            </div>
            <select
              id="disappearing-select"
              data-testid="disappearing-select"
              value={String(conversation.disappearingSeconds ?? 0)}
              onChange={(event) => void messenger?.setDisappearing(conversation.id, Number(event.target.value))}
              className="h-8 rounded-md border bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {DISAPPEARING_OPTIONS.map((opt) => (
                <option key={opt.seconds} value={String(opt.seconds)}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      {conversation && (
        <>
          <div className="mt-4">
            <StarredInChat conversationId={conversation.id} />
          </div>
          <ChatActionsSection conversation={conversation} name={name} onDeleted={() => router.replace(workspacePath(org.slug))} />
        </>
      )}
      <BlockPersonSection person={person}>
        <ReportPersonRow person={person} conversationId={conversation?.id ?? null} />
      </BlockPersonSection>
    </>
  );
}

function SafetyNumber({ person }: { person: Person }) {
  const { messenger } = useMessenger();
  const contact = useContact(person.userId);
  const [fingerprint, setFingerprint] = React.useState<{ display: string; scannable: Uint8Array } | null | undefined>(undefined);
  const name = personName(person);
  const key = contact?.identityKey ?? null;

  React.useEffect(() => {
    if (!messenger) return;
    let cancelled = false;
    setFingerprint(undefined);
    messenger
      .safetyNumber(person.userId)
      .then((value) => !cancelled && setFingerprint(value))
      .catch(() => !cancelled && setFingerprint(null));
    return () => {
      cancelled = true;
    };
  }, [messenger, person.userId, key]);

  const qr = React.useMemo(() => {
    if (!fingerprint) return null;
    try {
      return encodeQr(fingerprint.scannable);
    } catch {
      return null;
    }
  }, [fingerprint]);

  if (fingerprint === undefined) {
    return (
      <div className="flex flex-col items-center gap-4 p-8" aria-hidden>
        <Skeleton className="h-48 w-48" />
        <Skeleton className="h-16 w-64" />
      </div>
    );
  }
  if (fingerprint === null) {
    return (
      <p className="px-8 py-10 text-center text-sm text-muted-foreground" data-testid="safety-unavailable">
        {t("contactInfo.theSafetyNumberAppearsOnceYou", { name })}
      </p>
    );
  }

  const rows = safetyNumberRows(fingerprint.display);
  return (
    <div className="flex flex-col items-center px-6 py-6 text-center">
      <PersonAvatar person={person} size="lg" />
      <p className="mt-3 max-w-xs text-sm text-muted-foreground">
        {t("contactInfo.toCheckThatYourChatWith", { name })}
      </p>
      {qr && (
        <svg
          viewBox={`0 0 ${qr.size + 8} ${qr.size + 8}`}
          className="mt-5 h-52 w-52 rounded-lg bg-white"
          shapeRendering="crispEdges"
          role="img"
          aria-label={t("contactInfo.safetyNumberAsAQrCode")}
          data-testid="safety-qr"
        >
          <path d={qrPath(qr)} fill="#000" />
        </svg>
      )}
      <div
        className="mt-5 grid gap-y-1.5 font-mono text-[17px] tracking-wider tabular-nums"
        data-testid="safety-number"
        data-digits={fingerprint.display.replace(/\D/g, "")}
      >
        {rows.map((row, i) => (
          <div key={i} className="flex gap-4">
            {row.map((group, j) => (
              <span key={j}>{group}</span>
            ))}
          </div>
        ))}
      </div>
      <label className={cn("mt-6 flex w-full max-w-xs items-center justify-between gap-3 rounded-xl border px-4 py-3 text-start text-sm")}>
        <span>
          <span className="block font-medium">{t("contactInfo.markAsVerified")}</span>
          <span className="block text-xs text-muted-foreground">{t("contactInfo.keptInThisBrowserOnly")}</span>
        </span>
        <Switch
          checked={contact?.verified ?? false}
          onCheckedChange={(checked) => void messenger?.setVerified(person.userId, checked)}
          aria-label={t("contactInfo.markAsVerified")}
          className={contact?.verified ? "!bg-up-accent" : ""}
        />
      </label>
    </div>
  );
}
