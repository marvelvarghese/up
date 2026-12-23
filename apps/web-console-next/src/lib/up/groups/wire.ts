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
  | { type: "admins_changed"; promoted: string[]; demoted: string[] };

const GROUPS_EVENT_TYPES = new Set(["description_changed", "description_removed", "admins_changed"]);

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
      return { type: e.type };
    case "admins_changed": {
      const promoted = memberIds(e.promoted);
      const demoted = memberIds(e.demoted);
      if (!promoted || !demoted || promoted.length + demoted.length === 0) return fail("bad group event admins");
      return { type: "admins_changed", promoted, demoted };
    }
    default:
      return undefined;
  }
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
