/**
 * A group's invite link (GR-3, design §5).
 *
 *   https://<app>/w/<workspace>#g=<conversation, 32 hex>&t=<token>&n=<name>
 *
 * Everything after `#` stays in the browser: the server never sees the
 * group's name, and the token is in no URL it logs. The token (the server
 * makes and keeps it) lets a member of the same workspace join; the name is
 * what the admin's device called the group when it drew the link, shown to
 * the person before they join and replaced by the real state after.
 */
import { t } from "../../i18n";
import type { ConversationResponse } from "@saas/contracts/messaging";
import type { ConversationRecord } from "../message-store";
import type { GroupHost } from "./host";
import { announceGroupState, queueGroupState } from "./state";

/** The QR encoder (../qr.ts) takes this many bytes. */
export const QR_MAX_BYTES = 213;

export interface GroupInvite {
  /** `cnv_<32 hex>`. */
  conversationId: string;
  token: string;
  /** The group's name as the link carries it; may be cut short in a QR code. */
  name: string;
}

export interface PendingGroupInvite extends GroupInvite {
  /** The workspace the link is for (its slug, from the path). */
  orgSlug: string;
}

const CONVERSATION = /^cnv_[0-9a-f]{32}$/;
const TOKEN = /^[A-Za-z0-9_-]{22}$/;
const MAX_NAME = 80;

function fragment(invite: GroupInvite): string {
  const params = new URLSearchParams({ g: invite.conversationId.slice(4), t: invite.token, n: invite.name });
  return params.toString();
}

/**
 * The link for an invite. With `maxBytes` (a QR code's capacity) the name is
 * cut, whole characters at a time, until the link fits.
 */
export function groupInviteLink(origin: string, orgSlug: string, invite: GroupInvite, maxBytes?: number): string {
  const base = `${origin.replace(/\/$/, "")}/w/${encodeURIComponent(orgSlug)}#`;
  const build = (name: string) => `${base}${fragment({ ...invite, name })}`;
  let link = build(invite.name);
  if (maxBytes === undefined) return link;
  const characters = Array.from(invite.name);
  while (new TextEncoder().encode(link).length > maxBytes && characters.length > 0) {
    characters.pop();
    link = build(characters.length > 0 ? `${characters.join("").trimEnd()}…` : "");
  }
  return link;
}

/** Read `#g=…&t=…&n=…` back; null unless it is a well-formed group invite. */
export function parseGroupInviteFragment(hash: string | null | undefined): GroupInvite | null {
  const raw = (hash ?? "").replace(/^#/, "");
  if (!raw) return null;
  const params = new URLSearchParams(raw);
  const conversationId = `cnv_${params.get("g") ?? ""}`;
  const token = params.get("t") ?? "";
  if (!CONVERSATION.test(conversationId) || !TOKEN.test(token)) return null;
  const name = (params.get("n") ?? "").trim().slice(0, MAX_NAME + 1);
  return { conversationId, token, name };
}

/** The invite in a page address (`/w/<workspace>#g=…`), or null. */
export function groupInviteFromLocation(location: { pathname: string; hash: string }): PendingGroupInvite | null {
  const match = /^\/w\/([^/]+)\/?$/.exec(location.pathname);
  const invite = parseGroupInviteFragment(location.hash);
  if (!match || !invite) return null;
  try {
    return { ...invite, orgSlug: decodeURIComponent(match[1]!) };
  } catch {
    return null;
  }
}

// -- An invite that waits while its reader signs in ------------------------------
//
// It waits in this tab's sessionStorage, never in a URL the server sees, and
// is cleared when it is used or put aside.

const KEY = "up.group-invite";

export function stashGroupInvite(invite: PendingGroupInvite, storage: Pick<Storage, "setItem"> | undefined = safeStorage()): void {
  try {
    storage?.setItem(KEY, JSON.stringify(invite));
  } catch {
    /* without sessionStorage the person opens the link again after signing in */
  }
}

export function readGroupInvite(storage: Pick<Storage, "getItem"> | undefined = safeStorage()): PendingGroupInvite | null {
  try {
    const raw = storage?.getItem(KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<PendingGroupInvite>;
    if (typeof value.orgSlug !== "string" || typeof value.name !== "string") return null;
    if (typeof value.conversationId !== "string" || !CONVERSATION.test(value.conversationId)) return null;
    if (typeof value.token !== "string" || !TOKEN.test(value.token)) return null;
    return { orgSlug: value.orgSlug, conversationId: value.conversationId, token: value.token, name: value.name.slice(0, MAX_NAME + 1) };
  } catch {
    return null;
  }
}

export function clearGroupInvite(storage: Pick<Storage, "removeItem"> | undefined = safeStorage()): void {
  try {
    storage?.removeItem(KEY);
  } catch {
    /* nothing to clear */
  }
}

function safeStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.sessionStorage;
  } catch {
    return undefined;
  }
}

// -- Joining ---------------------------------------------------------------------

/**
 * Join the group an invite names, and tell the group. Resolves to the
 * conversation, whether the member just joined or was in it already. The
 * name from the link stands in until an admin's device answers with the
 * group's real state.
 */
export async function joinGroupByLink(host: GroupHost, invite: GroupInvite): Promise<ConversationRecord> {
  if (!host.invites) throw new Error(t("invite.joiningAGroupByLinkIs"));
  const { conversation: fromServer }: ConversationResponse = await host.invites.join(invite.conversationId, invite.token);
  const queued = await host.serial(async () => {
    const existing = host.store.conversation(fromServer.id);
    const merged = host.merge(fromServer, existing);
    // In the group already, on this device too: nothing to announce.
    if (existing && !existing.left && existing.memberIds.includes(host.userId)) {
      await host.store.commit({ conversations: [merged] });
      return { conversation: merged, notice: null };
    }
    const named: ConversationRecord = { ...merged, groupName: merged.groupName || invite.name || null, devices: null };
    return queueGroupState(host, named, { type: "joined_by_link" });
  });
  announceGroupState(host, queued);
  return queued.conversation;
}

// -- Answering a join --------------------------------------------------------------

/** When this device last saw an admin send the group's state with no event (an answer to a join). */
const lastAnswer = new WeakMap<object, Map<string, number>>();

/** Note that an admin's bare state arrived for the conversation: someone has answered a join. */
export function noteJoinAnswered(host: GroupHost, conversationId: string): void {
  let seen = lastAnswer.get(host.store);
  if (!seen) lastAnswer.set(host.store, (seen = new Map()));
  seen.set(conversationId, host.now());
}

/**
 * After "Ben joined with the invite link" reaches an admin's device: send
 * the group's current state, so the newcomer has the real name, photo,
 * description and settings. The first admin (by id) answers at once; any
 * other waits a little and answers only if nobody has.
 */
export function answerJoin(host: GroupHost, conversation: ConversationRecord, joinedAt: number = host.now()): void {
  if (conversation.left || conversation.memberRoles?.[host.userId] !== "admin") return;
  const admins = conversation.memberIds.filter((id) => conversation.memberRoles?.[id] === "admin").sort();
  const send = async (): Promise<void> => {
    if ((lastAnswer.get(host.store)?.get(conversation.id) ?? -1) >= joinedAt) return;
    const queued = await host.serial(async () => {
      const current = host.store.conversation(conversation.id);
      if (!current || current.left || current.memberRoles?.[host.userId] !== "admin") return null;
      return queueGroupState(host, { ...current, devices: null }, null);
    });
    if (queued) announceGroupState(host, queued);
  };
  const wait = admins[0] === host.userId ? 0 : 1500 + Math.floor(Math.random() * 1500);
  if (wait === 0) void send().catch(() => undefined);
  else host.later(() => void send().catch(() => undefined), wait);
}
