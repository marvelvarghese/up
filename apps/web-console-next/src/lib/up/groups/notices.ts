/**
 * A group notice ("Asha made Ben an admin"), worded when it is drawn from
 * the event stored with the message. Nothing here is stored.
 */
import type { StoredMessage } from "../message-store";
import type { GroupEvent } from "../wire";
import { GROUP_NOTICES, nameList } from "./strings";

export interface NoticeReader {
  /** The member reading, when known: their own name is drawn as "you". */
  selfId?: string | undefined;
  nameOf(userId: string): string;
}

/** What a stored group notice needs to be worded: the event and, for "created", the group's name then. */
export function groupNoticeFields(event: GroupEvent, groupName: string): Pick<StoredMessage, "groupEvent" | "groupEventName"> {
  return event.type === "created" ? { groupEvent: event, groupEventName: groupName } : { groupEvent: event };
}

/** The sentences of a group notice: one, or two when admins were made and unmade at once. */
export function groupNoticeLines(message: Pick<StoredMessage, "groupEvent" | "groupEventName" | "senderUserId" | "mine" | "body">, reader: NoticeReader): string[] {
  const event = message.groupEvent;
  // A notice stored before GR-1 carries its sentence.
  if (!event) return [message.body ?? GROUP_NOTICES.fallback];
  const self = message.mine || (reader.selfId !== undefined && message.senderUserId === reader.selfId);
  const actor = reader.nameOf(message.senderUserId);
  const names = (ids: string[]) => nameList(ids.map((id) => (id === reader.selfId ? GROUP_NOTICES.you : reader.nameOf(id))));
  const onlyReader = (ids: string[]) => ids.length === 1 && ids[0] === reader.selfId;
  switch (event.type) {
    case "created": {
      const group = message.groupEventName ?? "";
      return [self ? GROUP_NOTICES.created.self(group) : GROUP_NOTICES.created.other(actor, group)];
    }
    case "renamed":
      return [self ? GROUP_NOTICES.renamed.self(event.name) : GROUP_NOTICES.renamed.other(actor, event.name)];
    case "photo_changed":
      return [self ? GROUP_NOTICES.photoChanged.self : GROUP_NOTICES.photoChanged.other(actor)];
    case "photo_removed":
      return [self ? GROUP_NOTICES.photoRemoved.self : GROUP_NOTICES.photoRemoved.other(actor)];
    case "members_added":
      return [self ? GROUP_NOTICES.membersAdded.self(names(event.userIds)) : GROUP_NOTICES.membersAdded.other(actor, names(event.userIds))];
    case "members_removed":
      return [self ? GROUP_NOTICES.membersRemoved.self(names(event.userIds)) : GROUP_NOTICES.membersRemoved.other(actor, names(event.userIds))];
    case "member_left":
      return [self ? GROUP_NOTICES.memberLeft.self : GROUP_NOTICES.memberLeft.other(actor)];
    case "description_changed":
      return [self ? GROUP_NOTICES.descriptionChanged.self : GROUP_NOTICES.descriptionChanged.other(actor)];
    case "description_removed":
      return [self ? GROUP_NOTICES.descriptionRemoved.self : GROUP_NOTICES.descriptionRemoved.other(actor)];
    case "admins_changed": {
      const lines: string[] = [];
      const { promoted } = event;
      const demoted = event.demoted.filter((id) => id !== message.senderUserId);
      if (promoted.length > 0) {
        lines.push(
          self
            ? GROUP_NOTICES.madeAdmin.self(names(promoted), promoted.length)
            : onlyReader(promoted)
              ? GROUP_NOTICES.madeAdmin.you(actor)
              : GROUP_NOTICES.madeAdmin.other(actor, names(promoted), promoted.length),
        );
      }
      if (demoted.length > 0) {
        lines.push(
          self
            ? GROUP_NOTICES.removedAdmin.self(names(demoted), demoted.length)
            : onlyReader(demoted)
              ? GROUP_NOTICES.removedAdmin.you(actor)
              : GROUP_NOTICES.removedAdmin.other(actor, names(demoted), demoted.length),
        );
      }
      if (event.demoted.includes(message.senderUserId)) {
        lines.push(self ? GROUP_NOTICES.steppedDown.self : GROUP_NOTICES.steppedDown.other(actor));
      }
      return lines.length > 0 ? lines : [GROUP_NOTICES.fallback];
    }
    case "joined_by_link":
      return [self ? GROUP_NOTICES.joinedByLink.self : GROUP_NOTICES.joinedByLink.other(actor)];
    case "settings_changed": {
      const lines: string[] = [];
      if (event.send) lines.push(self ? GROUP_NOTICES.sendSetting[event.send].self : GROUP_NOTICES.sendSetting[event.send].other(actor));
      if (event.edit) lines.push(self ? GROUP_NOTICES.editSetting[event.edit].self : GROUP_NOTICES.editSetting[event.edit].other(actor));
      return lines.length > 0 ? lines : [GROUP_NOTICES.fallback];
    }
  }
}

/** The chat list's one line for a group notice. */
export function groupNoticePreview(message: StoredMessage, reader: NoticeReader): string {
  return (groupNoticeLines(message, reader)[0] ?? GROUP_NOTICES.fallback).slice(0, 120);
}
