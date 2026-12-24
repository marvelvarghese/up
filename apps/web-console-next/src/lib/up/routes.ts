/**
 * The messenger's URLs and what each one shows. Pure, so the two-pane /
 * one-pane behaviour is decided in one tested place and the components only
 * render the answer. Dependency-free.
 *
 *   /w/{workspace}                    the chat list        (and the empty state beside it)
 *   /w/{workspace}/c/{chat}           a conversation
 *   /w/{workspace}/c/{chat}/info      …with the contact's info beside it (a third pane)
 *   /w/{workspace}/c/{chat}/safety    …with the safety number in that pane
 *   /w/{workspace}/status             the Status tab       (UP7; the viewer opens over it)
 *   /w/{workspace}/settings           the settings menu    (and Profile beside it)
 *   /w/{workspace}/settings/{section} one settings section
 *
 * Wide screens show two panes, the list (or menu) on the left and the detail
 * on the right. Phones show one: the list until a detail is open, then the
 * detail with a back arrow that returns to the list.
 */
import { t } from "../i18n";

export const SETTINGS_SECTIONS = [
  { id: "profile", get label() { return t("routes.profile"); }, get hint() { return t("routes.namePhotoAndAbout"); } },
  { id: "devices", get label() { return t("routes.linkedDevices"); }, get hint() { return t("routes.linkABrowserSignDevicesOut"); } },
  { id: "notifications", get label() { return t("routes.notifications"); }, get hint() { return t("routes.wakeUpAlertsAndInstall"); } },
  { id: "privacy", get label() { return t("routes.privacy"); }, get hint() { return t("routes.privacyHint"); } },
  { id: "starred", get label() { return t("routes.starredMessages"); }, get hint() { return t("routes.messagesYouMarkedToFindAgain"); } },
  { id: "backup", get label() { return t("routes.chatBackup"); }, get hint() { return t("routes.backUpAndRestoreYourChats"); } },
  { id: "storage", get label() { return t("routes.storage"); }, get hint() { return t("routes.whatIsKeptOnThisDevice"); } },
  { id: "workspace", get label() { return t("routes.workspace"); }, get hint() { return t("routes.peopleAndInvitations"); } },
  { id: "mesh", get label() { return t("routes.mesh"); }, get hint() { return t("routes.nearbyMessagingWithNoInternet"); } },
  { id: "appearance", get label() { return t("routes.appearance"); }, get hint() { return t("routes.lightDarkOrSystem"); } },
  { id: "language", get label() { return t("routes.language"); }, get hint() { return t("routes.languageHint"); } },
  { id: "shortcuts", get label() { return t("routes.keyboardShortcuts"); }, get hint() { return t("routes.keysForTheCommonActions"); } },
  { id: "about", get label() { return t("routes.about"); }, get hint() { return t("routes.versionSourceAndLicence"); } },
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]["id"];

export function isSettingsSection(value: string | null | undefined): value is SettingsSection {
  return SETTINGS_SECTIONS.some((section) => section.id === value);
}

const enc = encodeURIComponent;

export function workspacePath(orgSlug: string): string {
  return `/w/${enc(orgSlug)}`;
}

export function chatPath(orgSlug: string, chatId: string): string {
  return `/w/${enc(orgSlug)}/c/${enc(chatId)}`;
}

/** A bot chat (up-bots BT-3): `/w/{workspace}/b/{username}`. Bots aren't workspace-scoped; the shell is. */
export function botChatPath(orgSlug: string, username: string): string {
  return `${workspacePath(orgSlug)}/b/${encodeURIComponent(username)}`;
}

export type ChatPanel = "info" | "safety" | "media";

export function chatPanelPath(orgSlug: string, chatId: string, panel: ChatPanel): string {
  return `${chatPath(orgSlug, chatId)}/${panel}`;
}

export function statusPath(orgSlug: string): string {
  return `/w/${enc(orgSlug)}/status`;
}

export function settingsPath(orgSlug: string, section?: SettingsSection): string {
  return section ? `/w/${enc(orgSlug)}/settings/${section}` : `/w/${enc(orgSlug)}/settings`;
}

export type ListPane = "chats" | "status" | "settings";

export type DetailPane =
  /** Nothing open: the lock mark and the line about encryption. */
  | { kind: "empty" }
  | { kind: "chat"; chatId: string }
  | { kind: "bot"; username: string }
  /** The Status tab on a wide screen: a hint beside the list (the viewer is full screen). */
  | { kind: "status" }
  | { kind: "settings"; section: SettingsSection };

export interface ShellView {
  /** What the left pane holds. */
  list: ListPane;
  /** What the right pane holds on a wide screen. */
  detail: DetailPane;
  /**
   * Which single pane a phone shows. A wide screen shows both and ignores it.
   * "panel": the contact info or safety number, over the conversation.
   */
  phonePane: "list" | "detail" | "panel";
  /** The third pane beside an open chat (design §3.1), when one is open. */
  panel?: ChatPanel;
  /** Where the detail pane's back arrow goes (phones only). */
  backHref: string;
}

/**
 * The view for a URL, from the path segments below `/w/{workspace}` (what
 * Next's `useSelectedLayoutSegments` gives the workspace layout).
 */
export function shellView(orgSlug: string, segments: readonly string[]): ShellView {
  const [first, second, third] = segments;
  if (first === "c" && second && (third === "info" || third === "safety" || third === "media")) {
    const chatId = decodeURIComponent(second);
    return {
      list: "chats",
      detail: { kind: "chat", chatId },
      phonePane: "panel",
      panel: third,
      backHref: third === "safety" || third === "media" ? chatPanelPath(orgSlug, chatId, "info") : chatPath(orgSlug, chatId),
    };
  }
  if (first === "c" && second) {
    return {
      list: "chats",
      detail: { kind: "chat", chatId: decodeURIComponent(second) },
      phonePane: "detail",
      backHref: workspacePath(orgSlug),
    };
  }
  if (first === "b" && second) {
    let username = second;
    try {
      username = decodeURIComponent(second);
    } catch {
      /* keep it as written */
    }
    return { list: "chats", detail: { kind: "bot", username }, phonePane: "detail", backHref: workspacePath(orgSlug) };
  }
  if (first === "status") {
    return { list: "status", detail: { kind: "status" }, phonePane: "list", backHref: workspacePath(orgSlug) };
  }
  if (first === "settings") {
    if (isSettingsSection(second)) {
      return {
        list: "settings",
        detail: { kind: "settings", section: second },
        phonePane: "detail",
        backHref: settingsPath(orgSlug),
      };
    }
    // The menu alone: a wide screen fills the right pane with the first section.
    return {
      list: "settings",
      detail: { kind: "settings", section: "profile" },
      phonePane: "list",
      backHref: workspacePath(orgSlug),
    };
  }
  return { list: "chats", detail: { kind: "empty" }, phonePane: "list", backHref: workspacePath(orgSlug) };
}

/** The phone's bottom tab bar (UP7) shows on the three tabs' own screens: the chat list, Status and the settings menu (UP-23). */
export function showsTabBar(view: ShellView): boolean {
  return view.phonePane === "list";
}

/** The widest viewport that is laid out as a phone (one pane). */
export const PHONE_MAX_WIDTH = 640;

/**
 * The Tailwind classes that show or hide a pane: the phone's one pane is
 * always laid out; the other appears from the `wide` breakpoint (641 px,
 * tailwind.config.mjs), which is where the second pane fits.
 */
export function paneVisibility(pane: "list" | "detail", phonePane: "list" | "detail" | "panel"): string {
  return pane === phonePane ? "flex" : "hidden wide:flex";
}

// ---------------------------------------------------------------------------
// Invitation links
// ---------------------------------------------------------------------------

export interface JoinTarget {
  orgId: string;
  token: string;
}

/**
 * The link an invited person opens. The workspace and the one-time token ride
 * in the fragment, which a browser never sends to a server, so the token is
 * in no access log.
 */
export function joinLink(origin: string, target: JoinTarget): string {
  return `${origin.replace(/\/$/, "")}/join#org=${enc(target.orgId)}&token=${enc(target.token)}`;
}

/** Read `#org=…&token=…` back; null unless both are well formed. */
export function parseJoinFragment(hash: string | null | undefined): JoinTarget | null {
  const raw = (hash ?? "").replace(/^#/, "");
  if (!raw) return null;
  const params = new URLSearchParams(raw);
  const orgId = params.get("org") ?? "";
  const token = params.get("token") ?? "";
  if (!/^org_[0-9a-f]{32}$/.test(orgId) || !/^[0-9a-f]{64}$/.test(token)) return null;
  return { orgId, token };
}
