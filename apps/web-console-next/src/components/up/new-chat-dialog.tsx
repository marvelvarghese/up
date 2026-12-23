"use client";

import { t } from "@/lib/i18n";
import * as React from "react";
import { Search, UserPlus, Users } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { visiblePeople, type Person } from "@/lib/up/people";
import { chatPath } from "@/lib/up/routes";
import { PersonRow } from "./chat-list";
import { useWorkspace } from "./workspace-context";

/** "New chat": pick someone in the workspace, start a group, or invite someone who is not. */
export function NewChatDialog({
  open,
  onOpenChange,
  people,
  onInvite,
  onNewGroup,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  people: Person[];
  onInvite: () => void;
  onNewGroup?: () => void;
}) {
  const { org } = useWorkspace();
  const [query, setQuery] = React.useState("");
  React.useEffect(() => {
    if (!open) setQuery("");
  }, [open]);
  const rows = visiblePeople(people, { selfId: null, query, filter: "all" });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md gap-3 p-4" data-testid="new-chat-dialog">
        <DialogHeader className="px-1">
          <DialogTitle>{t("newChatDialog.newChat")}</DialogTitle>
          <DialogDescription>{t("newChatDialog.chooseSomeoneIn", { name: org.name })}</DialogDescription>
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
        <div className="scrollbar-thin -mx-1 max-h-[50dvh] overflow-y-auto">
          {onNewGroup && (
            <button
              type="button"
              data-testid="new-group-action"
              onClick={onNewGroup}
              className="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-start text-sm font-medium outline-none hover:bg-up-row focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="grid h-10 w-10 place-items-center rounded-full bg-up-accent-soft text-up-accent">
                <Users className="h-5 w-5" aria-hidden />
              </span>
              {t("newChatDialog.newGroup")}
            </button>
          )}
          <button
            type="button"
            onClick={onInvite}
            className="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-start text-sm font-medium outline-none hover:bg-up-row focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="grid h-10 w-10 place-items-center rounded-full bg-up-accent-soft text-up-accent">
              <UserPlus className="h-5 w-5" aria-hidden />
            </span>
            {t("newChatDialog.invitePeople")}
          </button>
          {rows.map((person) => (
            <PersonRow
              key={person.userId}
              person={person}
              href={chatPath(org.slug, person.userId)}
              active={false}
              onNavigate={() => onOpenChange(false)}
            />
          ))}
          {rows.length === 0 && (
            <p className="px-3 py-6 text-center text-xs text-muted-foreground">
              {people.length === 0 ? t("newChatDialog.nobodyElseIsInThisWorkspace") : t("newChatDialog.noOneMatches")}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
