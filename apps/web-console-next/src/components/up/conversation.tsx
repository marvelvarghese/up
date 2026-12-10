"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowLeft, Hourglass, LockKeyhole, SendHorizontal, Smile } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/cn";
import { personName, type Person } from "@/lib/up/people";
import { PersonAvatar } from "./avatar";
import { UpMark } from "./up-mark";
import { usePeople, useWorkspace } from "./workspace-context";

/**
 * The right pane with nothing open (design §3.1): the lock mark and one line
 * about encryption.
 */
export function EmptyDetail() {
  return (
    <div className="grid h-full place-items-center px-8 text-center" data-testid="empty-detail">
      <div className="max-w-sm">
        <span className="mx-auto mb-5 grid h-16 w-16 place-items-center rounded-full bg-up-accent-soft text-up-accent">
          <LockKeyhole className="h-7 w-7" aria-hidden />
        </span>
        <p className="text-sm text-muted-foreground" data-testid="encryption-line">
          Messages are end-to-end encrypted. Only the people in a chat can read them.
        </p>
      </div>
    </div>
  );
}

/** The header every detail pane shares: a back arrow on phones, then its content. */
export function DetailHeader({ backHref, children }: { backHref: string; children: React.ReactNode }) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b bg-up-pane px-2 wide:px-4">
      <Link
        href={backHref}
        aria-label="Back"
        data-testid="back"
        className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-up-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring wide:hidden"
      >
        <ArrowLeft className="h-5 w-5" />
      </Link>
      {children}
    </header>
  );
}

/**
 * A conversation (design §3.3), as far as UP2 goes: the header, the thread
 * area and the composer row are the real components UP3 fills in. There are
 * no messages yet and none are invented: the thread says so.
 */
export function ConversationPane({ chatId, backHref }: { chatId: string; backHref: string }) {
  const { org } = useWorkspace();
  const people = usePeople(org.id);
  const person = people.data?.people.find((candidate) => candidate.userId === chatId) ?? null;

  if (people.loading) {
    return (
      <>
        <DetailHeader backHref={backHref}>
          <Skeleton className="h-9 w-9 rounded-full" />
          <Skeleton className="h-4 w-36" />
        </DetailHeader>
        <div className="flex-1 bg-up-thread" />
      </>
    );
  }

  if (!person) {
    return (
      <>
        <DetailHeader backHref={backHref}>
          <h2 className="text-sm font-semibold">Chat</h2>
        </DetailHeader>
        <div className="grid flex-1 place-items-center bg-up-thread px-8 text-center" data-testid="chat-missing">
          <p className="max-w-xs text-sm text-muted-foreground">
            There is no one here by that address. They may have left the workspace.
          </p>
        </div>
      </>
    );
  }

  return (
    <>
      <ConversationHeader person={person} backHref={backHref} />
      <Thread>
        <ThreadNotice testid="encryption-notice" icon={<LockKeyhole className="h-3.5 w-3.5" aria-hidden />}>
          Messages are end-to-end encrypted. Only people in this chat can read them.
        </ThreadNotice>
        <div className="mx-auto mt-6 max-w-sm rounded-2xl border bg-up-pane p-5 text-center" data-testid="messaging-placeholder">
          <span className="mx-auto mb-3 grid h-10 w-10 place-items-center rounded-full bg-up-accent-soft text-up-accent">
            <Hourglass className="h-5 w-5" aria-hidden />
          </span>
          <h3 className="text-sm font-semibold">Messaging arrives with the next milestone</h3>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            This browser is registered as your device and its keys are ready. Sending and receiving messages with{" "}
            {personName(person)} is the next thing to be built, so there is nothing to show here yet.
          </p>
        </div>
      </Thread>
      <Composer disabledReason="Messages can't be sent yet" />
    </>
  );
}

export function ConversationHeader({ person, backHref }: { person: Person; backHref: string }) {
  return (
    <DetailHeader backHref={backHref}>
      <PersonAvatar person={person} size="sm" className="h-9 w-9" />
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-sm font-semibold leading-5" data-testid="conversation-name">
          {personName(person)}
        </h2>
        {/* The second line stays empty for a direct chat until typing indicators exist (UP6). */}
      </div>
    </DetailHeader>
  );
}

/** The scrollable thread. UP3 renders date chips and bubbles as its children. */
export function Thread({ children }: { children: React.ReactNode }) {
  return (
    <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto bg-up-thread px-3 py-4 wide:px-6" data-testid="thread">
      {children}
    </div>
  );
}

/** A small centred notice inside a thread: the encryption line, later the date chips. */
export function ThreadNotice({
  children,
  icon,
  testid,
}: {
  children: React.ReactNode;
  icon?: React.ReactNode;
  testid?: string;
}) {
  return (
    <div className="flex justify-center">
      <p
        className="inline-flex max-w-md items-center gap-1.5 rounded-lg bg-up-accent-soft px-3 py-1.5 text-center text-[11px] leading-4 text-up-bubble-own-foreground"
        data-testid={testid}
      >
        {icon}
        {children}
      </p>
    </div>
  );
}

/**
 * The composer row: emoji, a text field that grows to five lines, and a round
 * send button that appears when there is text. `onSend` is what UP3 supplies;
 * without it the row is visibly switched off.
 */
export function Composer({
  onSend,
  disabledReason,
}: {
  onSend?: (text: string) => void;
  disabledReason?: string;
}) {
  const [text, setText] = React.useState("");
  const disabled = !onSend;
  const ref = React.useRef<HTMLTextAreaElement>(null);

  const send = () => {
    const value = text.trim();
    if (!value || !onSend) return;
    onSend(value);
    setText("");
  };

  React.useEffect(() => {
    const field = ref.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${Math.min(field.scrollHeight, 5 * 20 + 16)}px`;
  }, [text]);

  return (
    <footer
      className="flex shrink-0 items-end gap-2 border-t bg-up-pane px-2 py-2 pb-[calc(env(safe-area-inset-bottom)+0.5rem)] wide:px-4"
      data-testid="composer"
    >
      <button
        type="button"
        aria-label="Emoji"
        disabled
        className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-muted-foreground disabled:opacity-50"
      >
        <Smile className="h-5 w-5" />
      </button>
      <textarea
        ref={ref}
        rows={1}
        value={text}
        disabled={disabled}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          // Enter sends on wide screens; a phone's Enter makes a new line.
          if (event.key === "Enter" && !event.shiftKey && window.matchMedia("(min-width: 641px)").matches) {
            event.preventDefault();
            send();
          }
        }}
        placeholder={disabled ? (disabledReason ?? "Message") : "Message"}
        aria-label="Message"
        data-testid="composer-input"
        className="max-h-[116px] min-h-10 flex-1 resize-none rounded-2xl border border-transparent bg-up-row px-3.5 py-2.5 text-sm leading-5 outline-none placeholder:text-muted-foreground focus-visible:border-up-accent disabled:cursor-not-allowed disabled:opacity-70"
      />
      <button
        type="button"
        aria-label="Send"
        onClick={send}
        disabled={disabled || text.trim() === ""}
        data-testid="composer-send"
        className={cn(
          "grid h-10 w-10 shrink-0 place-items-center rounded-full bg-up-accent text-up-accent-foreground outline-none transition-opacity focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
          text.trim() === "" && "opacity-40",
        )}
      >
        <SendHorizontal className="h-5 w-5" />
      </button>
    </footer>
  );
}

/** Shown while the workspace itself is still loading. */
export function Splash({ text }: { text?: string }) {
  return (
    <div className="grid min-h-dvh place-items-center bg-up-thread" role="status">
      <div className="flex flex-col items-center gap-3">
        <UpMark className="h-12 w-12" />
        {text && <p className="text-sm text-muted-foreground">{text}</p>}
      </div>
    </div>
  );
}
