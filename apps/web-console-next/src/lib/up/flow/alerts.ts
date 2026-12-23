/**
 * A sound and a vibration for a new message (up-flow FL-7).
 *
 * For a message that arrives in a chat the member is not looking at, while
 * the app is in front. Not for a muted chat unless it mentions the member,
 * not for one's own message from
 * another device (that never counts as unread), and not for the chat that is
 * open (it is read as it arrives). When the app is not in front, the
 * notification the system shows is the signal, not this.
 *
 * What "arrived" means here is a chat's unread count going up, which is the
 * one thing that happens exactly when a message for the member arrives:
 * edits, reactions, receipts and deletions do not move it.
 *
 * The sound is made in the page (two short tones), so there is no file to
 * fetch and nothing to play from the network. The two switches live on the
 * device, per member, both on until turned off.
 */
import type { ConversationRecord } from "../message-store";
import { upPlatform } from "../platform";
import { chatMuted } from "./chat-actions";

type Watched = Pick<ConversationRecord, "id" | "unread" | "mutedUntil" | "mentioned">;

/** What is remembered of a chat between two states: its unread count, and whether a mention was waiting in it. */
export interface Seen {
  unread: number;
  mentioned: boolean;
}

/** Each chat as it is now, to compare the next state with. */
export function unreadSnapshot(conversations: readonly Watched[]): Map<string, Seen> {
  return new Map(conversations.map((conversation) => [conversation.id, { unread: conversation.unread, mentioned: Boolean(conversation.mentioned) }]));
}

/**
 * Whether what changed between two states deserves an alert: some chat has
 * more unread messages than before, and either it is not muted, or it is
 * muted and the member has just been mentioned in it (up-actions AC-6: the
 * chat's mention mark went on with this change). The chat on screen never
 * does: the messenger does not count what arrives in it as unread.
 * `before` null is the first state seen (the app just opened): never an alert.
 */
export function arrivedElsewhere(
  before: ReadonlyMap<string, Seen> | null,
  conversations: readonly Watched[],
  now: number = Date.now(),
): boolean {
  if (!before) return false;
  for (const conversation of conversations) {
    const was = before.get(conversation.id);
    if (conversation.unread <= (was?.unread ?? 0)) continue;
    if (chatMuted(conversation, now) && !(conversation.mentioned && !was?.mentioned)) continue;
    return true;
  }
  return false;
}

/** No more than one alert in this long: a backlog arriving at once is one sound. */
export const ALERT_GAP_MS = 3000;

export function alertDue(lastAt: number | null, now: number): boolean {
  return lastAt === null || now - lastAt >= ALERT_GAP_MS;
}

// -- the two switches ---------------------------------------------------------

export type AlertKind = "sound" | "vibration";

interface PrefStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const prefKey = (kind: AlertKind, userId: string) => `up.alerts.${kind}.${userId}`;

function prefStore(): PrefStore | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** On unless the member turned it off on this device. */
export function readAlertPref(kind: AlertKind, userId: string, store: PrefStore | null = prefStore()): boolean {
  try {
    return store?.getItem(prefKey(kind, userId)) !== "off";
  } catch {
    return true;
  }
}

export function writeAlertPref(kind: AlertKind, userId: string, on: boolean, store: PrefStore | null = prefStore()): void {
  try {
    store?.setItem(prefKey(kind, userId), on ? "on" : "off");
  } catch {
    /* kept for this visit only */
  }
}

// -- making them --------------------------------------------------------------

interface ToneContext {
  readonly currentTime: number;
  readonly state: string;
  readonly destination: unknown;
  resume(): Promise<void>;
  createOscillator(): {
    type: string;
    frequency: { setValueAtTime(value: number, at: number): void };
    connect(node: unknown): void;
    start(at: number): void;
    stop(at: number): void;
  };
  createGain(): {
    gain: { setValueAtTime(value: number, at: number): void; linearRampToValueAtTime(value: number, at: number): void };
    connect(node: unknown): void;
  };
}

/** The two tones of the sound: [frequency in Hz, start in seconds, length in seconds]. */
export const CHIME: readonly (readonly [number, number, number])[] = [
  [880, 0, 0.09],
  [1174.66, 0.1, 0.14],
];

let shared: ToneContext | null = null;

function toneContext(): ToneContext | null {
  if (shared) return shared;
  const scope = globalThis as unknown as { AudioContext?: new () => ToneContext; webkitAudioContext?: new () => ToneContext };
  const Ctor = scope.AudioContext ?? scope.webkitAudioContext;
  if (!Ctor) return null;
  try {
    shared = new Ctor();
  } catch {
    shared = null;
  }
  return shared;
}

/**
 * Play the sound. Quietly does nothing where the browser has no audio, or
 * will not play before the member has touched the page. Returns whether the
 * tones were scheduled.
 */
export async function playChime(context: ToneContext | null = toneContext()): Promise<boolean> {
  if (!context) return false;
  try {
    if (context.state === "suspended") await context.resume();
    if (context.state !== "running") return false;
    const start = context.currentTime + 0.01;
    for (const [frequency, at, length] of CHIME) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(frequency, start + at);
      // A soft edge at both ends, so it does not click.
      gain.gain.setValueAtTime(0, start + at);
      gain.gain.linearRampToValueAtTime(0.18, start + at + 0.015);
      gain.gain.linearRampToValueAtTime(0, start + at + length);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(start + at);
      oscillator.stop(start + at + length + 0.02);
    }
    return true;
  } catch {
    return false;
  }
}

/** A short vibration: the phone's own haptics in the native apps, the browser's where it has one. */
export function vibrate(): void {
  try {
    if (upPlatform() !== "web") {
      void import("@capacitor/haptics")
        .then(({ Haptics, NotificationType }) => Haptics.notification({ type: NotificationType.Success }))
        .catch(() => undefined);
      return;
    }
    (globalThis.navigator as { vibrate?: (pattern: number | number[]) => boolean } | undefined)?.vibrate?.(120);
  } catch {
    /* no vibration on this device */
  }
}
