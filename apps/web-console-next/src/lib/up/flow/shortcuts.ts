/**
 * Keyboard shortcuts (up-flow FL-8): one list of what each key does. The
 * list a person reads (`?`, and Settings → Keyboard shortcuts) and the keys
 * the app listens for are the same list, so they cannot disagree.
 *
 * Rules:
 * - A shortcut with no modifier (`/`, `?`) never fires while the focus is in
 *   a field, a text area or anything editable.
 * - The modifier is ⌘ on Apple keyboards and Ctrl elsewhere.
 * - Letters are matched by the key's place on the keyboard (`event.code`),
 *   because holding Alt changes the character a letter key types.
 * - Nothing a browser keeps for itself (Ctrl N, Ctrl T, Ctrl W) is used.
 */
import { FLOW_STRINGS } from "./strings";

export type ShortcutId =
  | "search"
  | "searchInChat"
  | "newChat"
  | "nextChat"
  | "previousChat"
  | "muteChat"
  | "archiveChat"
  | "editLast"
  | "showShortcuts"
  | "close";

/** One way to press a shortcut. */
export interface KeyCombo {
  /** `event.code` for a letter ("KeyK"), otherwise `event.key` ("/", "?", "ArrowUp", "Escape"). */
  key: string;
  /** ⌘ on Apple keyboards, Ctrl elsewhere. */
  mod?: boolean;
  shift?: boolean;
  alt?: boolean;
}

export interface Shortcut {
  id: ShortcutId;
  combos: readonly KeyCombo[];
  label: string;
  /** Only when the focus is in the message box and it is empty. */
  inEmptyComposer?: boolean;
}

export const SHORTCUTS: readonly Shortcut[] = [
  { id: "search", combos: [{ key: "KeyK", mod: true }, { key: "/" }], label: FLOW_STRINGS.shortcutSearch },
  { id: "searchInChat", combos: [{ key: "KeyF", mod: true, shift: true }], label: FLOW_STRINGS.shortcutSearchInChat },
  { id: "newChat", combos: [{ key: "KeyN", mod: true, alt: true }], label: FLOW_STRINGS.shortcutNewChat },
  { id: "nextChat", combos: [{ key: "ArrowDown", alt: true }], label: FLOW_STRINGS.shortcutNextChat },
  { id: "previousChat", combos: [{ key: "ArrowUp", alt: true }], label: FLOW_STRINGS.shortcutPreviousChat },
  { id: "muteChat", combos: [{ key: "KeyM", mod: true, shift: true }], label: FLOW_STRINGS.shortcutMute },
  { id: "archiveChat", combos: [{ key: "KeyE", mod: true, shift: true }], label: FLOW_STRINGS.shortcutArchive },
  { id: "editLast", combos: [{ key: "ArrowUp" }], label: FLOW_STRINGS.shortcutEditLast, inEmptyComposer: true },
  { id: "showShortcuts", combos: [{ key: "?" }], label: FLOW_STRINGS.shortcutShow },
  { id: "close", combos: [{ key: "Escape" }], label: FLOW_STRINGS.shortcutClose },
];

/** The part of a keyboard event the match needs. */
export interface KeyPress {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
  isComposing?: boolean;
}

export interface KeyContext {
  /** An Apple keyboard: the modifier is ⌘. */
  apple: boolean;
  /** The focus is somewhere text is typed. */
  editable: boolean;
  /** The focus is in the message box, and it is empty. */
  emptyComposer: boolean;
  /** The focus is somewhere text is typed, and there is text in it. */
  typing: boolean;
}

const isLetter = (key: string) => key.startsWith("Key");

function comboMatches(combo: KeyCombo, press: KeyPress, apple: boolean): boolean {
  const pressed = isLetter(combo.key) ? press.code : press.key;
  if (pressed !== combo.key) return false;
  const mod = apple ? press.metaKey : press.ctrlKey;
  const otherMod = apple ? press.ctrlKey : press.metaKey;
  if (otherMod || mod !== Boolean(combo.mod)) return false;
  if (press.altKey !== Boolean(combo.alt)) return false;
  // "?" is typed with Shift on most keyboards and without on some: the character decides.
  if (combo.key !== "?" && press.shiftKey !== Boolean(combo.shift)) return false;
  return true;
}

/** Shortcuts that act again while the key is held down; the others act once per press. */
export const REPEATING: ReadonlySet<ShortcutId> = new Set(["nextChat", "previousChat"]);

/** The shortcut a key press asks for, or null. */
export function matchShortcut(press: KeyPress, context: KeyContext): ShortcutId | null {
  if (press.isComposing) return null;
  for (const shortcut of SHORTCUTS) {
    for (const combo of shortcut.combos) {
      if (!comboMatches(combo, press, context.apple)) continue;
      if (shortcut.inEmptyComposer) {
        if (!context.emptyComposer) continue;
        return shortcut.id;
      }
      const bare = !combo.mod && !combo.alt;
      // A key with no modifier belongs to the field the focus is in. Escape is the exception: it closes.
      if (bare && combo.key !== "Escape" && context.editable) continue;
      // Alt with an arrow moves the caret through text on some systems: not while there is text to move through.
      if (combo.alt && !combo.mod && context.typing) continue;
      return shortcut.id;
    }
  }
  return null;
}

const KEY_NAMES: Record<string, string> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  Escape: "Esc",
};

/** The keys of one combination as a person reads them: ["⌘", "Shift", "F"] or ["Ctrl", "Shift", "F"]. */
export function comboKeys(combo: KeyCombo, apple: boolean): string[] {
  const keys: string[] = [];
  if (combo.mod) keys.push(apple ? "⌘" : "Ctrl");
  if (combo.alt) keys.push(apple ? "⌥" : "Alt");
  if (combo.shift) keys.push(apple ? "⇧" : "Shift");
  keys.push(isLetter(combo.key) ? combo.key.slice(3) : (KEY_NAMES[combo.key] ?? combo.key));
  return keys;
}

/** The same, as text for a screen reader or a tooltip: "Ctrl+Shift+F". */
export function comboText(combo: KeyCombo, apple: boolean): string {
  return comboKeys(combo, apple).join("+");
}

/** Whether this is an Apple keyboard, from what the browser says of itself. */
export function isAppleKeyboard(nav: { platform?: string; userAgent?: string } | undefined = globalThis.navigator): boolean {
  const text = `${nav?.platform ?? ""} ${nav?.userAgent ?? ""}`;
  return /Mac|iPhone|iPad|iPod/i.test(text);
}

// -- who answers a shortcut ---------------------------------------------------

type Handler = () => boolean | void;
const handlers = new Map<ShortcutId, Handler[]>();

/**
 * Answer a shortcut while something is on screen. The newest answer is asked
 * first; a handler that returns false passes it on. Returns the way to stop.
 */
export function onShortcut(id: ShortcutId, handler: Handler): () => void {
  const list = handlers.get(id) ?? [];
  list.push(handler);
  handlers.set(id, list);
  return () => {
    const current = handlers.get(id) ?? [];
    const at = current.lastIndexOf(handler);
    if (at >= 0) current.splice(at, 1);
  };
}

/** Run a shortcut. True when something answered it. */
export function runShortcut(id: ShortcutId): boolean {
  const list = handlers.get(id) ?? [];
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i]!() !== false) return true;
  }
  return false;
}
