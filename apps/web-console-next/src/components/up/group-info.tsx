"use client";

import { t } from "@/lib/i18n";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Camera, Check, LockKeyhole, LogOut, Pencil, Search, Timer, Trash2, UserPlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";
import { toBase64 } from "@/lib/up/base64";
import type { ConversationRecord } from "@/lib/up/message-store";
import { formatDisappearingDuration } from "@/lib/up/messenger";
import { mayEditGroup } from "@/lib/up/groups/settings";
import { personName, visiblePeople, type Person } from "@/lib/up/people";
import { chatPanelPath, chatPath, workspacePath } from "@/lib/up/routes";
import { MAX_GROUP_NAME_LENGTH, MAX_GROUP_PHOTO_BYTES } from "@/lib/up/wire";
import { StarredInChat } from "./actions/starred";
import { GroupAvatar, PersonAvatar } from "./avatar";
import { ChatActionsSection } from "./flow/chat-row-actions";
import { GroupDescriptionSection } from "./groups/group-description";
import { GroupSettingsSection } from "./groups/group-settings";
import { GroupInviteSection } from "./groups/invite-link";
import { useGroupMemberActions } from "./groups/member-actions";
import { useMessenger } from "./messenger-provider";
import { PhotoCropDialog, usePicturePicker } from "./photo-crop";
import { usePeople, useWorkspace } from "./workspace-context";
import { ChatMediaRow } from "./media/chat-media";

const GROUP_PHOTO_SIZES = [320, 256, 192, 128, 96] as const;

/**
 * Group info third pane (design §3.4, UP4): encrypted group name, photo and
 * description (editable by admins), member list with admin badges, and for
 * admins adding, removing and making or unmaking admins (up-groups GR-1);
 * leave group for any member. Removing and leaving ask first.
 */
export function GroupInfo({ conversation }: { conversation: ConversationRecord }) {
  const { org, user } = useWorkspace();
  const { messenger } = useMessenger();
  const people = usePeople(org.id);
  const router = useRouter();

  const isAdmin = messenger?.isGroupAdmin(conversation) ?? false;
  const canManage = isAdmin && !conversation.left;
  // The name, photo and description: admins, or everyone where the group's settings say so (up-groups GR-2).
  const canEdit = mayEditGroup(conversation, user.id) && !conversation.left;

  const [editingName, setEditingName] = React.useState(false);
  const [nameInput, setNameInput] = React.useState(conversation.groupName ?? "");
  const [cropFile, setCropFile] = React.useState<File | null>(null);
  const [addOpen, setAddOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setNameInput(conversation.groupName ?? "");
  }, [conversation.groupName]);

  const picker = usePicturePicker((file) => setCropFile(file));

  const everyone = people.data?.people ?? [];
  const byId = React.useMemo(() => new Map(everyone.map((person) => [person.userId, person])), [everyone]);
  const personFor = (userId: string): Person =>
    byId.get(userId) ?? {
      userId,
      displayName: userId === user.id ? user.displayName : null,
      email: userId === user.id ? user.email : null,
      role: "viewer",
      joinedAt: "",
    };

  const memberSet = React.useMemo(() => new Set(conversation.memberIds), [conversation.memberIds]);
  const addable = React.useMemo(
    () => everyone.filter((person) => !memberSet.has(person.userId)),
    [everyone, memberSet],
  );

  const saveName = async () => {
    if (!messenger || !nameInput.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await messenger.updateGroupInfo(conversation.id, { name: nameInput.trim() });
      setEditingName(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("groupInfo.couldNotRenameTheGroup"));
    } finally {
      setBusy(false);
    }
  };

  const removePhoto = async () => {
    if (!messenger) return;
    setBusy(true);
    setError(null);
    try {
      await messenger.updateGroupInfo(conversation.id, { photo: null });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("groupInfo.couldNotRemoveTheGroupPhoto"));
    } finally {
      setBusy(false);
    }
  };

  const memberActions = useGroupMemberActions({
    conversation,
    selfId: user.id,
    personFor,
    onError: setError,
    onLeft: () => router.push(workspacePath(org.slug)),
  });

  const groupName = conversation.groupName || t("common.group");

  return (
    <div data-testid="group-info">
      {picker.input}
      <div className="flex flex-col items-center px-6 pb-6 pt-8 text-center">
        <div className="relative">
          <GroupAvatar conversationId={conversation.id} photo={conversation.groupPhoto} size="xl" className="h-36 w-36" />
          {canEdit && (
            <button
              type="button"
              onClick={picker.pick}
              disabled={busy}
              aria-label={t("groupInfo.changeGroupPhoto")}
              data-testid="group-change-photo"
              className="absolute bottom-1 end-1 grid h-9 w-9 place-items-center rounded-full bg-up-accent text-up-accent-foreground shadow-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Camera className="h-4 w-4" />
            </button>
          )}
        </div>
        {canEdit && conversation.groupPhoto && (
          <button
            type="button"
            onClick={() => void removePhoto()}
            disabled={busy}
            data-testid="group-remove-photo"
            className="mt-2 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-destructive"
          >
            <Trash2 className="h-3.5 w-3.5" /> {t("groupInfo.removePhoto")}
          </button>
        )}

        {editingName ? (
          <div className="mt-4 flex w-full max-w-xs items-center gap-1.5">
            <input
              type="text"
              value={nameInput}
              maxLength={MAX_GROUP_NAME_LENGTH}
              autoFocus
              data-testid="group-rename-input"
              onChange={(event) => setNameInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && nameInput.trim() && !busy) void saveName();
                if (event.key === "Escape") {
                  setEditingName(false);
                  setNameInput(conversation.groupName ?? "");
                }
              }}
              className="h-9 min-w-0 flex-1 rounded-lg border bg-up-row px-3 text-sm outline-none focus-visible:border-up-accent"
            />
            <Button size="sm" data-testid="group-rename-save" loading={busy} disabled={!nameInput.trim()} onClick={() => void saveName()}>
              {t("common.save")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setEditingName(false);
                setNameInput(conversation.groupName ?? "");
              }}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        ) : (
          <div className="mt-4 flex items-center gap-1.5">
            <h3 className="text-xl font-semibold tracking-tight" data-testid="group-info-name">
              {groupName}
            </h3>
            {canEdit && (
              <button
                type="button"
                aria-label={t("groupInfo.editGroupName")}
                data-testid="group-rename-button"
                onClick={() => setEditingName(true)}
                className="grid h-7 w-7 place-items-center rounded-full text-muted-foreground hover:bg-up-row hover:text-foreground"
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
        <p className="mt-1 text-sm text-muted-foreground" data-testid="group-member-count">
          {t("groupInfo.groupMembers", { count: conversation.memberIds.length })}
        </p>
      </div>

      <GroupDescriptionSection conversation={conversation} canEdit={canEdit} />
      <div className="mb-3 border-y bg-up-pane">
        <ChatMediaRow href={chatPanelPath(org.slug, conversation.id, "media")} />
      </div>

      {error && (
        <p className="mx-4 mb-3 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive" role="alert" data-testid="group-info-error">
          {error}
        </p>
      )}

      <div className="mb-4 border-y bg-up-pane">
        <div className="flex items-start gap-3 px-5 py-3.5">
          <LockKeyhole className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <div className="text-xs text-muted-foreground">
            <p className="font-medium text-foreground">{t("groupInfo.endToEndEncrypted")}</p>
            <p className="mt-0.5">{t("groupInfo.messagesGroupNamePhotoAndDescription")}</p>
          </div>
        </div>
        {!conversation.left && (
          <div className="flex items-center gap-3 border-t px-5 py-3.5">
            <Timer className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            <div className="min-w-0 flex-1">
              <label htmlFor="group-disappearing-select" className="block text-sm font-medium">
                {t("groupInfo.disappearingMessages")}
              </label>
              <p className="text-xs text-muted-foreground">
                {formatDisappearingDuration(conversation.disappearingSeconds ?? 0)}
              </p>
            </div>
            <select
              id="group-disappearing-select"
              data-testid="disappearing-select"
              value={String(conversation.disappearingSeconds ?? 0)}
              onChange={(event) => void messenger?.setDisappearing(conversation.id, Number(event.target.value))}
              className="h-8 rounded-md border bg-background px-2 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="0">{t("common.off")}</option>
              <option value="30">{t("groupInfo.n30Seconds")}</option>
              <option value="300">{t("groupInfo.n5Minutes")}</option>
              <option value="3600">{t("groupInfo.n1Hour")}</option>
              <option value="86400">{t("groupInfo.n24Hours")}</option>
              <option value="604800">{t("groupInfo.n7Days")}</option>
            </select>
          </div>
        )}
      </div>

      <StarredInChat conversationId={conversation.id} />
      <GroupSettingsSection conversation={conversation} isAdmin={canManage} />
      {canManage && <GroupInviteSection conversation={conversation} />}

      <div className="border-y bg-up-pane">
        <div className="flex items-center justify-between px-5 pb-2 pt-3">
          <span className="text-xs font-medium text-muted-foreground">
            {t("groupInfo.members", { count: conversation.memberIds.length })}
          </span>
          {canManage && (
            <button
              type="button"
              data-testid="group-add-members"
              onClick={() => setAddOpen(true)}
              disabled={busy || addable.length === 0}
              className="inline-flex items-center gap-1 text-xs font-medium text-up-accent hover:underline disabled:opacity-50"
            >
              <UserPlus className="h-3.5 w-3.5" /> {t("groupInfo.addMembers")}
            </button>
          )}
        </div>
        <ul className="pb-2" data-testid="group-members-list">
          {conversation.memberIds.map((memberId) => {
            const person = personFor(memberId);
            const isSelf = memberId === user.id;
            const memberIsAdmin = conversation.memberRoles?.[memberId] === "admin";
            return (
              <li
                key={memberId}
                data-testid="group-member-row"
                data-user-id={memberId}
                className="flex items-center gap-3 px-5 py-2 hover:bg-up-row"
              >
                {isSelf ? (
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <PersonAvatar person={person} size="sm" />
                    <div className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{t("common.you")}</span>
                      {person.email && <span dir="auto" className="up-line block truncate text-xs text-muted-foreground">{person.email}</span>}
                    </div>
                  </div>
                ) : (
                  <Link href={chatPath(org.slug, memberId)} className="flex min-w-0 flex-1 items-center gap-3 outline-none">
                    <PersonAvatar person={person} size="sm" />
                    <div className="min-w-0 flex-1">
                      <span dir="auto" className="up-line block truncate text-sm font-medium">{personName(person)}</span>
                      {person.email && <span dir="auto" className="up-line block truncate text-xs text-muted-foreground">{person.email}</span>}
                    </div>
                  </Link>
                )}
                {memberIsAdmin && (
                  <span
                    className="rounded-full bg-up-accent-soft px-2 py-0.5 text-[11px] font-medium text-up-accent"
                    data-testid="admin-badge"
                  >
                    {t("groupInfo.admin")}
                  </span>
                )}
                {(!isSelf || memberIsAdmin) && memberActions.menuFor(memberId)}
              </li>
            );
          })}
        </ul>
      </div>

      <ChatActionsSection conversation={conversation} name={groupName} onDeleted={() => router.replace(workspacePath(org.slug))} />

      {!conversation.left && (
        <div className="px-5 py-4">
          <Button
            variant="outline"
            className="w-full justify-center gap-2 border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive"
            data-testid="leave-group"
            onClick={memberActions.askLeave}
          >
            <LogOut className="h-4 w-4" /> {t("groupInfo.leaveGroup")}
          </Button>
        </div>
      )}

      {memberActions.dialogs}

      <AddMembersDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        people={addable}
        onAdd={async (userIds) => {
          if (!messenger) return;
          await messenger.addGroupMembers(conversation.id, userIds);
        }}
      />

      <PhotoCropDialog
        file={cropFile}
        maxBytes={MAX_GROUP_PHOTO_BYTES}
        sizes={GROUP_PHOTO_SIZES}
        title={t("groupInfo.cropGroupPhoto")}
        description={t("groupInfo.dragToMoveItZoomTo")}
        onCancel={() => setCropFile(null)}
        onDone={async (encoded) => {
          if (!messenger) return;
          const bytes = new Uint8Array(await encoded.blob.arrayBuffer());
          await messenger.updateGroupInfo(conversation.id, {
            photo: { contentType: encoded.type, data: toBase64(bytes) },
          });
          setCropFile(null);
        }}
      />
    </div>
  );
}

function AddMembersDialog({
  open,
  onOpenChange,
  people,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  people: Person[];
  onAdd: (userIds: string[]) => Promise<void>;
}) {
  const [query, setQuery] = React.useState("");
  const [selected, setSelected] = React.useState<string[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) {
      setQuery("");
      setSelected([]);
      setBusy(false);
      setError(null);
    }
  }, [open]);

  const rows = visiblePeople(people, { selfId: null, query, filter: "all" });
  const selectedSet = React.useMemo(() => new Set(selected), [selected]);

  const toggle = (userId: string) => {
    setSelected((current) => (current.includes(userId) ? current.filter((id) => id !== userId) : [...current, userId]));
  };

  const submit = async () => {
    if (selected.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      await onAdd(selected);
      onOpenChange(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("groupInfo.couldNotAddMembers"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="max-w-md gap-3 p-4" data-testid="add-members-dialog">
        <DialogHeader className="px-1">
          <DialogTitle>{t("groupInfo.addMembers")}</DialogTitle>
          <DialogDescription>{t("groupInfo.choosePeopleToAddToThis")}</DialogDescription>
        </DialogHeader>
        <label className="relative block">
          <span className="sr-only">{t("common.searchPeople")}</span>
          <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("common.searchPeople")}
            className="h-9 w-full rounded-full border border-transparent bg-up-row ps-9 pe-3 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-up-accent"
          />
        </label>
        <div className="scrollbar-thin -mx-1 max-h-[45dvh] overflow-y-auto">
          {rows.map((person) => {
            const isSelected = selectedSet.has(person.userId);
            return (
              <button
                key={person.userId}
                type="button"
                data-testid="add-member-option"
                data-user-id={person.userId}
                aria-pressed={isSelected}
                onClick={() => toggle(person.userId)}
                className={cn(
                  "flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-start outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                  isSelected ? "bg-up-accent-soft" : "hover:bg-up-row",
                )}
              >
                <PersonAvatar person={person} />
                <span className="min-w-0 flex-1">
                  <span dir="auto" className="up-line block truncate text-sm font-medium leading-5">{personName(person)}</span>
                  {person.email && <span dir="auto" className="up-line block truncate text-xs leading-4 text-muted-foreground">{person.email}</span>}
                </span>
                <span
                  className={cn(
                    "grid h-5 w-5 shrink-0 place-items-center rounded-full border",
                    isSelected ? "border-up-accent bg-up-accent text-up-accent-foreground" : "border-muted-foreground/40",
                  )}
                >
                  {isSelected && <Check className="h-3.5 w-3.5" />}
                </span>
              </button>
            );
          })}
          {rows.length === 0 && (
            <p className="px-3 py-6 text-center text-xs text-muted-foreground">{t("groupInfo.everyoneInThisWorkspaceIsAlready")}</p>
          )}
        </div>
        {error && (
          <p className="px-1 text-xs text-destructive" role="alert">
            {error}
          </p>
        )}
        <DialogFooter className="pt-1">
          <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button data-testid="add-members-submit" loading={busy} disabled={selected.length === 0} onClick={() => void submit()}>
            {t("groupInfo.add")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
