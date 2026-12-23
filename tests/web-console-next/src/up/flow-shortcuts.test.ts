// up-flow FL-8: keyboard shortcuts. One registry is both what the app
// listens for and what the list shows.
import {
  REPEATING,
  SHORTCUTS,
  comboKeys,
  comboText,
  isAppleKeyboard,
  matchShortcut,
  onShortcut,
  runShortcut,
  type KeyContext,
  type KeyPress,
} from "@web-console-next/lib/up/flow/shortcuts";
import { SETTINGS_SECTIONS } from "@web-console-next/lib/up/routes";

const press = (key: string, code: string, mods: Partial<KeyPress> = {}): KeyPress => ({
  key,
  code,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

const NOWHERE: KeyContext = { apple: false, editable: false, emptyComposer: false, typing: false };
const IN_FIELD: KeyContext = { apple: false, editable: true, emptyComposer: false, typing: true };
const EMPTY_FIELD: KeyContext = { apple: false, editable: true, emptyComposer: false, typing: false };
const EMPTY_COMPOSER: KeyContext = { apple: false, editable: true, emptyComposer: true, typing: false };
const MAC: KeyContext = { ...NOWHERE, apple: true };

describe("FL-8 the keys", () => {
  it("each shortcut of the design answers to its keys, with Ctrl on a PC", () => {
    expect(matchShortcut(press("k", "KeyK", { ctrlKey: true }), NOWHERE)).toBe("search");
    expect(matchShortcut(press("/", "Slash"), NOWHERE)).toBe("search");
    expect(matchShortcut(press("F", "KeyF", { ctrlKey: true, shiftKey: true }), NOWHERE)).toBe("searchInChat");
    expect(matchShortcut(press("n", "KeyN", { ctrlKey: true, altKey: true }), NOWHERE)).toBe("newChat");
    expect(matchShortcut(press("ArrowDown", "ArrowDown", { altKey: true }), NOWHERE)).toBe("nextChat");
    expect(matchShortcut(press("ArrowUp", "ArrowUp", { altKey: true }), NOWHERE)).toBe("previousChat");
    expect(matchShortcut(press("M", "KeyM", { ctrlKey: true, shiftKey: true }), NOWHERE)).toBe("muteChat");
    expect(matchShortcut(press("E", "KeyE", { ctrlKey: true, shiftKey: true }), NOWHERE)).toBe("archiveChat");
    expect(matchShortcut(press("?", "Slash", { shiftKey: true }), NOWHERE)).toBe("showShortcuts");
    expect(matchShortcut(press("Escape", "Escape"), NOWHERE)).toBe("close");
  });

  it("with ⌘ on an Apple keyboard, and Ctrl there is not the modifier", () => {
    expect(matchShortcut(press("k", "KeyK", { metaKey: true }), MAC)).toBe("search");
    expect(matchShortcut(press("k", "KeyK", { ctrlKey: true }), MAC)).toBeNull();
    expect(matchShortcut(press("k", "KeyK", { metaKey: true }), NOWHERE)).toBeNull();
    expect(matchShortcut(press("m", "KeyM", { metaKey: true, shiftKey: true }), MAC)).toBe("muteChat");
    // ⌥ changes the character a letter types on a Mac; the key's place decides.
    expect(matchShortcut(press("˜", "KeyN", { metaKey: true, altKey: true }), MAC)).toBe("newChat");
    expect(matchShortcut(press("ArrowDown", "ArrowDown", { altKey: true }), MAC)).toBe("nextChat");
  });

  it("a key with no modifier never fires while the focus is where text is typed", () => {
    for (const where of [IN_FIELD, EMPTY_FIELD, EMPTY_COMPOSER]) {
      expect(matchShortcut(press("/", "Slash"), where)).toBeNull();
      expect(matchShortcut(press("?", "Slash", { shiftKey: true }), where)).toBeNull();
    }
    // With a modifier it still does, and Escape always closes.
    expect(matchShortcut(press("k", "KeyK", { ctrlKey: true }), IN_FIELD)).toBe("search");
    expect(matchShortcut(press("F", "KeyF", { ctrlKey: true, shiftKey: true }), IN_FIELD)).toBe("searchInChat");
    expect(matchShortcut(press("Escape", "Escape"), IN_FIELD)).toBe("close");
  });

  it("↑ edits the last message only in the message box, and only when it is empty", () => {
    expect(matchShortcut(press("ArrowUp", "ArrowUp"), EMPTY_COMPOSER)).toBe("editLast");
    expect(matchShortcut(press("ArrowUp", "ArrowUp"), NOWHERE)).toBeNull();
    expect(matchShortcut(press("ArrowUp", "ArrowUp"), EMPTY_FIELD)).toBeNull();
    expect(matchShortcut(press("ArrowUp", "ArrowUp"), IN_FIELD)).toBeNull();
    expect(matchShortcut(press("ArrowUp", "ArrowUp", { shiftKey: true }), EMPTY_COMPOSER)).toBeNull();
  });

  it("Alt with an arrow is left to the text while there is text under the caret", () => {
    expect(matchShortcut(press("ArrowDown", "ArrowDown", { altKey: true }), IN_FIELD)).toBeNull();
    expect(matchShortcut(press("ArrowDown", "ArrowDown", { altKey: true }), EMPTY_COMPOSER)).toBe("nextChat");
    expect(matchShortcut(press("ArrowUp", "ArrowUp", { altKey: true }), EMPTY_COMPOSER)).toBe("previousChat");
  });

  it("a different set of modifiers is a different key: nothing fires by accident", () => {
    expect(matchShortcut(press("k", "KeyK"), NOWHERE)).toBeNull();
    expect(matchShortcut(press("K", "KeyK", { ctrlKey: true, shiftKey: true }), NOWHERE)).toBeNull();
    expect(matchShortcut(press("k", "KeyK", { ctrlKey: true, altKey: true }), NOWHERE)).toBeNull();
    expect(matchShortcut(press("k", "KeyK", { ctrlKey: true, metaKey: true }), NOWHERE)).toBeNull();
    expect(matchShortcut(press("f", "KeyF", { ctrlKey: true }), NOWHERE)).toBeNull();
    expect(matchShortcut(press("m", "KeyM", { ctrlKey: true }), NOWHERE)).toBeNull();
    expect(matchShortcut(press("/", "Slash", { ctrlKey: true }), NOWHERE)).toBeNull();
    expect(matchShortcut(press("ArrowDown", "ArrowDown"), NOWHERE)).toBeNull();
  });

  it("nothing fires in the middle of composing a character (an input method)", () => {
    expect(matchShortcut({ ...press("/", "Slash"), isComposing: true }, NOWHERE)).toBeNull();
    expect(matchShortcut({ ...press("k", "KeyK", { ctrlKey: true }), isComposing: true }, NOWHERE)).toBeNull();
  });

  it("uses nothing a browser keeps for itself", () => {
    const reserved = new Set(["KeyN", "KeyT", "KeyW", "KeyR", "KeyL", "KeyP", "KeyS", "KeyF", "KeyH", "KeyJ", "KeyD"]);
    for (const shortcut of SHORTCUTS) {
      for (const combo of shortcut.combos) {
        // Ctrl/⌘ with one of these letters and nothing else is the browser's own.
        if (combo.mod && !combo.shift && !combo.alt) expect(reserved.has(combo.key)).toBe(false);
      }
    }
  });

  it("no two shortcuts share a combination", () => {
    const seen = new Set<string>();
    for (const shortcut of SHORTCUTS) {
      for (const combo of shortcut.combos) {
        // ↑ in an empty message box and Alt ↑ differ by Alt; the text form tells them apart.
        const text = comboText(combo, false);
        expect(seen.has(text)).toBe(false);
        seen.add(text);
      }
    }
  });

  it("only moving between chats repeats while the key is held", () => {
    expect([...REPEATING].sort()).toEqual(["nextChat", "previousChat"]);
  });
});

describe("FL-8 the list a person reads", () => {
  it("is the same registry: every shortcut has a label and its keys", () => {
    expect(SHORTCUTS.map((shortcut) => shortcut.id)).toEqual([
      "search",
      "searchInChat",
      "newChat",
      "nextChat",
      "previousChat",
      "muteChat",
      "archiveChat",
      "editLast",
      "showShortcuts",
      "close",
    ]);
    for (const shortcut of SHORTCUTS) {
      expect(shortcut.label.length).toBeGreaterThan(3);
      expect(shortcut.combos.length).toBeGreaterThan(0);
      // What is shown is what is listened for.
      for (const combo of shortcut.combos) {
        const shown = comboKeys(combo, false);
        const key = combo.key.startsWith("Key") ? combo.key.slice(3).toLowerCase() : combo.key;
        const context = shortcut.inEmptyComposer ? EMPTY_COMPOSER : NOWHERE;
        expect(matchShortcut(press(key, combo.key, { ctrlKey: shown.includes("Ctrl"), altKey: shown.includes("Alt"), shiftKey: shown.includes("Shift") }), context)).toBe(
          shortcut.id,
        );
      }
    }
  });

  it("shows ⌘ ⌥ ⇧ on an Apple keyboard and Ctrl Alt Shift elsewhere", () => {
    const search = SHORTCUTS.find((shortcut) => shortcut.id === "search")!;
    expect(search.combos.map((combo) => comboKeys(combo, false))).toEqual([["Ctrl", "K"], ["/"]]);
    expect(search.combos.map((combo) => comboKeys(combo, true))).toEqual([["⌘", "K"], ["/"]]);
    const inChat = SHORTCUTS.find((shortcut) => shortcut.id === "searchInChat")!.combos[0]!;
    expect(comboKeys(inChat, false)).toEqual(["Ctrl", "Shift", "F"]);
    expect(comboKeys(inChat, true)).toEqual(["⌘", "⇧", "F"]);
    const newChat = SHORTCUTS.find((shortcut) => shortcut.id === "newChat")!.combos[0]!;
    expect(comboText(newChat, false)).toBe("Ctrl+Alt+N");
    expect(comboText(newChat, true)).toBe("⌘+⌥+N");
    expect(comboKeys(SHORTCUTS.find((shortcut) => shortcut.id === "nextChat")!.combos[0]!, false)).toEqual(["Alt", "↓"]);
    expect(comboKeys(SHORTCUTS.find((shortcut) => shortcut.id === "close")!.combos[0]!, false)).toEqual(["Esc"]);
  });

  it("knows an Apple keyboard from what the browser says", () => {
    expect(isAppleKeyboard({ platform: "MacIntel", userAgent: "" })).toBe(true);
    expect(isAppleKeyboard({ platform: "", userAgent: "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)" })).toBe(true);
    expect(isAppleKeyboard({ platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" })).toBe(false);
    expect(isAppleKeyboard({ platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux x86_64)" })).toBe(false);
    expect(isAppleKeyboard(undefined)).toBe(false);
  });

  it("has its page in Settings", () => {
    expect(SETTINGS_SECTIONS.find((section) => section.id === "shortcuts")?.label).toBe("Keyboard shortcuts");
  });
});

describe("FL-8 who answers a shortcut", () => {
  it("nobody: the key is left to the browser", () => {
    expect(runShortcut("newChat")).toBe(false);
  });

  it("the screen that is showing; the newest first; and it stops answering when it goes", () => {
    const calls: string[] = [];
    const offList = onShortcut("search", () => void calls.push("list"));
    expect(runShortcut("search")).toBe(true);
    const offDialog = onShortcut("search", () => void calls.push("dialog"));
    expect(runShortcut("search")).toBe(true);
    offDialog();
    expect(runShortcut("search")).toBe(true);
    offList();
    expect(runShortcut("search")).toBe(false);
    expect(calls).toEqual(["list", "dialog", "list"]);
  });

  it("a handler that has nothing to act on passes it on", () => {
    const calls: string[] = [];
    const offHost = onShortcut("muteChat", () => void calls.push("host"));
    const offChat = onShortcut("muteChat", () => false);
    expect(runShortcut("muteChat")).toBe(true);
    offChat();
    const offOnly = onShortcut("archiveChat", () => false);
    expect(runShortcut("archiveChat")).toBe(false);
    offHost();
    offOnly();
    expect(calls).toEqual(["host"]);
  });
});
