/**
 * Who provides Up, and what its server keeps (up-launch LN-3). The privacy
 * policy and the terms are rendered from this module; the server's list is
 * checked against `specs/epics/up-launch/retention.md`, table for table, by
 * `tests/web-console-next/src/legal.test.ts`, so the policy cannot quietly
 * drift from what the database holds.
 */

export const LEGAL = {
  /** The legal entity that provides Up. */
  company: "SourcePlane Technologies Pvt Ltd",
  /** Where it is registered: the terms are governed by its law. */
  country: "India",
  /**
   * Where privacy and legal questions go. Null would make the pages say that
   * contact details are still to be published.
   */
  contactEmail: "marvel.varghese@sourceplane.ai" as string | null,
  /** The date these documents take effect, ISO. */
  effective: "2026-12-15",
} as const;

/** One kind of data the server keeps. `tables` names where, for the check against the retention page. */
export interface StoredItem {
  what: string;
  kept: string;
  tables: readonly string[];
}

export interface StoredSection {
  title: string;
  items: readonly StoredItem[];
}

/**
 * Everything Up's server keeps about a person, in plain words. Message
 * content is not here because the server never has it: messages, photos,
 * files, voice notes and Status are encrypted in the browser, and the server
 * holds only ciphertext it cannot read.
 */
export const SERVER_STORES: readonly StoredSection[] = [
  {
    title: "Your account and sign-in",
    items: [
      { what: "Your email address, name and the “about” line you write", kept: "While your account exists", tables: ["identity_users", "identity_auth_identities"] },
      { what: "Your profile photo, if you add one", kept: "Until you replace or remove it, or delete your account", tables: ["identity_profile_photos"] },
      { what: "One record for each browser you are signed in on (the sign-in token is stored only as a hash)", kept: "Until 30 days after it expires or you sign out", tables: ["identity_sessions"] },
      { what: "Sign-in codes we email you (stored only as a hash)", kept: "Until a day after they expire", tables: ["identity_login_challenges"] },
      { what: "Sign-in codes we text you (stored only as a hash), with the number they went to and the IP address that asked", kept: "Until a day after they expire", tables: ["identity_phone_challenges"] },
      { what: "Your sign-in history: when, whether it worked, the IP address and the browser", kept: "90 days", tables: ["identity_security_events"] },
      { what: "API keys a workspace's admins create (Up's app does not create any)", kept: "While the key exists", tables: ["identity_service_principals", "identity_api_keys"] },
    ],
  },
  {
    title: "Workspaces and the people in them",
    items: [
      { what: "A workspace's name and address", kept: "While the workspace has members", tables: ["membership_organizations"] },
      { what: "Which workspaces you belong to, and your role in each", kept: "While your account exists", tables: ["membership_organization_members", "membership_role_assignments"] },
      { what: "Invitations: the email address invited, the role and who invited them", kept: "Until 90 days after the invitation is accepted, revoked or expires", tables: ["membership_organization_invitations"] },
    ],
  },
  {
    title: "Messaging",
    items: [
      { what: "Each of your devices: its public identity key, the name you gave it and its number", kept: "While your account exists", tables: ["messaging_devices"] },
      { what: "Public keys your devices publish so others can start encrypted chats with you", kept: "Up to 7 days after one is used; the rest while the device exists", tables: ["messaging_prekeys"] },
      { what: "Where to send a push notification to a device, if you allow notifications", kept: "While the device is active", tables: ["messaging_push_subscriptions"] },
      { what: "The app's push token for a phone (Apple's or Google's, and on an iPhone the one calls ring through), if you allow notifications in the app", kept: "While the device is active", tables: ["messaging_native_push"] },
      { what: "If you use the app's offline mesh: each device's mesh link and signing keys (public) and when its mesh credential was issued and expires", kept: "Until a day after the credential expires (at most 15 days)", tables: ["messaging_mesh_credentials"] },
      { what: "A request to link a new device (public keys and an encrypted copy of your identity key)", kept: "A few minutes, until it expires", tables: ["messaging_device_links"] },
      { what: "Which conversations exist, of what kind, who started them and who is in them", kept: "While a conversation has members; your place in it while your account exists", tables: ["messaging_conversations", "messaging_conversation_members"] },
      { what: "A group's invite link, if an admin turned one on: a random code, which admin made it and when. Not the group's name", kept: "Until an admin resets the link or turns it off", tables: ["messaging_conversation_invites"] },
      { what: "Which chats you have muted and until when, so we do not send you a notification for them", kept: "Until the mute ends or you unmute", tables: ["messaging_conversation_mutes"] },
      { what: "Whom you have blocked in a workspace, so we do not deliver their direct messages to you. The person you blocked is not told", kept: "Until you unblock them, or either account is deleted", tables: ["messaging_blocks"] },
      { what: "A report you send your workspace's owners about another member or a bot: your reason, your note, and any messages you chose to attach from your own device. Nothing is attached unless you choose it. This is the only message content we ever hold. We keep your note and the attached messages encrypted with a key used only for reports, and show them only to the owners of that workspace", kept: "90 days; your note and the attached messages are deleted sooner if an owner dismisses the report, or when either account is deleted", tables: ["messaging_reports"] },
      { what: "Your Status updates, encrypted", kept: "24 hours", tables: ["messaging_status_items"] },
      { what: "Encrypted messages waiting for one of your devices to collect them", kept: "Until the device collects them, at most 30 days", tables: ["mailbox:envelopes"] },
      { what: "How many times each person's calls rang one of your devices while Up was closed, so that nobody can make it ring without end", kept: "10 minutes", tables: ["mailbox:call_pushes"] },
      { what: "Encrypted photos, files and voice notes you send, with a note of who uploaded each", kept: "While the message is kept; deleted when your disappearing message expires or you delete your account", tables: ["r2:attachments", "messaging_attachments", "messaging_attachment_backfill"] },
      { what: "A chat backup on its way from your old device to your new one, encrypted with a key only those two devices have", kept: "Until your new device collects it, at most 15 minutes", tables: ["r2:transfers"] },
    ],
  },
  {
    title: "Bots",
    items: [
      { what: "The bots you make: their @username, name, description, commands, and where to deliver their messages", kept: "While the bot exists", tables: ["bots_bots", "bots_commands"] },
      { what: "An AI bot's instructions and knowledge, its tool connections and who may use it; your AI and tool keys stored encrypted", kept: "While the bot exists", tables: ["bots_ai", "bots_mcp", "bots_access", "bots_limits"] },
      { what: "Which bots you talk to, the messages between you and each bot, and each bot chat's place in your list (unread, pinned, muted, archived). Bot chats are not end-to-end encrypted: the bot's owner reads the messages", kept: "Until you clear the chat, or the bot is deleted", tables: ["bots_chats", "bots:chats"] },
      { what: "That a bot is typing, and the short answer a bot gives when you press one of its buttons", kept: "Typing: 5 seconds. An answer: at most 1 minute, or until you clear the chat", tables: ["bots:signals"] },
      { what: "Bots you blocked, and reports you made about a bot", kept: "Until you unblock it, or the bot is deleted", tables: ["bots_blocks", "bots_reports"] },
      { what: "If a workspace's owner suspends a bot made by one of that workspace's members: which workspace, who did it and when. It is also written in that workspace's audit trail", kept: "While the suspension lasts; the audit entry for 365 days", tables: ["bots_workspace_suspensions"] },
    ],
  },
  {
    title: "Email we send you",
    items: [
      { what: "Emails we sent (sign-in codes, invitations) and whether they were delivered", kept: "30 days", tables: ["notifications_notifications", "notifications_notification_attempts"] },
      { what: "Email preferences (the app sets none today)", kept: "While your account exists", tables: ["notifications_notification_preferences"] },
      { what: "Addresses that bounced or complained, so we stop sending to them", kept: "As long as needed to stop sending to them", tables: ["notifications_notification_suppressions"] },
    ],
  },
  {
    title: "Workspace activity log",
    items: [
      { what: "What happened in a workspace and who did it, recorded by an internal id, not your email", kept: "365 days", tables: ["events_audit_entries", "events_event_log"] },
    ],
  },
];
