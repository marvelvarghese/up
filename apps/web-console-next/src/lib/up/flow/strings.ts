/**
 * Every sentence the up-flow screens show, in one place and whole: no
 * sentence is put together from pieces, so each can be translated as it
 * stands (the "reach" lane will). A sentence that names something takes it
 * as an argument.
 */
export const FLOW_STRINGS = {
  // up-flow FL-8: keyboard shortcuts.
  shortcutsTitle: "Keyboard shortcuts",
  shortcutsHint: "Keys for the common actions",
  shortcutsBody: "On a keyboard, these keys work anywhere in Up.",
  shortcutsOr: "or",
  shortcutSearch: "Search",
  shortcutSearchInChat: "Search in this chat",
  shortcutNewChat: "New chat",
  shortcutNextChat: "Next chat",
  shortcutPreviousChat: "Previous chat",
  shortcutMute: "Mute or unmute this chat",
  shortcutArchive: "Archive or unarchive this chat",
  shortcutEditLast: "Edit your last message (in an empty message box)",
  shortcutShow: "Show these shortcuts",
  shortcutClose: "Close what is open",
  // up-flow FL-7: Settings → Notifications.
  alertsTitle: "New messages",
  alertSound: "Sound",
  alertSoundDetail: "A short sound when a message arrives in a chat you are not looking at.",
  alertVibration: "Vibration",
  alertVibrationDetail: "A short vibration with it, on a device that can.",
  alertsNote: "Not for a muted chat, unless someone mentions you in it. These two are kept on this device.",
  pin: "Pin chat",
  unpin: "Unpin chat",
  mute: "Mute notifications",
  unmute: "Unmute",
  archive: "Archive chat",
  unarchive: "Unarchive",
  markUnread: "Mark as unread",
  markRead: "Mark as read",
  deleteChat: "Delete chat",
  // The short labels under a swipe's icons.
  swipePin: "Pin",
  swipeUnpin: "Unpin",
  swipeMute: "Mute",
  swipeUnmute: "Unmute",
  swipeArchive: "Archive",
  swipeUnarchive: "Unarchive",
  chatOptionsFor: (name: string) => `Chat options for ${name}`,
  markedUnread: "Marked as unread",
  chatActionsHeading: "Chat",
  deleteTitle: "Delete this chat?",
  deleteDirectBody: (name: string) =>
    `Every message in this chat is removed from this device and your linked devices. ${name} keeps their copy.`,
  deleteGroupBody: (name: string) =>
    `Every message in “${name}” is removed from this device and your linked devices. You stay in the group, and the others keep their copies.`,
  deleteConfirm: "Delete chat",
  cancel: "Cancel",
  // Where the new messages start (FL-5).
  unreadMessages: "Unread messages",
  goToLatest: "Go to the latest messages",
  unreadBelow: (count: number) => (count === 1 ? "1 unread message below" : `${count} unread messages below`),
  // Search and getting to a message (FL-4).
  messageNotOnDevice: "That message is not on this device any more.",
  latestMessages: "Latest messages",
  searchInChat: "Search in this chat",
  searchPlaceholder: "Search",
  searchPosition: (position: number, total: number) => `${position} of ${total}`,
  searchNoMatches: "No matches",
  searchSearching: "Searching…",
  searchOlder: "Older match",
  searchNewer: "Newer match",
  searchClose: "Close search",
  // Drafts (FL-3). The label stands before the member's own text in the chat list.
  draftLabel: "Draft:",
  // Mute (FL-2).
  muteTitle: "Mute notifications",
  muteBody: "You will not get notifications for this chat on any of your devices.",
  muteFor8Hours: "8 hours",
  muteFor1Week: "1 week",
  muteAlways: "Always",
  mutedAlways: "Muted",
  mutedUntil: (time: string) => `Muted until ${time}`,
  mutedUntilDay: (day: string, time: string) => `Muted until ${day}, ${time}`,
} as const;
