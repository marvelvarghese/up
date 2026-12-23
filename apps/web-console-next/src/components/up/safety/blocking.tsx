"use client";

/**
 * Blocking a person, on screen (up-safety SF-1): the row in contact info, the
 * bar that stands where the composer was, the list in Settings → Privacy and
 * the collapsed message in a shared group. What a block does is in
 * `lib/up/safety/blocks.ts` and the epic's design.md.
 */

import { t } from "@/lib/i18n";
import * as React from "react";
import { Ban, CircleSlash } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { useSession } from "@/lib/session";
import { personName, type Person } from "@/lib/up/people";
import { blockedMessageLabel, blockPerson, syncBlocks, unblockPerson, type BlockApi } from "@/lib/up/safety/blocks";
import { PersonAvatar } from "../avatar";
import { useContact, useMessenger } from "../messenger-provider";
import { usePeople, useWorkspace } from "../workspace-context";

function useBlockApi(): BlockApi {
  const { client } = useSession();
  const { org } = useWorkspace();
  const clientRef = React.useRef(client);
  clientRef.current = client;
  const orgId = org.id;
  return React.useMemo<BlockApi>(
    () => ({
      listBlocks: async () => (await clientRef.current.messaging.listBlocks(orgId)).blocks,
      putBlock: async (userId) => (await clientRef.current.messaging.putBlock(orgId, userId)).block,
      deleteBlock: async (userId) => {
        await clientRef.current.messaging.deleteBlock(orgId, userId);
      },
    }),
    [orgId],
  );
}

/** Whether the member has blocked this person, re-read when it changes. */
export function useIsBlocked(userId: string | null): boolean {
  return Boolean(useContact(userId)?.blocked);
}

/** The people the member has blocked, re-read when the list changes. */
export function useBlockedPeople(): string[] {
  const { messenger } = useMessenger();
  const [version, setVersion] = React.useState(0);
  React.useEffect(() => {
    if (!messenger) return;
    return messenger.subscribe((event) => {
      if (event.type === "contacts") setVersion((v) => v + 1);
    });
  }, [messenger]);
  return React.useMemo(() => (messenger ? messenger.blockedPeople() : []), [messenger, version]);
}

/** Block and unblock, told to the server first; a failure is said in a toast and changes nothing. */
export function useBlockActions(): { block(person: Person): Promise<boolean>; unblock(person: Person): Promise<boolean>; ready: boolean } {
  const api = useBlockApi();
  const { messenger } = useMessenger();
  const { toast } = useToast();
  return React.useMemo(
    () => ({
      ready: messenger !== null,
      block: async (person) => {
        if (!messenger) return false;
        try {
          await blockPerson(api, messenger, person.userId);
          return true;
        } catch {
          toast({ kind: "error", title: t("blocking.couldNotBlock", { name: personName(person) }), description: t("common.checkYourConnectionAndTryAgain") });
          return false;
        }
      },
      unblock: async (person) => {
        if (!messenger) return false;
        try {
          await unblockPerson(api, messenger, person.userId);
          return true;
        } catch {
          toast({ kind: "error", title: t("blocking.couldNotUnblock", { name: personName(person) }), description: t("common.checkYourConnectionAndTryAgain") });
          return false;
        }
      },
    }),
    [api, messenger, toast],
  );
}

/**
 * Reads the server's block list whenever the device comes online, so a block
 * made on another device holds here too. Renders nothing.
 */
export function BlockListSync() {
  const api = useBlockApi();
  const { messenger, connection } = useMessenger();
  React.useEffect(() => {
    if (!messenger || connection !== "open") return;
    void syncBlocks(api, messenger);
  }, [api, messenger, connection]);
  return null;
}

/** Contact info: Block, or Unblock once blocked. */
export function BlockPersonSection({ person, children }: { person: Person; children?: React.ReactNode }) {
  const blocked = useIsBlocked(person.userId);
  const actions = useBlockActions();
  const [asking, setAsking] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const name = personName(person);

  return (
    <section className="mt-4 border-y bg-up-pane" aria-label={t("blocking.blockAndReport")} data-testid="block-section">
      <button
        type="button"
        data-testid={blocked ? "unblock-person" : "block-person"}
        disabled={!actions.ready || busy}
        onClick={() => {
          if (!blocked) return setAsking(true);
          setBusy(true);
          void actions.unblock(person).finally(() => setBusy(false));
        }}
        className={`flex min-h-12 w-full items-center gap-4 px-5 py-3 text-start text-sm font-medium outline-none hover:bg-up-row focus-visible:bg-up-row disabled:opacity-60 ${blocked ? "" : "text-destructive"}`}
      >
        {blocked ? (
          <CircleSlash className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
        ) : (
          <Ban className="h-5 w-5 shrink-0 text-destructive" aria-hidden />
        )}
        <span className="min-w-0 flex-1">
          <span className="block">{blocked ? t("blocking.unblock", { name }) : t("blocking.block", { name })}</span>
          {blocked && (
            <span className="block text-xs font-normal text-muted-foreground" data-testid="blocked-hint">
              {t("blocking.blockedTheirMessagesAndStatusDo")}
            </span>
          )}
        </span>
      </button>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t("blocking.block2", { name })}
        description={t("blocking.theirMessagesAndStatusWillNot")}
        confirmLabel={t("blocking.block3")}
        onConfirm={async () => {
          await actions.block(person);
        }}
      />
      {children}
    </section>
  );
}

/** Where the composer was, in a chat with someone the member blocked. */
export function BlockedComposerBar({ person }: { person: Person }) {
  const actions = useBlockActions();
  const [busy, setBusy] = React.useState(false);
  const name = personName(person);
  return (
    <div className="flex shrink-0 items-center justify-between gap-3 border-t bg-up-pane px-4 py-3 pb-safe" data-testid="blocked-composer-bar">
      <p className="min-w-0 flex-1 text-sm text-muted-foreground">{t("blocking.youBlockedUnblockThemToSend", { name })}</p>
      <Button
        size="sm"
        variant="outline"
        disabled={!actions.ready || busy}
        data-testid="blocked-composer-unblock"
        onClick={() => {
          setBusy(true);
          void actions.unblock(person).finally(() => setBusy(false));
        }}
      >
        {t("blocking.unblock2")}
      </Button>
    </div>
  );
}

/** Settings → Privacy: who is blocked, each with Unblock. */
export function BlockedPeopleList() {
  const { org } = useWorkspace();
  const people = usePeople(org.id);
  const blocked = useBlockedPeople();
  const actions = useBlockActions();
  const [busy, setBusy] = React.useState<string | null>(null);
  const personFor = (userId: string): Person =>
    people.data?.people.find((candidate) => candidate.userId === userId) ?? { userId, displayName: null, email: null, role: "viewer", joinedAt: "" };

  if (blocked.length === 0) {
    return (
      <p className="text-sm text-muted-foreground" data-testid="blocked-empty">
        {t("blocking.youHaveNotBlockedAnyoneTo")}
      </p>
    );
  }
  return (
    <ul className="divide-y" data-testid="blocked-list">
      {blocked.map((userId) => {
        const person = personFor(userId);
        const name = personName(person);
        return (
          <li key={userId} className="flex items-center gap-3 py-2.5" data-testid="blocked-row">
            <PersonAvatar person={person} size="sm" />
            <span dir="auto" className="up-line min-w-0 flex-1 truncate text-sm font-medium">{name}</span>
            <Button
              size="sm"
              variant="outline"
              disabled={!actions.ready || busy === userId}
              aria-label={t("blocking.unblock", { name })}
              data-testid="blocked-row-unblock"
              onClick={() => {
                setBusy(userId);
                void actions.unblock(person).finally(() => setBusy(null));
              }}
            >
              {t("blocking.unblock2")}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * A group message from someone the member blocked: one quiet line in its
 * place, with a button that shows that one message. `senderUserId` is null
 * for the member's own messages and outside groups, which are never collapsed.
 */
export function BlockedMessageGate({ senderUserId, children }: { senderUserId: string | null; children: React.ReactNode }) {
  const blocked = useIsBlocked(senderUserId);
  const [shown, setShown] = React.useState(false);
  if (!blocked || shown) return <>{children}</>;
  return (
    <li className="mt-2 flex justify-start ps-10" data-testid="blocked-message">
      <span className="flex items-center gap-2 rounded-lg bg-up-pane px-3 py-1.5 text-xs text-muted-foreground shadow-sm">
        <Ban className="h-3.5 w-3.5 shrink-0" aria-hidden />
        {blockedMessageLabel()}
        <button
          type="button"
          className="rounded font-medium text-up-accent outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          data-testid="blocked-message-show"
          onClick={() => setShown(true)}
        >
          {t("blocking.show")}
        </button>
      </span>
    </li>
  );
}
