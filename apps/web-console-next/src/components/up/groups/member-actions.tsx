"use client";

import { t } from "@/lib/i18n";
import * as React from "react";
import { Check, MoreVertical, ShieldMinus, ShieldPlus, UserMinus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/cn";
import { changeGroupAdmins, isAdmin, leaveGroup, mustNameSuccessor } from "@/lib/up/groups/roles";
import { GROUP_STRINGS } from "@/lib/up/groups/strings";
import type { ConversationRecord } from "@/lib/up/message-store";
import { personName, type Person } from "@/lib/up/people";
import { PersonAvatar } from "../avatar";
import { useMessenger } from "../messenger-provider";

const S = GROUP_STRINGS;

type Asking =
  | { kind: "remove"; userId: string }
  | { kind: "leave" }
  /** The only admin stops being one: who takes over. */
  | { kind: "step-down" }
  | null;

export interface GroupMemberActions {
  /** The menu button of a member's row, or null when there is nothing this member may do there. */
  menuFor(memberId: string): React.ReactNode;
  askLeave(): void;
  dialogs: React.ReactNode;
}

/**
 * What a member can do to the people of a group from group info (up-groups
 * GR-1): make or unmake an admin, remove someone, leave. Removing and
 * leaving ask first; the only admin names who takes over before going.
 */
export function useGroupMemberActions(options: {
  conversation: ConversationRecord;
  selfId: string;
  personFor(userId: string): Person;
  onError(message: string | null): void;
  onLeft(): void;
}): GroupMemberActions {
  const { conversation, selfId, personFor, onError, onLeft } = options;
  const { messenger } = useMessenger();
  const [asking, setAsking] = React.useState<Asking>(null);
  const [successor, setSuccessor] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const canManage = isAdmin(conversation, selfId) && !conversation.left;
  const groupName = conversation.groupName || t("common.group");
  const onlyAdmin = mustNameSuccessor(conversation, selfId);
  const others = conversation.memberIds.filter((id) => id !== selfId);

  const close = () => {
    setAsking(null);
    setSuccessor(null);
  };

  const run = async (work: () => Promise<void>, failed: string): Promise<boolean> => {
    if (!messenger) return false;
    setBusy(true);
    onError(null);
    try {
      await work();
      return true;
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : failed);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const setRole = (userId: string, admin: boolean) =>
    void run(
      () => changeGroupAdmins(messenger!.groups, conversation.id, admin ? { promote: [userId] } : { demote: [userId] }),
      S.roles.failed,
    );

  const menuFor = (memberId: string): React.ReactNode => {
    if (!canManage) return null;
    const self = memberId === selfId;
    const memberIsAdmin = isAdmin(conversation, memberId);
    const name = personName(personFor(memberId));
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={self ? S.roles.ownMenu : S.roles.menu(name)}
            data-testid="member-menu"
            data-user-id={memberId}
            disabled={busy}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-up-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 max-sm:h-11 max-sm:w-11"
          >
            <MoreVertical className="h-4 w-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" data-testid="member-menu-items">
          {self ? (
            <DropdownMenuItem
              data-testid="step-down-admin"
              onSelect={() => (onlyAdmin ? setAsking({ kind: "step-down" }) : setRole(selfId, false))}
            >
              <ShieldMinus className="h-4 w-4" aria-hidden /> {S.roles.stepDown}
            </DropdownMenuItem>
          ) : (
            <>
              {memberIsAdmin ? (
                <DropdownMenuItem data-testid="dismiss-admin" onSelect={() => setRole(memberId, false)}>
                  <ShieldMinus className="h-4 w-4" aria-hidden /> {S.roles.dismissAdmin}
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem data-testid="make-admin" onSelect={() => setRole(memberId, true)}>
                  <ShieldPlus className="h-4 w-4" aria-hidden /> {S.roles.makeAdmin}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                data-testid="remove-member"
                data-user-id={memberId}
                className="text-destructive focus:text-destructive"
                onSelect={() => setAsking({ kind: "remove", userId: memberId })}
              >
                <UserMinus className="h-4 w-4" aria-hidden /> {S.remove.action}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };

  const removing = asking?.kind === "remove" ? asking.userId : null;
  const removingName = removing ? personName(personFor(removing)) : "";
  const choosing = asking?.kind === "step-down" || (asking?.kind === "leave" && onlyAdmin);

  const dialogs = (
    <>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && close()}
        title={S.remove.title(removingName)}
        description={S.remove.body(removingName, groupName)}
        confirmLabel={S.remove.confirm}
        onConfirm={async () => {
          if (!removing) return;
          await run(() => messenger!.removeGroupMember(conversation.id, removing), S.remove.failed);
        }}
      />
      <ConfirmDialog
        open={asking?.kind === "leave" && !onlyAdmin}
        onOpenChange={(open) => !open && close()}
        title={S.leave.title(groupName)}
        description={S.leave.body}
        confirmLabel={S.leave.confirm}
        onConfirm={async () => {
          if (await run(() => leaveGroup(messenger!.groups, conversation.id), S.leave.failed)) onLeft();
        }}
      />
      <Dialog open={choosing} onOpenChange={(open) => !open && !busy && close()}>
        <DialogContent className="max-w-md gap-3" data-testid="successor-dialog">
          <DialogHeader>
            <DialogTitle>{asking?.kind === "leave" ? S.leave.title(groupName) : S.roles.successorTitle}</DialogTitle>
            <DialogDescription>{asking?.kind === "leave" ? S.leave.bodyLastAdmin : S.roles.successorStepDown}</DialogDescription>
          </DialogHeader>
          <div className="scrollbar-thin -mx-1 max-h-[40dvh] overflow-y-auto" role="radiogroup" aria-label={S.roles.successorTitle}>
            {others.map((memberId) => {
              const person = personFor(memberId);
              const selected = successor === memberId;
              return (
                <button
                  key={memberId}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-testid="successor-option"
                  data-user-id={memberId}
                  onClick={() => setSuccessor(memberId)}
                  className={cn(
                    "flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-start outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                    selected ? "bg-up-accent-soft" : "hover:bg-up-row",
                  )}
                >
                  <PersonAvatar person={person} size="sm" />
                  <span dir="auto" className="up-line min-w-0 flex-1 truncate text-sm font-medium">{personName(person)}</span>
                  <span
                    className={cn(
                      "grid h-5 w-5 shrink-0 place-items-center rounded-full border",
                      selected ? "border-up-accent bg-up-accent text-up-accent-foreground" : "border-muted-foreground/40",
                    )}
                  >
                    {selected && <Check className="h-3.5 w-3.5" />}
                  </span>
                </button>
              );
            })}
          </div>
          <DialogFooter>
            <Button variant="ghost" disabled={busy} onClick={close}>
              {S.description.cancel}
            </Button>
            <Button
              variant={asking?.kind === "leave" ? "destructive" : "default"}
              data-testid="successor-confirm"
              loading={busy}
              disabled={!successor}
              onClick={() => {
                if (!successor || !asking) return;
                const leaving = asking.kind === "leave";
                void run(
                  () =>
                    leaving
                      ? leaveGroup(messenger!.groups, conversation.id, { successor })
                      : changeGroupAdmins(messenger!.groups, conversation.id, { promote: [successor], demote: [selfId] }),
                  leaving ? S.leave.failed : S.roles.failed,
                ).then((done) => {
                  close();
                  if (done && leaving) onLeft();
                });
              }}
            >
              {asking?.kind === "leave" ? S.leave.confirm : S.roles.successorConfirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );

  return { menuFor, askLeave: () => setAsking({ kind: "leave" }), dialogs };
}
