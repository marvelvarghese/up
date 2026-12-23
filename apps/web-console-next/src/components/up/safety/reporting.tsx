"use client";

/**
 * Reporting, on screen (up-safety SF-2): the dialog a member reports from
 * (opened from contact info or a message's menu), and the owners' queue in
 * Settings → Workspace. What a report is and what it discloses is in
 * `lib/up/safety/reports.ts` and the epic's design.md.
 */

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Bot, Flag } from "lucide-react";
import type { MemberReport, ReportReason } from "@saas/contracts/messaging";
import { REPORT_LIMITS } from "@saas/contracts/messaging";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/components/ui/toast";
import { wrap } from "@/lib/api";
import { useSession } from "@/lib/session";
import type { StoredMessage } from "@/lib/up/message-store";
import { personName, type Person } from "@/lib/up/people";
import { REPORT_REASON_CHOICES, buildReport, offeredMessages, reportReasonLabel } from "@/lib/up/safety/reports";
import { PersonAvatar } from "../avatar";
import { useMessenger } from "../messenger-provider";
import { peopleKey, usePeople, useWorkspace } from "../workspace-context";
import { useBlockActions, useIsBlocked } from "./blocking";

/** What a report is being made about. */
export interface ReportTarget {
  userId: string;
  /** The chat it was opened from, whose messages can be attached; null if there is none yet. */
  conversationId: string | null;
  /** The message it was opened from, if any. */
  messageId: string | null;
}

const ReportCtx = React.createContext<{ open(target: ReportTarget): void }>({ open: () => {} });

/** Opens the report dialog: `useReporting().open({ … })`. */
export function useReporting(): { open(target: ReportTarget): void } {
  return React.useContext(ReportCtx);
}

const placeholder = (userId: string): Person => ({ userId, displayName: null, email: null, role: "viewer", joinedAt: "" });

function when(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? "" : at.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** Mounted once, inside the messenger: holds the one report dialog. */
export function ReportHost({ children }: { children: React.ReactNode }) {
  const [target, setTarget] = React.useState<ReportTarget | null>(null);
  const value = React.useMemo(() => ({ open: setTarget }), []);
  return (
    <ReportCtx.Provider value={value}>
      {children}
      {target && <ReportDialog target={target} onClose={() => setTarget(null)} />}
    </ReportCtx.Provider>
  );
}

function ReportDialog({ target, onClose }: { target: ReportTarget; onClose: () => void }) {
  const { org } = useWorkspace();
  const { client } = useSession();
  const { messenger } = useMessenger();
  const people = usePeople(org.id);
  const { toast } = useToast();
  const blocked = useIsBlocked(target.userId);
  const blockActions = useBlockActions();
  const person = people.data?.people.find((candidate) => candidate.userId === target.userId) ?? placeholder(target.userId);
  const name = personName(person);

  const [reason, setReason] = React.useState<ReportReason | null>(null);
  const [note, setNote] = React.useState("");
  const [offered, setOffered] = React.useState<StoredMessage[] | null>(null);
  const [chosen, setChosen] = React.useState<Set<string>>(new Set());
  const [busy, setBusy] = React.useState(false);
  const [sent, setSent] = React.useState(false);

  // What this device has of the person's messages in the chat the report was opened from.
  React.useEffect(() => {
    let cancelled = false;
    if (!messenger || !target.conversationId) {
      setOffered([]);
      return;
    }
    void messenger.store
      .page(target.conversationId, null, 400)
      .then((page) => {
        if (cancelled) return;
        const list = offeredMessages(page, target.userId, target.messageId);
        setOffered(list);
        // Opened from a message: that message is ticked. From contact info nothing is, until the member ticks it.
        setChosen(new Set(target.messageId && list.some((m) => m.id === target.messageId) ? [target.messageId] : []));
      })
      .catch(() => !cancelled && setOffered([]));
    return () => {
      cancelled = true;
    };
  }, [messenger, target.conversationId, target.userId, target.messageId]);

  const toggle = (id: string) =>
    setChosen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const send = async () => {
    if (!reason) return;
    setBusy(true);
    const body = buildReport({ reportedUserId: target.userId, reason, note, offered: offered ?? [], chosenIds: chosen });
    const result = await wrap(() => client.messaging.createReport(org.id, body));
    setBusy(false);
    if (!result.ok) {
      toast({ kind: "error", title: "Could not send the report", description: result.error.message });
      return;
    }
    setSent(true);
  };

  if (sent) {
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent data-testid="report-sent">
          <DialogHeader>
            <DialogTitle>Report sent</DialogTitle>
            <DialogDescription>
              The owners of {org.name} can now see it. {name} is not told. You will not hear what the owners decide.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            {!blocked && (
              <Button
                variant="outline"
                disabled={!blockActions.ready || busy}
                data-testid="report-then-block"
                onClick={() => {
                  setBusy(true);
                  void blockActions.block(person).finally(onClose);
                }}
              >
                Block {name} too
              </Button>
            )}
            <Button onClick={onClose} data-testid="report-done">
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  const count = chosen.size;
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent data-testid="report-dialog" className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Report {name}</DialogTitle>
          <DialogDescription>
            Your report goes to the owners of {org.name}. {name} is not told.
          </DialogDescription>
        </DialogHeader>

        <fieldset className="mt-1">
          <legend className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">What is wrong?</legend>
          <ul className="divide-y rounded-lg border">
            {REPORT_REASON_CHOICES.map((choice) => (
              <li key={choice.id}>
                <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 text-sm">
                  <input
                    type="radio"
                    name="report-reason"
                    className="h-4 w-4 accent-[hsl(var(--up-accent))]"
                    checked={reason === choice.id}
                    onChange={() => setReason(choice.id)}
                    data-testid={`report-reason-${choice.id}`}
                  />
                  {choice.label}
                </label>
              </li>
            ))}
          </ul>
        </fieldset>

        <label className="mt-3 block text-xs font-semibold uppercase tracking-wide text-muted-foreground" htmlFor="report-note">
          Anything to add (optional)
        </label>
        <textarea
          id="report-note"
          data-testid="report-note"
          value={note}
          maxLength={REPORT_LIMITS.noteMax}
          onChange={(event) => setNote(event.target.value)}
          rows={3}
          className="mt-1.5 w-full rounded-lg border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />

        <section className="mt-3" aria-label="Messages to attach" data-testid="report-evidence">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Attach their messages (your choice)</h3>
          {offered === null ? (
            <Skeleton className="mt-2 h-10 w-full" />
          ) : offered.length === 0 ? (
            <p className="mt-1.5 text-xs text-muted-foreground" data-testid="report-evidence-none">
              There are no text messages from {name} on this device to attach. You can still send the report.
            </p>
          ) : (
            <>
              <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                Messages are end-to-end encrypted: nobody but the people in the chat can read them unless you attach them here. A
                message you tick leaves that protection: it is sent to Up, kept encrypted with a key used only for reports, and shown
                only to the owners of {org.name}. It is deleted when an owner dismisses the report, or after{" "}
                {REPORT_LIMITS.retentionDays} days.
              </p>
              <ul className="mt-2 divide-y rounded-lg border">
                {offered.map((message) => (
                  <li key={message.id}>
                    <label className="flex min-h-11 cursor-pointer items-start gap-3 px-3 py-2 text-sm">
                      <input
                        type="checkbox"
                        className="mt-0.5 h-4 w-4 shrink-0 accent-[hsl(var(--up-accent))]"
                        checked={chosen.has(message.id)}
                        onChange={() => toggle(message.id)}
                        data-testid="report-evidence-item"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block whitespace-pre-wrap break-words">{message.body}</span>
                        <span className="block text-xs text-muted-foreground">{when(message.sentAt)}</span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        <p className="mt-3 text-xs font-medium" data-testid="report-summary" aria-live="polite">
          {count === 0
            ? "Nothing from your chats will be sent: only your reason and what you wrote above."
            : `${count} ${count === 1 ? "message" : "messages"} from ${name} will be sent for the owners to read.`}
        </p>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void send()} disabled={!reason || busy} data-testid="report-send">
            {busy ? "Sending…" : "Send report"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Contact info: Report, under Block. */
export function ReportPersonRow({ person, conversationId }: { person: Person; conversationId: string | null }) {
  const reporting = useReporting();
  return (
    <button
      type="button"
      data-testid="report-person"
      onClick={() => reporting.open({ userId: person.userId, conversationId, messageId: null })}
      className="flex min-h-12 w-full items-center gap-4 border-t px-5 py-3 text-left text-sm font-medium text-destructive outline-none hover:bg-up-row focus-visible:bg-up-row"
    >
      <Flag className="h-5 w-5 shrink-0" aria-hidden />
      Report {personName(person)}
    </button>
  );
}

// -- the owners' queue ---------------------------------------------------------------

/**
 * Settings → Workspace → Reports, for owners. Reports of people; each can be
 * dismissed, or the member removed from the workspace (which marks the
 * report acted on). Renders nothing for anyone who is not an owner.
 */
export function ReportsQueue() {
  const { org, user } = useWorkspace();
  const { client } = useSession();
  const { toast } = useToast();
  const qc = useQueryClient();
  const people = usePeople(org.id);
  const me = people.data?.people.find((person) => person.userId === user.id) ?? null;
  const owner = me?.role === "owner";
  const [reports, setReports] = React.useState<MemberReport[] | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [removing, setRemoving] = React.useState<MemberReport | null>(null);
  const [suspending, setSuspending] = React.useState<MemberReport | null>(null);

  const load = React.useCallback(async () => {
    const result = await wrap(() => client.messaging.listReports(org.id));
    if (result.ok) {
      setReports(result.data.reports);
      setFailed(false);
    } else {
      setFailed(true);
    }
  }, [client, org.id]);

  React.useEffect(() => {
    if (owner) void load();
  }, [owner, load]);

  if (!owner) return null;

  const personFor = (userId: string): Person => people.data?.people.find((candidate) => candidate.userId === userId) ?? placeholder(userId);

  const resolve = async (report: MemberReport, state: "dismissed" | "acted") => {
    setBusy(report.id);
    const result = await wrap(() => client.messaging.resolveReport(org.id, report.id, { state }));
    setBusy(null);
    if (!result.ok) toast({ kind: "error", title: "Could not update the report", description: result.error.message });
    await load();
  };

  const removeMember = async (report: MemberReport) => {
    // The directory lists people by account; removal goes by membership, which owners can list.
    const members = await wrap(async () => (await client.memberships.listMembers(org.id)).members);
    if (!members.ok) {
      toast({ kind: "error", title: "Could not remove them", description: members.error.message });
      return;
    }
    const reportedUserId = report.reportedUserId;
    const memberId = members.data.find((member) => member.subjectId === reportedUserId)?.id;
    if (!memberId) {
      toast({ kind: "error", title: "Could not remove them", description: "They are no longer in this workspace." });
      await qc.invalidateQueries({ queryKey: peopleKey(org.id) });
      return;
    }
    const removed = await wrap(() => client.memberships.removeMember(org.id, memberId));
    if (!removed.ok) {
      toast({ kind: "error", title: "Could not remove them", description: removed.error.message });
      return;
    }
    await qc.invalidateQueries({ queryKey: peopleKey(org.id) });
    toast({ kind: "success", title: reportedUserId ? `${personName(personFor(reportedUserId))} was removed from ${org.name}` : `They were removed from ${org.name}` });
    await resolve(report, "acted");
  };

  const suspendBot = async (report: MemberReport) => {
    if (!report.reportedBotId) return;
    const name = `@${report.reportedBotUsername ?? "the bot"}`;
    // The name on the report is the reporter's; make sure it is this bot's before acting on it.
    if (report.reportedBotUsername) {
      const found = await wrap(() => client.bots.byUsername(report.reportedBotUsername!));
      if (found.ok && found.data.bot.id !== report.reportedBotId) {
        toast({ kind: "error", title: "This report does not match a bot", description: `${name} is a different bot from the one reported. Nothing was changed.` });
        return;
      }
    }
    const done = await wrap(() => client.bots.suspendForWorkspace(report.reportedBotId!, org.id));
    if (!done.ok) {
      const outside = (done.error.details as { reason?: string } | undefined)?.reason === "bot_owner_not_a_member";
      toast({
        kind: "error",
        title: `Could not suspend ${name}`,
        description: outside ? "It belongs to someone outside this workspace. Up's team has this report and can suspend it." : done.error.message,
      });
      return;
    }
    toast({ kind: "success", title: `${name} is suspended`, description: "Its chats refuse it until an owner of this workspace lifts the suspension." });
    await resolve(report, "acted");
  };

  const liftSuspension = async (report: MemberReport) => {
    if (!report.reportedBotId) return;
    const name = `@${report.reportedBotUsername ?? "the bot"}`;
    setBusy(report.id);
    const done = await wrap(() => client.bots.liftWorkspaceSuspension(report.reportedBotId!, org.id));
    setBusy(null);
    if (!done.ok) {
      const notOurs = (done.error.details as { reason?: string } | undefined)?.reason === "not_suspended_by_this_workspace";
      toast({
        kind: "error",
        title: `Could not lift the suspension of ${name}`,
        description: notOurs ? "It is not suspended by this workspace (it may already be lifted, or Up's team suspended it)." : done.error.message,
      });
      return;
    }
    toast({ kind: "success", title: `${name} is working again` });
  };

  const open = (reports ?? []).filter((report) => report.state === "open");
  const closed = (reports ?? []).filter((report) => report.state !== "open");

  return (
    <section className="rounded-xl border bg-up-pane p-4" data-testid="reports-queue">
      <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Reports</h3>
      <p className="mb-3 text-xs leading-relaxed text-muted-foreground">
        What members have reported to the owners. Only owners see this. A report is kept for {REPORT_LIMITS.retentionDays} days;
        dismissing one deletes its note and attached messages at once. The person reported is not told who reported them.
      </p>
      {reports === null ? (
        failed ? (
          <p className="text-sm text-muted-foreground" data-testid="reports-error">
            The reports could not be loaded.{" "}
            <button type="button" className="font-medium text-up-accent hover:underline" onClick={() => void load()}>
              Try again
            </button>
          </p>
        ) : (
          <Skeleton className="h-12 w-full" />
        )
      ) : open.length === 0 && closed.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="reports-empty">
          No reports.
        </p>
      ) : (
        <ul className="space-y-3">
          {[...open, ...closed].map((report) => {
            // A report is about a member, or about a bot (which belongs to no workspace).
            const reported = report.reportedUserId ? personFor(report.reportedUserId) : null;
            const subjectName = reported ? personName(reported) : `@${report.reportedBotUsername ?? "a bot"}`;
            const reporter = personFor(report.reporterUserId);
            const stillMember = Boolean(reported && people.data?.people.some((candidate) => candidate.userId === report.reportedUserId));
            return (
              <li key={report.id} className="rounded-lg border p-3" data-testid="report-row" data-state={report.state}>
                <div className="flex items-center gap-3">
                  {reported ? (
                    <PersonAvatar person={reported} size="sm" />
                  ) : (
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-up-row text-muted-foreground" aria-hidden>
                      <Bot className="h-5 w-5" />
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold" data-testid="report-row-subject">
                      {subjectName}
                      {!reported && <span className="font-normal text-muted-foreground"> (a bot)</span>}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {reportReasonLabel(report.reason)} · reported by {personName(reporter)} · {when(report.createdAt)}
                    </p>
                  </div>
                  {report.state !== "open" && (
                    <span className="shrink-0 rounded-full bg-up-row px-2 py-0.5 text-xs text-muted-foreground" data-testid="report-state">
                      {report.state === "dismissed" ? "Dismissed" : "Acted on"}
                    </span>
                  )}
                </div>
                {report.textUnavailable && (
                  <p className="mt-2 text-xs text-muted-foreground" data-testid="report-row-unavailable">
                    What the reporter wrote or attached could not be opened.
                  </p>
                )}
                {report.note && (
                  <p className="mt-2 whitespace-pre-wrap break-words text-sm" data-testid="report-row-note">
                    {report.note}
                  </p>
                )}
                {report.messages.length > 0 && (
                  <div className="mt-2" data-testid="report-row-messages">
                    <p className="text-xs text-muted-foreground">
                      Attached by {personName(reporter)} from their own device. Up cannot confirm these are the messages as sent.
                    </p>
                    <ul className="mt-1 space-y-1">
                      {report.messages.map((message, index) => (
                        <li key={index} className="rounded-md bg-up-row px-2.5 py-1.5 text-sm">
                          <span className="block whitespace-pre-wrap break-words">{message.text}</span>
                          <span className="block text-xs text-muted-foreground">
                            {personName(personFor(message.senderUserId))} · {when(message.sentAt)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {!reported && report.state === "open" && (
                  <p className="mt-2 text-xs leading-relaxed text-muted-foreground" data-testid="report-row-bot-note">
                    You can suspend a bot that one of this workspace&apos;s members made, and lift that suspension later. Anyone
                    else&apos;s bot is for Up&apos;s team, who have this report too. Members can block a bot from its chat.
                  </p>
                )}
                {!reported && report.reportedBotId && report.state === "acted" && (
                  <div className="mt-3">
                    <Button size="sm" variant="outline" disabled={busy === report.id} data-testid="report-lift-suspension" onClick={() => void liftSuspension(report)}>
                      Lift suspension
                    </Button>
                  </div>
                )}
                {report.state === "open" && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" disabled={busy === report.id} data-testid="report-dismiss" onClick={() => void resolve(report, "dismissed")}>
                      Dismiss
                    </Button>
                    {stillMember && report.reportedUserId !== user.id && (
                      <Button size="sm" variant="destructive" disabled={busy === report.id} data-testid="report-remove-member" onClick={() => setRemoving(report)}>
                        Remove from workspace
                      </Button>
                    )}
                    {!reported && report.reportedBotId && (
                      <Button size="sm" variant="destructive" disabled={busy === report.id} data-testid="report-suspend-bot" onClick={() => setSuspending(report)}>
                        Suspend bot
                      </Button>
                    )}
                    {reported && !stillMember && (
                      <Button size="sm" variant="outline" disabled={busy === report.id} data-testid="report-mark-acted" onClick={() => void resolve(report, "acted")}>
                        Mark as dealt with
                      </Button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <ConfirmDialog
        open={suspending !== null}
        onOpenChange={(next) => !next && setSuspending(null)}
        title={suspending ? `Suspend @${suspending.reportedBotUsername ?? "this bot"}?` : ""}
        description="The bot stops working for everyone who uses it, in every workspace, until an owner of this workspace lifts the suspension. It is written in this workspace's audit trail with your name."
        confirmLabel="Suspend"
        onConfirm={async () => {
          if (suspending) await suspendBot(suspending);
          setSuspending(null);
        }}
      />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(next) => !next && setRemoving(null)}
        title={removing?.reportedUserId ? `Remove ${personName(personFor(removing.reportedUserId))} from ${org.name}?` : ""}
        description="They lose access to this workspace and its chats at once, and need a new invitation to come back. Their account and their other workspaces are not affected."
        confirmLabel="Remove"
        onConfirm={async () => {
          if (removing) await removeMember(removing);
          setRemoving(null);
        }}
      />
    </section>
  );
}
