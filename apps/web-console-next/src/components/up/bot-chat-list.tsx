"use client";

import * as React from "react";
import Link from "next/link";
import type { PublicBot } from "@saas/contracts/bots";
import { wrap } from "@/lib/api";
import { cn } from "@/lib/cn";
import { qk, useApiQuery } from "@/lib/query";
import { useSession } from "@/lib/session";
import { botChatPath } from "@/lib/up/routes";
import { BotAvatar } from "./bot-conversation";
import { useWorkspace } from "./workspace-context";

function BotRow({ bot, active, detail, testid }: { bot: PublicBot; active: boolean; detail: string; testid: string }) {
  const { org } = useWorkspace();
  return (
    <li>
      <Link
        href={botChatPath(org.slug, bot.username)}
        data-testid={testid}
        data-bot={bot.username}
        className={cn(
          "flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left outline-none hover:bg-up-row focus-visible:ring-2 focus-visible:ring-ring",
          active && "bg-up-row",
        )}
      >
        <BotAvatar bot={bot} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5 truncate text-[15px] font-medium">
            {bot.displayName}
            <span className="rounded bg-up-accent-soft px-1 text-[10px] font-semibold uppercase tracking-wide text-up-accent">bot</span>
          </span>
          <span className="block truncate text-[13px] text-muted-foreground">{detail}</span>
        </span>
      </Link>
    </li>
  );
}

/**
 * Bots in the chat list (up-bots BT-3): the person's bot chats, and, while
 * they search for a name that looks like a bot's (`@…` or `…bot`), the bots
 * that match. Bot chats aren't end-to-end encrypted; they come from Up's
 * server, not this device's store.
 */
export function BotChatsSection({ query, activeBot }: { query: string; activeBot: string | null }) {
  const { client } = useSession();
  const chats = useApiQuery(qk.botChats(), () => wrap(async () => (await client.bots.listChats()).chats));
  const needle = query.trim().replace(/^@/, "").toLowerCase();
  const looksLikeBot = /^@/.test(query.trim()) || /bot$/i.test(needle);
  const [found, setFound] = React.useState<PublicBot[]>([]);

  React.useEffect(() => {
    if (!looksLikeBot || !/^[a-z0-9_]{1,32}$/.test(needle)) return setFound([]);
    let cancelled = false;
    const timer = setTimeout(() => {
      void wrap(() => client.bots.search(needle)).then((r) => {
        if (!cancelled) setFound(r.ok ? r.data.bots : []);
      });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [client, looksLikeBot, needle]);

  const mine = (chats.data ?? []).filter(
    (c) => !needle || c.bot.username.toLowerCase().includes(needle) || c.bot.displayName.toLowerCase().includes(needle),
  );
  const talking = new Set(mine.map((c) => c.bot.username.toLowerCase()));
  const others = found.filter((bot) => !talking.has(bot.username.toLowerCase()));
  if (mine.length === 0 && others.length === 0) return null;

  return (
    <div data-testid="bot-chats" className="px-1.5 pt-1">
      {mine.length > 0 && (
        <ul>
          {mine.map((c) => (
            <BotRow
              key={c.bot.id}
              bot={c.bot}
              active={activeBot?.toLowerCase() === c.bot.username.toLowerCase()}
              detail={c.lastText || `@${c.bot.username}`}
              testid="bot-chat-row"
            />
          ))}
        </ul>
      )}
      {others.length > 0 && (
        <>
          <p className="px-2.5 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Bots</p>
          <ul>
            {others.map((bot) => (
              <BotRow key={bot.id} bot={bot} active={false} detail={bot.about || `@${bot.username}`} testid="bot-search-row" />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
