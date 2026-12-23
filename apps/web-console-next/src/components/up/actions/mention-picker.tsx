"use client";

/**
 * The composer's member picker (up-actions AC-6): typing "@" in a group
 * offers its members; choosing one writes "@Name ". What is sent is worked
 * out from the text when it is sent (`findMentions`), so a name typed in
 * full by hand mentions just the same, and one deleted again does not.
 */
import { t } from "@/lib/i18n";
import * as React from "react";
import { cn } from "@/lib/cn";
import type { Mentionable } from "@/lib/up/actions/mentions";
import type { ConversationRecord } from "@/lib/up/message-store";

/** The members of a group who can be mentioned: everyone but oneself. Undefined outside a group. */
export function mentionablesOf(
  conversation: ConversationRecord | null,
  selfId: string,
  nameOf: (userId: string) => string,
): Mentionable[] | undefined {
  if (!conversation || conversation.kind !== "group" || conversation.left) return undefined;
  return conversation.memberIds.filter((userId) => userId !== selfId).map((userId) => ({ userId, name: nameOf(userId) }));
}

const MAX_SHOWN = 6;

export function useMentionPicker({
  text,
  setText,
  field,
  caret,
  people,
}: {
  text: string;
  setText: (text: string) => void;
  field: React.RefObject<HTMLTextAreaElement | null>;
  /** Where the composer puts the caret after it next sets the text. */
  caret: React.MutableRefObject<number | null>;
  people: readonly Mentionable[] | undefined;
}): { picker: React.ReactNode; onKeyDown(event: React.KeyboardEvent): boolean } {
  const [query, setQuery] = React.useState<{ start: number; end: number; text: string } | null>(null);
  const [active, setActive] = React.useState(0);

  // Where the "@" stood when the member closed the list with Escape: that mention is left alone until it is gone.
  const dismissedAt = React.useRef<number | null>(null);
  // Whether there is anyone to offer. The list itself is rebuilt by the chat on every render, so the
  // effect below must not run because of it: it would bring back a list the member has just closed.
  const anyone = Boolean(people?.length);

  // After every change of the text, look at what is left of the caret: "@" at the start of a word, and what follows it.
  React.useEffect(() => {
    if (!anyone) return setQuery(null);
    const end = field.current?.selectionStart ?? text.length;
    const match = /(?:^|[\s(])@([^@\n]{0,30})$/.exec(text.slice(0, end));
    if (!match) {
      dismissedAt.current = null;
      return setQuery(null);
    }
    const start = end - match[1]!.length - 1;
    if (dismissedAt.current === start) return setQuery(null);
    dismissedAt.current = null;
    setQuery({ start, end, text: match[1]!.toLowerCase() });
    setActive(0);
  }, [text, anyone, field]);

  const matches = React.useMemo(() => {
    if (!query || !people) return [];
    // A name already written out in full is finished: no list in the way of Enter.
    if (people.some((person) => person.name.toLowerCase() === query.text)) return [];
    const starts = people.filter((person) => person.name.toLowerCase().startsWith(query.text));
    const contains = people.filter((person) => !starts.includes(person) && person.name.toLowerCase().includes(query.text));
    return [...starts, ...contains].slice(0, MAX_SHOWN);
  }, [query, people]);

  const open = query !== null && matches.length > 0;

  const pick = (person: Mentionable) => {
    if (!query) return;
    // The field itself, not the last render: a key pressed straight after typing arrives before the list has caught up.
    const live = field.current?.value ?? text;
    const end = field.current?.selectionStart ?? query.end;
    const match = /(?:^|[\s(])@([^@\n]{0,30})$/.exec(live.slice(0, end));
    const range = match ? { start: end - match[1]!.length - 1, end } : query;
    const typed = match ? match[1]!.toLowerCase() : query.text;
    const chosen = person.name.toLowerCase().includes(typed) ? person : (matches.find((candidate) => candidate.name.toLowerCase().includes(typed)) ?? person);
    const inserted = `@${chosen.name} `;
    caret.current = range.start + inserted.length;
    setText(live.slice(0, range.start) + inserted + live.slice(range.end));
    setQuery(null);
  };

  return {
    picker: open ? (
      <ul
        role="listbox"
        aria-label={t("mentionPicker.mentionAMember")}
        data-testid="mention-picker"
        className="absolute bottom-full start-2 z-20 mb-2 max-h-64 w-[min(18rem,calc(100%-1rem))] overflow-y-auto rounded-xl border bg-popover p-1 shadow-xl"
      >
        {matches.map((person, index) => (
          <li key={person.userId} role="option" aria-selected={index === active}>
            <button
              type="button"
              data-testid="mention-option"
              // Keep the caret in the field: choose on press, before the field loses focus.
              onPointerDown={(event) => {
                event.preventDefault();
                pick(person);
              }}
              onMouseEnter={() => setActive(index)}
              className={cn(
                "flex min-h-11 w-full items-center rounded-lg px-3 text-start text-sm outline-none wide:min-h-9",
                index === active ? "bg-up-row" : "hover:bg-up-row",
              )}
            >
              <span dir="auto" className="up-line truncate">{person.name}</span>
            </button>
          </li>
        ))}
      </ul>
    ) : null,
    onKeyDown(event) {
      if (!open) return false;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setActive((current) => (current + (event.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
        return true;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        pick(matches[active] ?? matches[0]!);
        return true;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        dismissedAt.current = query?.start ?? null;
        setQuery(null);
        return true;
      }
      return false;
    },
  };
}
