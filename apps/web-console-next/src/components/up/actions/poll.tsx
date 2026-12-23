"use client";

/**
 * Polls (up-actions AC-7): the bubble's poll, which tallies the votes this
 * device has received and takes a press as a vote, and the dialog that asks
 * a chat a question.
 */
import { t } from "@/lib/i18n";
import * as React from "react";
import { Check, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";
import { draftPoll, pollTally, sendPoll, votePoll } from "@/lib/up/actions/polls";
import { POLL_MAX_OPTIONS, POLL_MAX_OPTION_LENGTH, POLL_MAX_QUESTION_LENGTH, POLL_MIN_OPTIONS } from "@/lib/up/actions/wire";
import type { StoredMessage } from "@/lib/up/message-store";
import { useMessenger } from "../messenger-provider";

/**
 * A poll inside a bubble. Drawn with spans and buttons only: it sits in the
 * bubble's text paragraph.
 */
export function PollView({ message, conversationId, canVote }: { message: StoredMessage; conversationId: string; canVote: boolean }) {
  const { messenger } = useMessenger();
  const poll = message.poll;
  if (!poll) return null;
  const tally = pollTally(message, messenger?.selfId ?? "");
  const most = Math.max(1, ...tally.counts);

  const choose = (index: number) => {
    if (!messenger || !canVote) return;
    const mine = tally.mine;
    const next = poll.multiple
      ? mine.includes(index)
        ? mine.filter((option) => option !== index)
        : [...mine, index]
      : mine.includes(index)
        ? []
        : [index];
    void votePoll(messenger.actions, conversationId, message.id, next).catch(() => undefined);
  };

  return (
    <span className="block min-w-[14rem]" data-testid="poll" data-voters={tally.voters}>
      <span className="block font-medium" data-testid="poll-question">
        {poll.question}
      </span>
      <span className="mb-1.5 block text-xs text-muted-foreground">{poll.multiple ? t("poll.chooseOneOrMore") : t("poll.chooseOne")}</span>
      {poll.options.map((option, index) => {
        const chosen = tally.mine.includes(index);
        const count = tally.counts[index] ?? 0;
        return (
          <button
            key={index}
            type="button"
            role={poll.multiple ? "checkbox" : "radio"}
            aria-checked={chosen}
            disabled={!canVote}
            data-testid="poll-option"
            data-chosen={chosen ? "true" : "false"}
            onClick={() => choose(index)}
            className={cn(
              "relative mt-1 block min-h-11 w-full overflow-hidden rounded-lg border px-2.5 py-2 text-start text-[15px] leading-5 outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default wide:min-h-9 wide:text-sm",
              chosen ? "border-up-accent" : "border-foreground/15",
            )}
          >
            <span aria-hidden className="absolute inset-y-0 start-0 bg-up-accent/15 transition-[width]" style={{ width: `${Math.round((count / most) * 100)}%`, opacity: count === 0 ? 0 : 1 }} />
            <span className="relative flex items-center gap-2">
              <span
                aria-hidden
                className={cn(
                  "grid h-4 w-4 shrink-0 place-items-center border",
                  poll.multiple ? "rounded" : "rounded-full",
                  chosen ? "border-up-accent bg-up-accent text-up-accent-foreground" : "border-muted-foreground/50",
                )}
              >
                {chosen && <Check className="h-3 w-3" />}
              </span>
              <span dir="auto" className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">{option}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground" data-testid="poll-count">
                {count}
              </span>
            </span>
          </button>
        );
      })}
      <span className="mt-1.5 block text-xs text-muted-foreground" data-testid="poll-total">
        {tally.voters === 0 ? t("poll.noVotesYet") : t("poll.peopleVoted", { count: tally.voters })}
      </span>
    </span>
  );
}

/** Write a poll and send it to a chat. */
export function PollDialog({ conversationId, onClose }: { conversationId: string; onClose: () => void }) {
  const { messenger } = useMessenger();
  const [question, setQuestion] = React.useState("");
  const [options, setOptions] = React.useState<string[]>(["", ""]);
  const [multiple, setMultiple] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [sending, setSending] = React.useState(false);
  const poll = draftPoll(question, options, multiple);
  const filled = options.map((option) => option.trim().toLowerCase()).filter((option) => option !== "");
  const repeated = new Set(filled).size !== filled.length;

  const send = async () => {
    if (!messenger || !poll || sending) return;
    setSending(true);
    setError(null);
    try {
      await sendPoll(messenger, conversationId, poll);
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("poll.thePollCouldNotBeSent"));
      setSending(false);
    }
  };

  const field =
    "h-11 w-full rounded-lg border border-transparent bg-up-row px-3 text-[16px] outline-none placeholder:text-muted-foreground focus-visible:border-up-accent wide:h-10 wide:text-sm";
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md gap-3 p-4" data-testid="poll-dialog">
        <DialogHeader className="px-1">
          <DialogTitle>{t("poll.newPoll")}</DialogTitle>
          <DialogDescription>{t("poll.everyoneInTheChatCanVote")}</DialogDescription>
        </DialogHeader>
        <label className="block">
          <span className="mb-1 block px-1 text-xs font-medium text-muted-foreground">{t("poll.question")}</span>
          <input
            value={question}
            maxLength={POLL_MAX_QUESTION_LENGTH}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder={t("poll.askAQuestion")}
            autoFocus
            data-testid="poll-question-input"
            className={field}
          />
        </label>
        <fieldset className="scrollbar-thin max-h-[40dvh] space-y-1.5 overflow-y-auto">
          <legend className="mb-1 px-1 text-xs font-medium text-muted-foreground">{t("poll.options")}</legend>
          {options.map((option, index) => (
            <div key={index} className="flex items-center gap-1">
              <input
                value={option}
                maxLength={POLL_MAX_OPTION_LENGTH}
                onChange={(event) => setOptions((current) => current.map((value, at) => (at === index ? event.target.value : value)))}
                placeholder={t("poll.option", { number: index + 1 })}
                aria-label={t("poll.option", { number: index + 1 })}
                data-testid="poll-option-input"
                className={field}
              />
              {options.length > POLL_MIN_OPTIONS && (
                <button
                  type="button"
                  aria-label={t("poll.removeOption", { number: index + 1 })}
                  data-testid="poll-option-remove"
                  onClick={() => setOptions((current) => current.filter((_, at) => at !== index))}
                  className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-up-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring wide:h-9 wide:w-9"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          ))}
          {options.length < POLL_MAX_OPTIONS && (
            <button
              type="button"
              data-testid="poll-option-add"
              onClick={() => setOptions((current) => [...current, ""])}
              className="flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-medium text-up-accent outline-none hover:bg-up-row focus-visible:ring-2 focus-visible:ring-ring wide:min-h-9"
            >
              <Plus className="h-4 w-4" aria-hidden /> {t("poll.addAnOption")}
            </button>
          )}
        </fieldset>
        <label className="flex min-h-11 items-center gap-3 px-1 text-sm">
          <input
            type="checkbox"
            checked={multiple}
            onChange={(event) => setMultiple(event.target.checked)}
            data-testid="poll-multiple"
            className="h-4 w-4 accent-[hsl(var(--up-accent))]"
          />
          {t("poll.allowSeveralAnswers")}
        </label>
        {(error || repeated) && (
          <p role="alert" className="px-1 text-xs text-destructive" data-testid="poll-error">
            {error ?? t("poll.twoOptionsAreTheSame")}
          </p>
        )}
        <DialogFooter className="gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="button" onClick={() => void send()} disabled={!poll || sending || !messenger} data-testid="poll-send">
            {t("poll.sendPoll")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
