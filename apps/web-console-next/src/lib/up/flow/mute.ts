/**
 * Muting a chat (up-flow FL-2): for 8 hours, a week, or until it is unmuted.
 *
 * The record keeps `mutedUntil`: an ISO 8601 time or "forever". A mute whose
 * time has passed is simply not a mute (`chatMuted`), so nothing has to run
 * when it ends. The server is told (so it can leave out the push) and so are
 * the member's other devices; `muteSynced: false` on the record means the
 * server has not confirmed it yet, and it is told again until it has.
 */
import { locale as deviceLocale } from "../../i18n";
import type { ConversationRecord } from "../message-store";
import { chatMuted } from "./chat-actions";
import { FLOW_STRINGS } from "./strings";

export type MuteChoiceId = "8h" | "1w" | "always";

export interface MuteChoice {
  id: MuteChoiceId;
  label: string;
  /** How long it lasts in ms; null for until it is unmuted. */
  ms: number | null;
}

const HOUR_MS = 3_600_000;

export const MUTE_CHOICES: readonly MuteChoice[] = [
  { id: "8h", label: FLOW_STRINGS.muteFor8Hours, ms: 8 * HOUR_MS },
  { id: "1w", label: FLOW_STRINGS.muteFor1Week, ms: 7 * 24 * HOUR_MS },
  { id: "always", label: FLOW_STRINGS.muteAlways, ms: null },
];

/** When a mute chosen now ends: an ISO 8601 time, or "forever". */
export function muteUntil(choice: MuteChoiceId, now: number): string {
  const ms = MUTE_CHOICES.find((candidate) => candidate.id === choice)?.ms ?? null;
  return ms === null ? "forever" : new Date(now + ms).toISOString();
}

/** What the record's mute comes to right now: its end, or null when it is not muted (or the mute is over). */
export function effectiveMute(conversation: Pick<ConversationRecord, "mutedUntil">, now: number): string | null {
  return chatMuted(conversation, now) ? (conversation.mutedUntil ?? null) : null;
}

/** "Muted" or "Muted until 17:30" / "Muted until Tue 17:30", or null when not muted. */
export function muteDescription(conversation: Pick<ConversationRecord, "mutedUntil">, now: Date, locale: string = deviceLocale()): string | null {
  const until = effectiveMute(conversation, now.getTime());
  if (!until) return null;
  if (until === "forever") return FLOW_STRINGS.mutedAlways;
  const end = new Date(until);
  const sameDay = end.toDateString() === now.toDateString();
  const time = end.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  if (sameDay) return FLOW_STRINGS.mutedUntil(time);
  const day = end.toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short" });
  return FLOW_STRINGS.mutedUntilDay(day, time);
}

/** The mutes the server holds, as the route answers them. */
export interface ServerMute {
  conversationId: string;
  until: string;
}

/**
 * What a device should change after reading the server's list: for each
 * conversation whose own mute the server has confirmed (or that has none),
 * take the server's. One this device has not got through to the server yet
 * (`muteSynced === false`) is left alone: it is newer than the list.
 */
export function mutesToApply(
  conversations: readonly ConversationRecord[],
  server: readonly ServerMute[],
  now: number,
): { conversationId: string; until: string | null }[] {
  const held = new Map(server.map((mute) => [mute.conversationId, mute.until]));
  const out: { conversationId: string; until: string | null }[] = [];
  for (const conversation of conversations) {
    if (conversation.muteSynced === false) continue;
    const theirs = held.get(conversation.id) ?? null;
    const ours = effectiveMute(conversation, now);
    const same = theirs === ours || (theirs !== null && ours !== null && theirs !== "forever" && ours !== "forever" && Date.parse(theirs) === Date.parse(ours));
    if (!same) out.push({ conversationId: conversation.id, until: theirs });
  }
  return out;
}
