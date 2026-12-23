/**
 * Every sentence up-groups shows, whole. None is assembled from pieces: a
 * sentence with a name in it is a function of the name, so the "reach" lane
 * can translate each one as a unit. Thread notices are stored as data
 * (`StoredMessage.groupEvent`) and worded here when drawn.
 */

/** "Ben", "Ben and Chiara", "Ben, Chiara and Dave", in the reader's language. */
export function nameList(names: string[], locale = "en"): string {
  return new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(names);
}

export const GROUP_NOTICES = {
  /** A member's own name in a list of names ("Asha added you"). */
  you: "you",
  fallback: "Group updated",
  created: { self: (group: string) => `You created the group “${group}”`, other: (actor: string, group: string) => `${actor} created the group “${group}”` },
  renamed: { self: (name: string) => `You changed the group name to “${name}”`, other: (actor: string, name: string) => `${actor} changed the group name to “${name}”` },
  photoChanged: { self: "You changed the group photo", other: (actor: string) => `${actor} changed the group photo` },
  photoRemoved: { self: "You removed the group photo", other: (actor: string) => `${actor} removed the group photo` },
  membersAdded: { self: (names: string) => `You added ${names}`, other: (actor: string, names: string) => `${actor} added ${names}` },
  membersRemoved: { self: (names: string) => `You removed ${names}`, other: (actor: string, names: string) => `${actor} removed ${names}` },
  memberLeft: { self: "You left the group", other: (actor: string) => `${actor} left the group` },
  descriptionChanged: { self: "You changed the group description", other: (actor: string) => `${actor} changed the group description` },
  descriptionRemoved: { self: "You removed the group description", other: (actor: string) => `${actor} removed the group description` },
  madeAdmin: {
    self: (names: string, count: number) => (count === 1 ? `You made ${names} an admin` : `You made ${names} admins`),
    other: (actor: string, names: string, count: number) => (count === 1 ? `${actor} made ${names} an admin` : `${actor} made ${names} admins`),
    /** The reader is the only one named. */
    you: (actor: string) => `${actor} made you an admin`,
  },
  removedAdmin: {
    self: (names: string, count: number) => (count === 1 ? `You removed ${names} as an admin` : `You removed ${names} as admins`),
    other: (actor: string, names: string, count: number) =>
      count === 1 ? `${actor} removed ${names} as an admin` : `${actor} removed ${names} as admins`,
    you: (actor: string) => `${actor} removed you as an admin`,
  },
  sendSetting: {
    admins: { self: "You changed this group so that only admins can send messages", other: (actor: string) => `${actor} changed this group so that only admins can send messages` },
    everyone: { self: "You changed this group so that everyone can send messages", other: (actor: string) => `${actor} changed this group so that everyone can send messages` },
  },
  editSetting: {
    admins: { self: "You changed this group so that only admins can edit its name, photo and description", other: (actor: string) => `${actor} changed this group so that only admins can edit its name, photo and description` },
    everyone: { self: "You changed this group so that everyone can edit its name, photo and description", other: (actor: string) => `${actor} changed this group so that everyone can edit its name, photo and description` },
  },
  joinedByLink: { self: "You joined with the invite link", other: (actor: string) => `${actor} joined with the invite link` },
  /** Someone gave up the role themselves. */
  steppedDown: { self: "You are no longer an admin", other: (actor: string) => `${actor} is no longer an admin` },
} as const;

export const GROUP_STRINGS = {
  description: {
    heading: "Description",
    add: "Add group description",
    empty: "No description",
    edit: "Edit group description",
    dialogTitle: "Group description",
    dialogHelp: "Members of this group can read it. It is end-to-end encrypted.",
    placeholder: "What is this group for?",
    save: "Save",
    cancel: "Cancel",
    dismiss: "Hide description",
    failed: "Could not save the description.",
    remaining: (count: number) => (count === 1 ? "1 character left" : `${count} characters left`),
  },
  roles: {
    admin: "Admin",
    you: "You",
    menu: (name: string) => `Options for ${name}`,
    ownMenu: "Your options in this group",
    makeAdmin: "Make group admin",
    dismissAdmin: "Dismiss as admin",
    stepDown: "Stop being an admin",
    failed: "Could not change the admins.",
    successorTitle: "Choose a new admin",
    successorStepDown: "You are the only admin. Choose who takes over before you stop being one.",
    successorNeeded: "Choose a member.",
    successorConfirm: "Make admin and step down",
  },
  settings: {
    heading: "Group settings",
    send: "Send messages",
    // Reactions and poll votes are answers, not posts: they stay open to every member (up-actions AC-7, AC-8).
    sendHelp: "Who can send messages to this group. Everyone can still react and vote in polls.",
    edit: "Edit group info",
    editHelp: "Who can change the name, photo and description.",
    everyone: "Everyone",
    admins: "Only admins",
    failed: "Could not change the setting.",
    composerClosed: "Only admins can send messages",
  },
  invite: {
    heading: "Invite link",
    help: "Anyone in this workspace who has the link can join the group. Share it only with people you want in it.",
    create: "Create invite link",
    copy: "Copy link",
    copied: "Copied",
    linkLabel: "Invite link",
    showQr: "Show QR code",
    hideQr: "Hide QR code",
    qrLabel: "QR code of the invite link",
    reset: "Reset link",
    resetTitle: "Reset the invite link?",
    resetBody: "The link and QR code you shared before stop working. People who already joined stay in the group.",
    resetConfirm: "Reset link",
    off: "Turn off",
    offTitle: "Turn off the invite link?",
    offBody: "Nobody can join with the link or its QR code until an admin creates a new one.",
    offConfirm: "Turn off",
    failed: "Could not load the invite link.",
    joinTitle: (group: string) => `Join “${group}”?`,
    joinTitleUnnamed: "Join this group?",
    joinBody: "You were invited with a link. The people in the group will see that you joined.",
    join: "Join group",
    notNow: "Not now",
    joinGone: "This invite link no longer works. Ask an admin of the group for a new one.",
    joinFull: "This group is full.",
    joinFailed: "Could not join the group. Check your connection and try again.",
  },
  statusReply: {
    reactions: "React to this status",
    reactWith: (emoji: string) => `React with ${emoji}`,
    fieldLabel: (name: string) => `Reply to ${name}`,
    placeholder: (name: string) => `Reply to ${name}…`,
    send: "Send reply",
    sentReply: "Reply sent",
    sentReaction: "Reaction sent",
    failed: "Could not send. Check your connection and try again.",
    /** The quote's heading in the chat: on the answerer's side, and on the poster's. */
    quoteTheirs: "Status",
    quoteYours: "Your status",
    photo: "Photo",
    status: "Status",
    reacted: (emoji: string) => `Reacted ${emoji}`,
  },
  statusPrivacy: {
    title: "Status privacy",
    dialogTitle: "Who can see my status",
    dialogHelp: "For the updates you post from now on. One you already posted keeps the people it went to.",
    everyone: "Everyone in the workspace",
    everyoneHelp: "Every member can see your status.",
    except: "Everyone except…",
    exceptHelp: "Everyone but the people you choose.",
    only: "Only share with…",
    onlyHelp: "Only the people you choose.",
    search: "Search people",
    save: "Save",
    cancel: "Cancel",
    failed: "Could not save your choice.",
    summaryEveryone: "Everyone in the workspace",
    summaryExcept: (count: number) => (count === 1 ? "Everyone except 1 person" : `Everyone except ${count} people`),
    summaryOnly: (count: number) => (count === 1 ? "Only 1 person" : `Only ${count} people`),
    countExcept: (count: number) => (count === 1 ? "1 person will not see your status" : `${count} people will not see your status`),
    countOnly: (count: number) => (count === 1 ? "1 person will see your status" : `${count} people will see your status`),
  },
  remove: {
    action: "Remove from group",
    label: (name: string) => `Remove ${name}`,
    title: (name: string) => `Remove ${name} from the group?`,
    body: (name: string, group: string) => `${name} will no longer get messages sent to “${group}”. They keep the messages they already have.`,
    confirm: "Remove",
    failed: "Could not remove that member.",
  },
  leave: {
    action: "Leave group",
    title: (group: string) => `Leave “${group}”?`,
    body: "You will stop getting this group's messages. The messages you already have stay on this device.",
    bodyLastAdmin: "You are the only admin. Choose who takes over, then you will stop getting this group's messages.",
    confirm: "Leave",
    failed: "Could not leave the group.",
  },
} as const;
