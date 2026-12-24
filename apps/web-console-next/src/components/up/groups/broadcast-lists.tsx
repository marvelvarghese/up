"use client";

import * as React from "react";
import { ArrowLeft, Check, Megaphone, Pencil, Plus, Search, SendHorizontal, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";
import {
  MAX_BROADCAST_MEMBERS,
  MAX_BROADCAST_NAME_LENGTH,
  broadcastLists,
  broadcastSent,
  sendBroadcast,
  type BroadcastList,
} from "@/lib/up/groups/broadcast";
import { deleteBroadcastListEverywhere, saveBroadcastListEverywhere } from "@/lib/up/groups/own-sync";
import { GROUP_STRINGS, nameList } from "@/lib/up/groups/strings";
import { personName, visiblePeople, type Person } from "@/lib/up/people";
import { MAX_TEXT_LENGTH } from "@/lib/up/wire";
import { PersonAvatar } from "../avatar";
import { useMessenger } from "../messenger-provider";

const S = GROUP_STRINGS.broadcast;

type View = { kind: "lists" } | { kind: "edit"; list: BroadcastList | null } | { kind: "list"; id: string };

/**
 * Broadcast lists (up-groups GR-6): the member's saved lists, making and
 * changing one, and sending a message to one. Everything here is on the
 * member's devices; the server sees only the direct messages a send makes.
 */
export function BroadcastListsDialog({ open, onOpenChange, people }: { open: boolean; onOpenChange(open: boolean): void; people: Person[] }) {
  const { messenger } = useMessenger();
  const [view, setView] = React.useState<View>({ kind: "lists" });
  const [, setVersion] = React.useState(0);

  React.useEffect(() => {
    if (open) setView({ kind: "lists" });
  }, [open]);

  // Another of this member's devices may change a list while this is open.
  React.useEffect(() => {
    if (!messenger || !open) return;
    return messenger.subscribe(() => setVersion((v) => v + 1));
  }, [messenger, open]);

  const lists = messenger ? broadcastLists(messenger.store) : [];
  const current = view.kind === "list" ? (lists.find((list) => list.id === view.id) ?? null) : null;
  const refresh = () => setVersion((v) => v + 1);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md gap-3 p-4" data-testid="broadcast-dialog">
        {view.kind === "lists" || (view.kind === "list" && !current) ? (
          <>
            <DialogHeader className="px-1">
              <DialogTitle>{S.title}</DialogTitle>
              <DialogDescription>{S.help}</DialogDescription>
            </DialogHeader>
            <div className="scrollbar-thin -mx-1 max-h-[45dvh] overflow-y-auto" data-testid="broadcast-lists">
              {lists.map((list) => (
                <button
                  key={list.id}
                  type="button"
                  data-testid="broadcast-list-row"
                  onClick={() => setView({ kind: "list", id: list.id })}
                  className="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-start outline-none hover:bg-up-row focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-up-accent-soft text-up-accent">
                    <Megaphone className="h-5 w-5" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span dir="auto" className="up-line block truncate text-sm font-medium">{list.name}</span>
                    <span className="block text-xs text-muted-foreground">{S.recipients(list.memberIds.length)}</span>
                  </span>
                </button>
              ))}
              {lists.length === 0 && (
                <p className="px-3 py-6 text-center text-xs text-muted-foreground" data-testid="broadcast-empty">
                  {S.empty}
                </p>
              )}
            </div>
            <DialogFooter className="pt-1">
              <Button data-testid="broadcast-new" disabled={!messenger} onClick={() => setView({ kind: "edit", list: null })}>
                <Plus className="h-4 w-4" aria-hidden /> {S.create}
              </Button>
            </DialogFooter>
          </>
        ) : view.kind === "edit" ? (
          <ListEditor
            list={view.list}
            people={people}
            onCancel={() => setView(view.list ? { kind: "list", id: view.list.id } : { kind: "lists" })}
            onSaved={(list) => {
              refresh();
              setView({ kind: "list", id: list.id });
            }}
          />
        ) : (
          current && (
            <ListThread
              list={current}
              people={people}
              onBack={() => setView({ kind: "lists" })}
              onEdit={() => setView({ kind: "edit", list: current })}
              onChanged={refresh}
            />
          )
        )}
      </DialogContent>
    </Dialog>
  );
}

function ListEditor({
  list,
  people,
  onCancel,
  onSaved,
}: {
  list: BroadcastList | null;
  people: Person[];
  onCancel(): void;
  onSaved(list: BroadcastList): void;
}) {
  const { messenger } = useMessenger();
  const [name, setName] = React.useState(list?.name ?? "");
  const [chosen, setChosen] = React.useState<string[]>(list?.memberIds ?? []);
  const [query, setQuery] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const rows = visiblePeople(people, { selfId: null, query, filter: "all" });
  const chosenSet = new Set(chosen);
  const toggle = (userId: string) => setChosen((current) => (current.includes(userId) ? current.filter((id) => id !== userId) : [...current, userId]));

  const save = async () => {
    if (!messenger) return;
    setBusy(true);
    setError(null);
    try {
      onSaved(await saveBroadcastListEverywhere(messenger.groups, { ...(list ? { id: list.id } : {}), name, memberIds: chosen }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : S.saveFailed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <DialogHeader className="px-1">
        <DialogTitle>{list ? S.editTitle : S.newTitle}</DialogTitle>
        <DialogDescription>{S.help}</DialogDescription>
      </DialogHeader>
      <label className="block">
        <span className="sr-only">{S.nameLabel}</span>
        <input
          type="text"
          value={name}
          maxLength={MAX_BROADCAST_NAME_LENGTH}
          autoFocus
          placeholder={S.namePlaceholder}
          data-testid="broadcast-name-input"
          onChange={(event) => setName(event.target.value)}
          className="h-9 w-full rounded-lg border bg-up-row px-3 text-sm outline-none focus-visible:border-up-accent"
        />
      </label>
      <label className="relative block">
        <span className="sr-only">{S.search}</span>
        <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={S.search}
          className="h-9 w-full rounded-full border border-transparent bg-up-row ps-9 pe-3 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-up-accent"
        />
      </label>
      <div className="scrollbar-thin -mx-1 max-h-[36dvh] overflow-y-auto">
        {rows.map((person) => {
          const selected = chosenSet.has(person.userId);
          return (
            <button
              key={person.userId}
              type="button"
              aria-pressed={selected}
              data-testid="broadcast-person"
              data-user-id={person.userId}
              disabled={!selected && chosen.length >= MAX_BROADCAST_MEMBERS}
              onClick={() => toggle(person.userId)}
              className={cn(
                "flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-start outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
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
      <p className="px-1 text-xs text-muted-foreground" aria-live="polite" data-testid="broadcast-chosen">
        {S.chosen(chosen.length)}
      </p>
      {error && (
        <p className="px-1 text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
      <DialogFooter className="pt-1">
        <Button variant="outline" disabled={busy} onClick={onCancel}>
          {S.cancel}
        </Button>
        <Button data-testid="broadcast-save" loading={busy} disabled={!name.trim() || chosen.length === 0} onClick={() => void save()}>
          {S.save}
        </Button>
      </DialogFooter>
    </>
  );
}

function ListThread({
  list,
  people,
  onBack,
  onEdit,
  onChanged,
}: {
  list: BroadcastList;
  people: Person[];
  onBack(): void;
  onEdit(): void;
  onChanged(): void;
}) {
  const { messenger } = useMessenger();
  const [text, setText] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [removing, setRemoving] = React.useState(false);
  const byId = new Map(people.map((person) => [person.userId, person]));
  const names = list.memberIds.map((id) => byId.get(id)).filter((person): person is Person => Boolean(person)).map(personName);
  const sent = messenger ? broadcastSent(messenger.store, list.id) : [];

  const send = async () => {
    if (!messenger || !text.trim() || sending) return;
    setSending(true);
    setError(null);
    try {
      await sendBroadcast(messenger.groups, messenger, list.id, text);
      setText("");
      onChanged();
    } catch {
      setError(S.failed);
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <DialogHeader className="px-1">
        <div className="flex items-center gap-1">
          <button
            type="button"
            aria-label={S.back}
            data-testid="broadcast-back"
            onClick={onBack}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-up-row focus-visible:ring-2 focus-visible:ring-ring max-sm:h-11 max-sm:w-11"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <DialogTitle className="min-w-0 flex-1 truncate" data-testid="broadcast-list-name">
            {list.name}
          </DialogTitle>
          <button
            type="button"
            aria-label={S.edit}
            data-testid="broadcast-edit"
            onClick={onEdit}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-up-row focus-visible:ring-2 focus-visible:ring-ring max-sm:h-11 max-sm:w-11"
          >
            <Pencil className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label={S.remove}
            data-testid="broadcast-delete"
            onClick={() => setRemoving(true)}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-destructive/10 hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring max-sm:h-11 max-sm:w-11"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
        <DialogDescription data-testid="broadcast-recipients">
          {S.recipients(list.memberIds.length)}
          {names.length > 0 && <span className="block truncate">{nameList(names)}</span>}
        </DialogDescription>
      </DialogHeader>

      <ol className="scrollbar-thin -mx-1 flex max-h-[36dvh] flex-col gap-2 overflow-y-auto px-1" data-testid="broadcast-sent">
        {sent.map((message) => (
          <li key={message.id} className="ms-auto max-w-[85%] rounded-xl bg-up-bubble-own px-3 py-2 text-sm text-up-bubble-own-foreground" data-testid="broadcast-sent-row">
            <p dir="auto" className="whitespace-pre-wrap break-words">{message.body}</p>
            <p className="mt-1 text-[11px] opacity-70">
              {S.sentTo(message.copies.length)}
              {message.failed.length > 0 && <span className="block">{S.notSentTo(message.failed.length)}</span>}
            </p>
          </li>
        ))}
        {sent.length === 0 && <li className="py-6 text-center text-xs text-muted-foreground">{S.nothingSent}</li>}
      </ol>

      <form
        className="flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <label className="min-w-0 flex-1">
          <span className="sr-only">{S.messageLabel(list.name)}</span>
          <textarea
            value={text}
            dir={text ? "auto" : undefined}
            rows={2}
            maxLength={MAX_TEXT_LENGTH}
            placeholder={S.messagePlaceholder}
            data-testid="broadcast-input"
            onChange={(event) => setText(event.target.value)}
            className="w-full resize-none rounded-2xl border border-transparent bg-up-row px-3.5 py-2.5 text-[16px] outline-none placeholder:text-muted-foreground focus-visible:border-up-accent wide:text-sm"
          />
        </label>
        <button
          type="submit"
          aria-label={S.send}
          data-testid="broadcast-send"
          disabled={!messenger || sending || !text.trim()}
          className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-up-accent text-up-accent-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-50"
        >
          <SendHorizontal className="h-5 w-5" aria-hidden />
        </button>
      </form>
      {error && (
        <p className="px-1 text-xs text-destructive" role="alert" data-testid="broadcast-error">
          {error}
        </p>
      )}

      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={S.removeTitle(list.name)}
        description={S.removeBody}
        confirmLabel={S.removeConfirm}
        onConfirm={async () => {
          if (!messenger) return;
          await deleteBroadcastListEverywhere(messenger.groups, list.id);
          onChanged();
          onBack();
        }}
      />
    </>
  );
}
