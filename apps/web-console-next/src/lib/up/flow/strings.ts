/**
 * Every sentence the up-flow screens show, in one place and whole: no
 * sentence is put together from pieces, so each can be translated as it
 * stands (the "reach" lane will). A sentence that names something takes it
 * as an argument.
 */
import { t } from "../../i18n";
export const FLOW_STRINGS = {
  // up-flow FL-8: keyboard shortcuts.
  get shortcutsTitle() { return t("flow.shortcutsTitle"); },
  get shortcutsHint() { return t("flow.shortcutsHint"); },
  get shortcutsBody() { return t("flow.shortcutsBody"); },
  get shortcutsOr() { return t("flow.shortcutsOr"); },
  get shortcutSearch() { return t("flow.shortcutSearch"); },
  get shortcutSearchInChat() { return t("flow.shortcutSearchInChat"); },
  get shortcutNewChat() { return t("flow.shortcutNewChat"); },
  get shortcutNextChat() { return t("flow.shortcutNextChat"); },
  get shortcutPreviousChat() { return t("flow.shortcutPreviousChat"); },
  get shortcutMute() { return t("flow.shortcutMute"); },
  get shortcutArchive() { return t("flow.shortcutArchive"); },
  get shortcutEditLast() { return t("flow.shortcutEditLast"); },
  get shortcutShow() { return t("flow.shortcutShow"); },
  get shortcutClose() { return t("flow.shortcutClose"); },
  // up-flow FL-7: Settings → Notifications.
  get alertsTitle() { return t("flow.alertsTitle"); },
  get alertSound() { return t("flow.alertSound"); },
  get alertSoundDetail() { return t("flow.alertSoundDetail"); },
  get alertVibration() { return t("flow.alertVibration"); },
  get alertVibrationDetail() { return t("flow.alertVibrationDetail"); },
  get alertsNote() { return t("flow.alertsNote"); },
  get pin() { return t("flow.pin"); },
  get unpin() { return t("flow.unpin"); },
  get mute() { return t("flow.mute"); },
  get unmute() { return t("flow.unmute"); },
  get archive() { return t("flow.archive"); },
  get unarchive() { return t("flow.unarchive"); },
  get markUnread() { return t("flow.markUnread"); },
  get markRead() { return t("flow.markRead"); },
  get deleteChat() { return t("flow.deleteChat"); },
  // The short labels under a swipe's icons.
  get swipePin() { return t("flow.swipePin"); },
  get swipeUnpin() { return t("flow.swipeUnpin"); },
  get swipeMute() { return t("flow.swipeMute"); },
  get swipeUnmute() { return t("flow.swipeUnmute"); },
  get swipeArchive() { return t("flow.swipeArchive"); },
  get swipeUnarchive() { return t("flow.swipeUnarchive"); },
  chatOptionsFor: (name: string) => t("flow.chatOptionsFor", { name }),
  get markedUnread() { return t("flow.markedUnread"); },
  get chatActionsHeading() { return t("flow.chatActionsHeading"); },
  get deleteTitle() { return t("flow.deleteTitle"); },
  deleteDirectBody: (name: string) =>
    t("flow.deleteDirectBody", { name }),
  deleteGroupBody: (name: string) =>
    t("flow.deleteGroupBody", { name }),
  get deleteConfirm() { return t("flow.deleteConfirm"); },
  get cancel() { return t("flow.cancel"); },
  // Where the new messages start (FL-5).
  get unreadMessages() { return t("flow.unreadMessages"); },
  get goToLatest() { return t("flow.goToLatest"); },
  unreadBelow: (count: number) => (t("flow.unreadBelow", { count })),
  // Search and getting to a message (FL-4).
  get messageNotOnDevice() { return t("flow.messageNotOnDevice"); },
  get latestMessages() { return t("flow.latestMessages"); },
  get searchInChat() { return t("flow.searchInChat"); },
  get searchPlaceholder() { return t("flow.searchPlaceholder"); },
  searchPosition: (position: number, total: number) => t("flow.searchPosition", { position, total }),
  get searchNoMatches() { return t("flow.searchNoMatches"); },
  get searchSearching() { return t("flow.searchSearching"); },
  get searchOlder() { return t("flow.searchOlder"); },
  get searchNewer() { return t("flow.searchNewer"); },
  get searchClose() { return t("flow.searchClose"); },
  // Drafts (FL-3). The label stands before the member's own text in the chat list.
  get draftLabel() { return t("flow.draftLabel"); },
  // Mute (FL-2).
  get muteTitle() { return t("flow.muteTitle"); },
  get muteBody() { return t("flow.muteBody"); },
  get muteFor8Hours() { return t("flow.muteFor8Hours"); },
  get muteFor1Week() { return t("flow.muteFor1Week"); },
  get muteAlways() { return t("flow.muteAlways"); },
  get mutedAlways() { return t("flow.mutedAlways"); },
  mutedUntil: (time: string) => t("flow.mutedUntil", { time }),
  mutedUntilDay: (day: string, time: string) => t("flow.mutedUntilDay", { day, time }),
} as const;
