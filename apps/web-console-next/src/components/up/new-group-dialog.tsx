"use client";

import { t } from "@/lib/i18n";
import * as React from "react";
import { useRouter } from "next/navigation";
import { Camera, Check, Search, Trash2, Users, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";
import { toBase64 } from "@/lib/up/base64";
import { personName, visiblePeople, type Person } from "@/lib/up/people";
import { chatPath } from "@/lib/up/routes";
import { MAX_GROUP_NAME_LENGTH, MAX_GROUP_PHOTO_BYTES, type GroupPhoto } from "@/lib/up/wire";
import { GroupAvatar, PersonAvatar } from "./avatar";
import { useMessenger } from "./messenger-provider";
import { PhotoCropDialog, usePicturePicker } from "./photo-crop";
import { useWorkspace } from "./workspace-context";

const GROUP_PHOTO_SIZES = [320, 256, 192, 128, 96] as const;

/**
 * Create a new group chat (UP4): pick members, then name the group and
 * optionally set an encrypted group photo.
 */
export function NewGroupDialog({
  open,
  onOpenChange,
  people,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  people: Person[];
}) {
  const { org } = useWorkspace();
  const { messenger } = useMessenger();
  const router = useRouter();
  const [step, setStep] = React.useState<"members" | "details">("members");
  const [query, setQuery] = React.useState("");
  const [selected, setSelected] = React.useState<string[]>([]);
  const [name, setName] = React.useState("");
  const [photo, setPhoto] = React.useState<GroupPhoto | null>(null);
  const [cropFile, setCropFile] = React.useState<File | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) {
      setStep("members");
      setQuery("");
      setSelected([]);
      setName("");
      setPhoto(null);
      setCropFile(null);
      setBusy(false);
      setError(null);
    }
  }, [open]);

  const picker = usePicturePicker((file) => setCropFile(file));
  const rows = visiblePeople(people, { selfId: null, query, filter: "all" });
  const byId = React.useMemo(() => new Map(people.map((person) => [person.userId, person])), [people]);
  const selectedSet = React.useMemo(() => new Set(selected), [selected]);

  const toggle = (userId: string) => {
    setSelected((current) => (current.includes(userId) ? current.filter((id) => id !== userId) : [...current, userId]));
  };

  const create = async () => {
    if (!messenger || selected.length === 0 || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const conversation = await messenger.createGroup({ name: name.trim(), memberIds: selected, photo });
      onOpenChange(false);
      router.push(chatPath(org.slug, conversation.id));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("newGroupDialog.couldNotCreateTheGroup"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
        <DialogContent className="max-w-md gap-3 p-4" data-testid="new-group-dialog">
          <DialogHeader className="px-1">
            <DialogTitle>{step === "members" ? t("newGroupDialog.newGroup") : t("newGroupDialog.groupDetails")}</DialogTitle>
            <DialogDescription>
              {step === "members"
                ? t("newGroupDialog.chooseWhoToAddMessagesGroup")
                : t("newGroupDialog.membersYouIncluded", { number: selected.length + 1 })}
            </DialogDescription>
          </DialogHeader>

          {step === "members" ? (
            <>
              {selected.length > 0 && (
                <div className="flex flex-wrap gap-1.5 px-1" data-testid="selected-members">
                  {selected.map((id) => {
                    const person = byId.get(id);
                    return (
                      <span
                        key={id}
                        className="inline-flex items-center gap-1 rounded-full bg-up-accent-soft px-2.5 py-1 text-xs font-medium text-up-accent"
                      >
                        {person ? personName(person) : id}
                        <button
                          type="button"
                          aria-label={t("newGroupDialog.remove", { name: person ? personName(person) : id })}
                          onClick={() => toggle(id)}
                          className="rounded-full p-0.5 hover:bg-up-accent/15"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    );
                  })}
                </div>
              )}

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
                      data-testid="group-member-option"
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
                        {person.email && (
                          <span dir="auto" className="up-line block truncate text-xs leading-4 text-muted-foreground">{person.email}</span>
                        )}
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
                  <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                    {people.length === 0 ? t("newGroupDialog.nobodyElseIsInThisWorkspace") : t("newGroupDialog.noOneMatches")}
                  </p>
                )}
              </div>

              <DialogFooter className="pt-1">
                <Button variant="outline" onClick={() => onOpenChange(false)}>
                  {t("common.cancel")}
                </Button>
                <Button data-testid="group-next" disabled={selected.length === 0} onClick={() => setStep("details")}>
                  {t("common.next")}
                </Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <div className="flex items-center gap-4 px-1 py-2">
                {picker.input}
                <div className="relative">
                  <button
                    type="button"
                    onClick={picker.pick}
                    aria-label={t("newGroupDialog.chooseGroupPhoto")}
                    data-testid="group-photo-pick"
                    className="group relative rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <GroupAvatar conversationId="new-group" photo={photo} size="xl" className="h-16 w-16" />
                    <span className="absolute inset-0 grid place-items-center rounded-full bg-black/40 text-white opacity-0 transition-opacity group-hover:opacity-100">
                      <Camera className="h-5 w-5" />
                    </span>
                  </button>
                  {photo && (
                    <button
                      type="button"
                      aria-label={t("newGroupDialog.removeGroupPhoto")}
                      onClick={() => setPhoto(null)}
                      className="absolute -bottom-1 -end-1 grid h-6 w-6 place-items-center rounded-full border bg-up-pane text-muted-foreground shadow-sm hover:text-destructive"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <label className="block">
                    <span className="sr-only">{t("newGroupDialog.groupName")}</span>
                    <input
                      type="text"
                      value={name}
                      maxLength={MAX_GROUP_NAME_LENGTH}
                      autoFocus
                      data-testid="group-name-input"
                      onChange={(event) => setName(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && name.trim() && !busy) void create();
                      }}
                      placeholder={t("newGroupDialog.groupName")}
                      className="h-10 w-full rounded-lg border bg-up-row px-3 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-up-accent"
                    />
                  </label>
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    {t("newGroupDialog.optionalPhotoStaysEncryptedInThe")}
                  </p>
                </div>
              </div>

              {error && (
                <p className="px-1 text-xs text-destructive" role="alert" data-testid="new-group-error">
                  {error}
                </p>
              )}

              <DialogFooter className="pt-1">
                <Button variant="outline" disabled={busy} onClick={() => setStep("members")}>
                  {t("common.back")}
                </Button>
                <Button
                  data-testid="create-group-submit"
                  loading={busy}
                  disabled={!name.trim() || !messenger}
                  onClick={() => void create()}
                >
                  <Users className="h-4 w-4" /> {t("newGroupDialog.createGroup")}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <PhotoCropDialog
        file={cropFile}
        maxBytes={MAX_GROUP_PHOTO_BYTES}
        sizes={GROUP_PHOTO_SIZES}
        title={t("newGroupDialog.cropGroupPhoto")}
        description={t("newGroupDialog.dragToMoveItZoomTo")}
        onCancel={() => setCropFile(null)}
        onDone={async (encoded) => {
          const bytes = new Uint8Array(await encoded.blob.arrayBuffer());
          setPhoto({ contentType: encoded.type, data: toBase64(bytes) });
          setCropFile(null);
        }}
      />
    </>
  );
}
