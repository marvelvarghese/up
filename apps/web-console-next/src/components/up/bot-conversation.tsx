"use client";

import { locale, t } from "@/lib/i18n";
import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Ban, Bot as BotIcon, ExternalLink, Flag, Info, SendHorizontal, Trash2 } from "lucide-react";
import type { BotButton, BotChatMessage, BotChatMessagesResponse, PublicBot } from "@saas/contracts/bots";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { wrap } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useSession } from "@/lib/session";
import { qk, useApiQuery } from "@/lib/query";
import { useQueryClient } from "@tanstack/react-query";
import { NOTICE_MS, botSignalEffect, type BotAnswer } from "@/lib/up/bot-signals";
import { workspacePath } from "@/lib/up/routes";
import { DetailHeader } from "./conversation";
import { useWorkspace } from "./workspace-context";

/** The bot's photo, fetched with the session (an `<img src>` can't carry it) and shown from a blob URL. */
export function useBotPhoto(path: string | null | undefined): string | null {
  const { client } = useSession();
  const [url, setUrl] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!path) return setUrl(null);
    let objectUrl: string | null = null;
    let cancelled = false;
    void client.bots
      .photo(path)
      .then((photo) => {
        if (cancelled || !photo.bytes) return;
        objectUrl = URL.createObjectURL(new Blob([photo.bytes], { type: photo.contentType ?? "image/jpeg" }));
        setUrl(objectUrl);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [client, path]);
  return url;
}

export function BotAvatar({ bot, size = 40 }: { bot: Pick<PublicBot, "displayName" | "photo">; size?: number }) {
  const photo = useBotPhoto(bot.photo?.url);
  return (
    <span
      className="grid shrink-0 place-items-center overflow-hidden rounded-full bg-up-accent-soft text-up-accent"
      style={{ width: size, height: size }}
      aria-hidden
    >
      {photo ? (
        <img src={photo} alt="" className="h-full w-full object-cover" />
      ) : (
        <BotIcon className="h-1/2 w-1/2" />
      )}
    </span>
  );
}

function Buttons({ rows, onPress, busy }: { rows: BotButton[][]; onPress: (data: string) => void; busy: string | null }) {
  return (
    <div className="mt-1 flex w-full flex-col gap-1" data-testid="bot-buttons">
      {rows.map((row, r) => (
        <div key={r} className="flex gap-1">
          {row.map((button, b) =>
            "url" in button ? (
              <a
                key={b}
                href={button.url}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="flex flex-1 items-center justify-center gap-1 rounded-md bg-up-bubble-other px-2 py-1.5 text-center text-sm font-medium text-up-accent shadow-sm hover:bg-up-row"
              >
                {button.text}
                <ExternalLink className="h-3 w-3" aria-hidden />
              </a>
            ) : (
              <button
                key={b}
                type="button"
                disabled={busy !== null}
                onClick={() => onPress(button.callbackData)}
                data-testid="bot-button"
                className={cn(
                  "flex-1 rounded-md bg-up-bubble-other px-2 py-1.5 text-center text-sm font-medium text-up-accent shadow-sm hover:bg-up-row disabled:opacity-60",
                  busy === button.callbackData && "animate-pulse",
                )}
              >
                {button.text}
              </button>
            ),
          )}
        </div>
      ))}
    </div>
  );
}

function timeOf(iso: string): string {
  return new Date(iso).toLocaleTimeString(locale(), { hour: "numeric", minute: "2-digit" });
}

/**
 * A chat with a bot (up-bots BT-3). Not end-to-end encrypted, and it says so:
 * the bot's owner can read it. Messages come from Up's server (a poll that
 * the server holds until something new arrives), not from this device's
 * encrypted store.
 */
export function BotConversationPane({ username, backHref }: { username: string; backHref: string }) {
  const { client } = useSession();
  const { org, user } = useWorkspace();
  const router = useRouter();
  const search = useSearchParams();
  const startPayload = search?.get("start") ?? undefined;
  const botQuery = useApiQuery(qk.bot(username.toLowerCase()), () =>
    wrap(async () => (await client.bots.byUsername(username)).bot),
  );
  const bot = botQuery.data;
  const [messages, setMessages] = React.useState<BotChatMessage[] | null>(null);
  const [text, setText] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [pressing, setPressing] = React.useState<string | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [confirmClear, setConfirmClear] = React.useState(false);
  const [blocked, setBlocked] = React.useState(false);
  const [reporting, setReporting] = React.useState(false);
  const [reported, setReported] = React.useState(false);
  const rev = React.useRef(0);
  // BT-9: "typing…" and the bot's answers to button presses come with the poll, as signals.
  const signalCursor = React.useRef<number | null>(null);
  const [typingUntil, setTypingUntil] = React.useState<number | null>(null);
  const [notice, setNotice] = React.useState<BotAnswer | null>(null);
  const [alerts, setAlerts] = React.useState<BotAnswer[]>([]);
  const endRef = React.useRef<HTMLDivElement>(null);
  const name = user.displayName ?? undefined;
  const qc = useQueryClient();

  // BT-10: with the chat open, what the bot has said is read; the list's count follows.
  const lastMessage = messages?.at(-1);
  const lastFromBot = lastMessage?.from === "bot" ? lastMessage.id : null;
  React.useEffect(() => {
    if (!bot || lastFromBot === null) return;
    const markRead = () => {
      if (document.visibilityState !== "visible") return;
      void wrap(() => client.bots.updateChat(bot.id, { read: true })).then(() => qc.invalidateQueries({ queryKey: qk.botChats() }));
    };
    markRead();
    document.addEventListener("visibilitychange", markRead);
    return () => document.removeEventListener("visibilitychange", markRead);
  }, [bot, client, qc, lastFromBot]);

  // New, edited and deleted messages, by id (an AI bot's reply grows by edits).
  const merge = React.useCallback((incoming: BotChatMessage[]) => {
    if (incoming.length === 0) return;
    setMessages((current) => {
      const byId = new Map((current ?? []).map((m) => [m.id, m]));
      for (const m of incoming) {
        if (m.deleted) byId.delete(m.id);
        else byId.set(m.id, m);
      }
      return [...byId.values()].sort((a, b) => a.id - b.id);
    });
  }, []);

  const takeSignals = React.useCallback((page: BotChatMessagesResponse) => {
    const effect = botSignalEffect(page, Date.now());
    if (effect.cursor !== null) signalCursor.current = Math.max(signalCursor.current ?? 0, effect.cursor);
    if (effect.typingUntil !== undefined) setTypingUntil(effect.typingUntil);
    const latest = effect.notices.at(-1);
    if (latest) setNotice(latest);
    if (effect.alerts.length > 0) setAlerts((current) => [...current, ...effect.alerts]);
  }, []);

  // "typing…" ends by itself if the bot's message doesn't come.
  React.useEffect(() => {
    if (typingUntil === null) return;
    const timer = setTimeout(() => setTypingUntil(null), Math.max(0, typingUntil - Date.now()));
    return () => clearTimeout(timer);
  }, [typingUntil]);

  // A notice is brief.
  React.useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  // The first page, then a poll the server holds until something new arrives.
  React.useEffect(() => {
    if (!bot) return;
    let stopped = false;
    rev.current = 0;
    signalCursor.current = null;
    setTypingUntil(null);
    setNotice(null);
    setAlerts([]);
    setMessages(null);
    void (async () => {
      const first = await wrap(() => client.bots.messages(bot.id, { limit: 50 }));
      if (stopped) return;
      setMessages(first.ok ? first.data.messages : []);
      if (first.ok) setBlocked(Boolean(first.data.blocked));
      if (first.ok) rev.current = first.data.rev;
      if (first.ok) takeSignals(first.data);
      while (!stopped) {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          await new Promise((r) => setTimeout(r, 1500));
          continue;
        }
        const next = await wrap(() =>
          client.bots.messages(bot.id, { since: rev.current, wait: 20, ...(signalCursor.current !== null ? { signal: signalCursor.current } : {}) }),
        );
        if (stopped) return;
        if (next.ok) {
          merge(next.data.messages);
          takeSignals(next.data);
          rev.current = Math.max(rev.current, next.data.rev);
        }
        else await new Promise((r) => setTimeout(r, 3000));
      }
    })();
    return () => {
      stopped = true;
    };
  }, [bot, client, merge, takeSignals]);

  const typing = typingUntil !== null;
  React.useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages?.length, typing]);

  const send = async (value: string) => {
    if (!bot || sending) return;
    const body = value.trim();
    if (!body) return;
    setSending(true);
    setProblem(null);
    const sent = await wrap(() => client.bots.send(bot.id, { text: body, ...(name ? { name } : {}) }));
    setSending(false);
    if (!sent.ok) {
      if (sent.error.code === "bot_blocked") setBlocked(true);
      return setProblem(sent.error.code === "network_error" ? t("botConversation.couldntReachUpTryAgain") : sent.error.message);
    }
    setText("");
    merge([sent.data.message]);
    void qc.invalidateQueries({ queryKey: qk.botChats() });
  };

  const start = async () => {
    if (!bot || sending) return;
    setSending(true);
    const started = await wrap(() =>
      client.bots.startChat(bot.id, { ...(startPayload ? { payload: startPayload } : {}), ...(name ? { name } : {}) }),
    );
    setSending(false);
    if (!started.ok) return setProblem(started.error.message);
    merge([started.data.message]);
    void qc.invalidateQueries({ queryKey: qk.botChats() });
  };

  const press = async (messageId: number, data: string) => {
    if (!bot) return;
    setPressing(data);
    const pressed = await wrap(() => client.bots.press(bot.id, { messageId, data, ...(name ? { name } : {}) }));
    setPressing(null);
    if (!pressed.ok) setProblem(t("botConversation.thatButtonDoesntWorkAnyMore"));
  };

  const clear = async () => {
    if (!bot) return;
    await wrap(() => client.bots.leaveChat(bot.id));
    void qc.invalidateQueries({ queryKey: qk.botChats() });
    router.replace(workspacePath(org.slug));
  };

  if (botQuery.loading) return <div className="flex-1" />;
  if (!bot) {
    return (
      <div className="flex flex-1 flex-col">
        <DetailHeader backHref={backHref}>
          <span className="font-medium">@{username}</span>
        </DetailHeader>
        <div className="grid flex-1 place-items-center p-6 text-center text-sm text-muted-foreground" data-testid="bot-missing">
          {t("botConversation.theresNoBotCalled", { username })}
        </div>
      </div>
    );
  }

  const showCommands = text.startsWith("/") && !text.includes(" ") && bot.commands.length > 0;
  const matching = bot.commands.filter((c) => `/${c.command}`.startsWith(text.toLowerCase()));

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="bot-conversation">
      <DetailHeader backHref={backHref}>
        <BotAvatar bot={bot} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5 truncate font-medium" data-testid="bot-title">
            {bot.displayName}
            <span className="rounded bg-up-accent-soft px-1 text-[10px] font-semibold uppercase tracking-wide text-up-accent">{t("botConversation.bot")}</span>
          </span>
          {typing ? (
            <span className="block truncate text-xs text-up-accent" role="status" data-testid="bot-typing">
              {t("botConversation.typing")}
            </span>
          ) : (
            <span className="block truncate text-xs text-muted-foreground">@{bot.username}</span>
          )}
        </span>
        <button
          type="button"
          aria-label={blocked ? t("botConversation.unblockBot") : t("botConversation.blockBot")}
          title={blocked ? t("botConversation.unblock") : t("botConversation.block")}
          onClick={() => {
            const act = blocked ? client.bots.unblock(bot.id) : client.bots.block(bot.id);
            void act.then((r) => setBlocked(r.blocked)).catch(() => setProblem(t("botConversation.couldntChangeThatTryAgain")));
          }}
          data-testid="bot-block"
          className="grid h-11 w-11 place-items-center rounded-full text-muted-foreground hover:bg-up-row hover:text-foreground wide:h-9 wide:w-9"
        >
          <Ban className="h-4 w-4" />
        </button>
        <button
          type="button"
          aria-label={t("botConversation.reportBot")}
          title={t("botConversation.report")}
          onClick={() => setReporting(true)}
          data-testid="bot-report"
          className="grid h-11 w-11 place-items-center rounded-full text-muted-foreground hover:bg-up-row hover:text-foreground wide:h-9 wide:w-9"
        >
          <Flag className="h-4 w-4" />
        </button>
        <button
          type="button"
          aria-label={t("botConversation.clearChat")}
          onClick={() => setConfirmClear(true)}
          data-testid="bot-clear"
          className="grid h-11 w-11 place-items-center rounded-full text-muted-foreground hover:bg-up-row hover:text-foreground wide:h-9 wide:w-9"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </DetailHeader>
      <p
        className="flex items-start gap-2 border-b bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200"
        data-testid="bot-not-encrypted"
      >
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
        {t("botConversation.messagesWithBotsArentEndTo")}
      </p>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3 wide:px-[6%]" data-testid="bot-messages">
        {messages !== null && messages.length === 0 && (
          <div className="mx-auto mt-6 max-w-sm rounded-xl bg-up-pane p-5 text-center shadow-sm" data-testid="bot-intro">
            <div className="mb-3 flex justify-center">
              <BotAvatar bot={bot} size={64} />
            </div>
            <p className="font-medium">{bot.displayName}</p>
            {bot.description && <p dir="auto" className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">{bot.description}</p>}
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          {(messages ?? []).map((m) => (
            <div key={m.id} className={cn("flex max-w-[min(80%,34rem)] flex-col", m.from === "user" ? "items-end self-end" : "items-start self-start")}>
              <div
                className={cn(
                  "rounded-[18px] px-3 py-2 text-[16px] leading-[1.35] wide:text-[14.5px]",
                  m.from === "user" ? "bg-up-bubble-own text-up-bubble-own-foreground" : "bg-up-bubble-other text-foreground",
                )}
                data-testid="bot-bubble"
                data-from={m.from}
              >
                <span dir="auto" className="whitespace-pre-wrap [overflow-wrap:anywhere] [unicode-bidi:plaintext]">{m.text}</span>
                <span className="ms-2 inline-block translate-y-0.5 text-[11px] text-muted-foreground">
                  {m.editedAt ? `${t("botConversation.edited")}\u00a0` : ""}
                  {timeOf(m.createdAt)}
                </span>
              </div>
              {m.from === "bot" && m.buttons && m.buttons.length > 0 && (
                <Buttons rows={m.buttons} busy={pressing} onPress={(data) => void press(m.id, data)} />
              )}
            </div>
          ))}
          {typing && (
            <div className="flex items-center gap-1 self-start rounded-[18px] bg-up-bubble-other px-3.5 py-3" aria-hidden data-testid="bot-typing-bubble">
              {[0, 1, 2].map((dot) => (
                <span
                  key={dot}
                  className="h-1.5 w-1.5 animate-pulse rounded-full bg-muted-foreground motion-reduce:animate-none"
                  style={{ animationDelay: `${dot * 200}ms` }}
                />
              ))}
            </div>
          )}
        </div>
        <div ref={endRef} />
      </div>
      {notice && (
        <div className="pointer-events-none flex justify-center px-4 pb-2">
          <p
            role="status"
            data-testid="bot-notice"
            className="max-w-full rounded-full bg-foreground/85 px-3.5 py-1.5 text-center text-[13px] leading-5 text-background shadow-md [overflow-wrap:anywhere]"
          >
            {notice.text}
          </p>
        </div>
      )}
      {problem && (
        <p role="alert" className="px-4 pb-1 text-xs text-destructive" data-testid="bot-problem">
          {problem}
        </p>
      )}
      {reported && (
        <p className="px-4 pb-1 text-xs text-muted-foreground" data-testid="bot-reported">
          {t("botConversation.thanksUpsTeamWillLookAt", { username: bot.username })}
        </p>
      )}
      {blocked ? (
        <div className="border-t bg-up-pane p-3 text-center text-sm" data-testid="bot-blocked">
          <p className="mb-2 text-muted-foreground">{t("botConversation.youBlockedItCantMessageYou", { username: bot.username })}</p>
          <button
            type="button"
            onClick={() => void client.bots.unblock(bot.id).then((r) => setBlocked(r.blocked))}
            className="h-10 rounded-full bg-up-accent px-6 font-medium text-up-accent-foreground"
            data-testid="bot-unblock"
          >
            {t("botConversation.unblock")}
          </button>
        </div>
      ) : messages !== null && messages.length === 0 ? (
        <div className="border-t bg-up-pane p-3">
          <button
            type="button"
            onClick={() => void start()}
            disabled={sending}
            data-testid="bot-start"
            className="h-11 w-full rounded-full bg-up-accent text-[15px] font-medium text-up-accent-foreground disabled:opacity-60"
          >
            {t("botConversation.start")}
          </button>
        </div>
      ) : (
        <div className="relative border-t bg-up-pane px-2 py-2">
          {showCommands && matching.length > 0 && (
            <ul className="absolute bottom-full start-2 end-2 mb-1 max-h-56 overflow-y-auto rounded-lg border bg-popover p-1 shadow-lg" data-testid="bot-command-menu">
              {matching.map((c) => (
                <li key={c.command}>
                  <button
                    type="button"
                    onClick={() => void send(`/${c.command}`)}
                    className="flex w-full items-baseline gap-2 rounded-md px-2 py-1.5 text-start text-sm hover:bg-up-row"
                  >
                    <span className="font-medium text-up-accent">/{c.command}</span>
                    <span className="truncate text-muted-foreground">{c.description}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void send(text);
            }}
          >
            <textarea
              rows={1}
              value={text}
              dir={text ? "auto" : undefined}
              onChange={(e) => setText(e.currentTarget.value)}
              onKeyDown={(e) => {
                // Enter that confirms an input method's suggestion is not "send" (HD-10).
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send(text);
                }
              }}
              placeholder={bot.commands.length > 0 ? t("botConversation.messageOrForCommands") : t("common.message")}
              aria-label={t("common.message")}
              maxLength={4096}
              data-testid="bot-composer"
              className="max-h-[120px] min-h-10 flex-1 resize-none rounded-[1.25rem] border border-transparent bg-up-row px-3.5 py-2.5 text-[16px] leading-5 outline-none wide:text-[14.5px] placeholder:text-muted-foreground focus-visible:border-up-accent"
            />
            <button
              type="submit"
              aria-label={t("common.send")}
              disabled={sending || !text.trim()}
              data-testid="bot-send"
              className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-up-accent text-up-accent-foreground disabled:opacity-50 wide:h-10 wide:w-10"
            >
              <SendHorizontal className="h-5 w-5" />
            </button>
          </form>
        </div>
      )}
      {/* answerCallbackQuery with show_alert: the bot's answer waits for the person to dismiss it. */}
      <Dialog open={alerts.length > 0} onOpenChange={(open) => !open && setAlerts((current) => current.slice(1))}>
        <DialogContent data-testid="bot-alert">
          <DialogHeader>
            <DialogTitle>{bot.displayName}</DialogTitle>
            <DialogDescription className="whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">{alerts[0]?.text ?? ""}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button onClick={() => setAlerts((current) => current.slice(1))} data-testid="bot-alert-ok">
              {t("botConversation.ok")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={reporting}
        onOpenChange={setReporting}
        title={t("botConversation.report2", { username: bot.username })}
        description={t("botConversation.upsTeamAndTheOwnersOf", { name: org.name })}
        confirmLabel={t("botConversation.report")}
        destructive
        onConfirm={() =>
          void client.bots.report(bot.id, "Reported from the messenger as spam or abuse").then(
            () => {
              setReported(true);
              // up-safety SF-2: the workspace's owners see it in their queue too. Up's team has it either way.
              void client.messaging.createReport(org.id, { reportedBotId: bot.id, reportedBotUsername: bot.username, reason: "spam" }).catch(() => undefined);
            },
            () => setProblem(t("botConversation.couldntSendTheReportTryAgain")),
          )
        }
      />
      <ConfirmDialog
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title={t("botConversation.clearThisChat")}
        description={t("botConversation.yourMessagesWithAreDeletedFrom", { name: bot.displayName })}
        confirmLabel={t("botConversation.clearChat")}
        destructive
        onConfirm={() => void clear()}
      />
      <span className="sr-only">
        <Link href={backHref}>{t("common.back")}</Link>
      </span>
    </div>
  );
}
