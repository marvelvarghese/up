"use client";

import * as React from "react";
import { Check, Lock, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";
import type { StatusAudienceSetting } from "@/lib/up/groups/status-audience";
import { GROUP_STRINGS } from "@/lib/up/groups/strings";
import { personName, visiblePeople, type Person } from "@/lib/up/people";
import { PersonAvatar } from "../avatar";

const S = GROUP_STRINGS.statusPrivacy;
type Mode = StatusAudienceSetting["mode"];

/** One line for the choice as it stands. */
export function statusAudienceSummary(setting: StatusAudienceSetting): string {
  if (setting.mode === "except") return S.summaryExcept(setting.userIds.length);
  if (setting.mode === "only") return S.summaryOnly(setting.userIds.length);
  return S.summaryEveryone;
}

/**
 * The row under "My status" that says who sees the member's Status, and the
 * dialog that changes it (up-groups GR-5): everyone, everyone except some
 * people, or only some people. The choice is for the updates posted from now
 * on; one already posted keeps the audience it went to.
 */
export function StatusPrivacy({
  setting,
  people,
  selfId,
  onSave,
}: {
  setting: StatusAudienceSetting;
  people: Person[];
  selfId: string;
  onSave(setting: StatusAudienceSetting): Promise<void>;
}) {
  const [open, setOpen] = React.useState(false);
  const [mode, setMode] = React.useState<Mode>(setting.mode);
  const [chosen, setChosen] = React.useState<string[]>([]);
  const [query, setQuery] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setMode(setting.mode);
    setChosen(setting.mode === "everyone" ? [] : setting.userIds);
    setQuery("");
    setError(null);
    // When it opens: what the member picks next must not be reset under them.
  }, [open]);

  const rows = visiblePeople(people, { selfId, query, filter: "all" });
  const chosenSet = new Set(chosen);
  const toggle = (userId: string) => setChosen((current) => (current.includes(userId) ? current.filter((id) => id !== userId) : [...current, userId]));
  // "Only" with nobody would be a Status no one can see.
  const incomplete = mode === "only" && chosen.length === 0;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSave(mode === "everyone" ? { mode } : { mode, userIds: chosen });
      setOpen(false);
    } catch {
      setError(S.failed);
    } finally {
      setBusy(false);
    }
  };

  const option = (value: Mode, label: string, help: string) => (
    <button
      type="button"
      role="radio"
      aria-checked={mode === value}
      data-testid={`status-audience-${value}`}
      onClick={() => setMode(value)}
      className={cn(
        "flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring",
        mode === value ? "bg-up-accent-soft" : "hover:bg-up-row",
      )}
    >
      <span
        className={cn(
          "mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full border",
          mode === value ? "border-up-accent bg-up-accent text-up-accent-foreground" : "border-muted-foreground/40",
        )}
      >
        {mode === value && <Check className="h-3.5 w-3.5" />}
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-medium">{label}</span>
        <span className="block text-xs text-muted-foreground">{help}</span>
      </span>
    </button>
  );

  return (
    <>
      <button
        type="button"
        data-testid="status-privacy"
        onClick={() => setOpen(true)}
        className="flex w-full items-center gap-3 px-4 py-2 text-start outline-none hover:bg-up-row focus-visible:bg-up-row"
      >
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-up-row text-muted-foreground">
          <Lock className="h-4 w-4" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] font-medium leading-5">{S.title}</span>
          <span className="block truncate text-xs leading-4 text-muted-foreground" data-testid="status-privacy-summary">
            {statusAudienceSummary(setting)}
          </span>
        </span>
      </button>

      <Dialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
        <DialogContent className="max-w-md gap-3 p-4" data-testid="status-privacy-dialog">
          <DialogHeader className="px-1">
            <DialogTitle>{S.dialogTitle}</DialogTitle>
            <DialogDescription>{S.dialogHelp}</DialogDescription>
          </DialogHeader>
          <div role="radiogroup" aria-label={S.dialogTitle} className="flex flex-col gap-1">
            {option("everyone", S.everyone, S.everyoneHelp)}
            {option("except", S.except, S.exceptHelp)}
            {option("only", S.only, S.onlyHelp)}
          </div>
          {mode !== "everyone" && (
            <>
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
              <div className="scrollbar-thin -mx-1 max-h-[32dvh] overflow-y-auto" data-testid="status-audience-people">
                {rows.map((person) => {
                  const selected = chosenSet.has(person.userId);
                  return (
                    <button
                      key={person.userId}
                      type="button"
                      aria-pressed={selected}
                      data-testid="status-audience-person"
                      data-user-id={person.userId}
                      onClick={() => toggle(person.userId)}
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
              <p className="px-1 text-xs text-muted-foreground" aria-live="polite" data-testid="status-audience-count">
                {mode === "except" ? S.countExcept(chosen.length) : S.countOnly(chosen.length)}
              </p>
            </>
          )}
          {error && (
            <p className="px-1 text-xs text-destructive" role="alert">
              {error}
            </p>
          )}
          <DialogFooter className="pt-1">
            <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>
              {S.cancel}
            </Button>
            <Button data-testid="status-privacy-save" loading={busy} disabled={incomplete} onClick={() => void save()}>
              {S.save}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
