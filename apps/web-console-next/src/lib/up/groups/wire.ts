/**
 * What up-groups adds to the encrypted group state (`group-state` in
 * ../wire.ts): an optional `description`, and the events that say what an
 * admin changed. Dependency-free, like ../wire.ts.
 *
 * A client older than GR-1 reads the name and photo of such a state as
 * before, ignores `description`, and shows no notice for an event type it
 * does not know (../wire.ts#decodeGroupEvent returns nothing for it).
 */

/** A group's description, in UTF-16 code units (GR-1). */
export const MAX_GROUP_DESCRIPTION_LENGTH = 512;

export type GroupsEvent =
  /** An admin wrote or rewrote the description. The text is the state's `description`, not the event's. */
  | { type: "description_changed" }
  | { type: "description_removed" }
  /**
   * Who an admin made an admin, and who stopped being one (GR-1). A NOTICE
   * and a prompt to read the server's list again: roles are never taken from
   * it (groups/roles.ts).
   */
  | { type: "admins_changed"; promoted: string[]; demoted: string[] }
  /** An admin changed who may send messages or edit the group's details (GR-2): the values that changed. */
  | { type: "settings_changed"; send?: GroupPermission; edit?: GroupPermission }
  /** The sender joined with the group's invite link (GR-3). Said of oneself; held against the server's member list. */
  | { type: "joined_by_link" };

/** Who a group setting lets do something (GR-2). */
export type GroupPermission = "everyone" | "admins";

/** A group's settings, in its encrypted state (GR-2). */
export interface GroupSettings {
  /** Who may send messages. */
  send: GroupPermission;
  /** Who may change the name, photo and description. */
  edit: GroupPermission;
}

const GROUPS_EVENT_TYPES = new Set(["description_changed", "description_removed", "admins_changed", "settings_changed", "joined_by_link"]);

const isPermission = (value: unknown): value is GroupPermission => value === "everyone" || value === "admins";

export function isGroupsEvent(event: { type: string }): event is GroupsEvent {
  return GROUPS_EVENT_TYPES.has(event.type);
}

function memberIds(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length > 100) return null;
  if (!raw.every((id) => typeof id === "string" && id.length > 0 && id.length <= 64)) return null;
  return [...new Set(raw as string[])];
}

/** The up-groups events of a group state, or undefined for a type this client does not know. */
export function decodeGroupsEvent(e: Record<string, unknown>, fail: (message: string) => never): GroupsEvent | undefined {
  switch (e.type) {
    case "description_changed":
    case "description_removed":
    case "joined_by_link":
      return { type: e.type };
    case "admins_changed": {
      const promoted = memberIds(e.promoted);
      const demoted = memberIds(e.demoted);
      if (!promoted || !demoted || promoted.length + demoted.length === 0) return fail("bad group event admins");
      return { type: "admins_changed", promoted, demoted };
    }
    case "settings_changed": {
      const send = e.send === undefined || e.send === null ? undefined : e.send;
      const edit = e.edit === undefined || e.edit === null ? undefined : e.edit;
      if ((send === undefined && edit === undefined) || (send !== undefined && !isPermission(send)) || (edit !== undefined && !isPermission(edit))) {
        return fail("bad group event settings");
      }
      return { type: "settings_changed", ...(send !== undefined ? { send } : {}), ...(edit !== undefined ? { edit } : {}) };
    }
    default:
      return undefined;
  }
}

/** The state's settings: absent when the sender did not say (a client older than GR-2), which leaves them as they are. */
export function decodeGroupSettings(raw: unknown, fail: (message: string) => never): GroupSettings | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) return fail("bad group settings");
  const s = raw as Record<string, unknown>;
  if (!isPermission(s.send) || !isPermission(s.edit)) return fail("bad group settings");
  return { send: s.send, edit: s.edit };
}

/**
 * The state's description: absent when the sender did not say (an older
 * client's state, which leaves the description as it is), "" for none.
 */
export function decodeGroupDescription(raw: unknown, fail: (message: string) => never): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string" || raw.length > MAX_GROUP_DESCRIPTION_LENGTH) return fail("bad group description");
  return raw;
}
