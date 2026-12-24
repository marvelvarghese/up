import { readFileSync } from "node:fs";
import path from "node:path";
import { formatMessage, isRightToLeft, messageNames, parseMessage, pickLanguage, splitMarkup } from "@saas/contracts/i18n";
import { textDirection } from "@web-console-next/lib/i18n/direction";
import { attachmentLabel } from "@web-console-next/lib/up/attachments";
import { attachmentText, disappearingNotice, lastWords, quoteText, wordedLast } from "@web-console-next/lib/up/last-words";
import { previewOf, type LastMessage, type StoredMessage } from "@web-console-next/lib/up/message-store";
import { hardCodedIn, hardCodedUnder, sourcesUnder, valuesGiven } from "./hard-coded-strings";

/** up-reach RC-1: every word a person reads comes from a catalogue. */

const APPS = path.resolve(process.cwd(), "../../apps");

/** Where every word is in the catalogue. */
const CONVERTED = [
  "web-console-next/src/components/up",
  "web-console-next/src/components/auth",
  "web-console-next/src/components/legal/landing.tsx",
  "web-console-next/src/components/ui",
  "web-console-next/src/lib/up",
  "web-console-next/src/lib/auth",
  "web-console-next/src/app/(up)",
  "web-console-next/src/app/auth",
  "web-console-next/src/app/b",
  "web-console-next/src/app/join",
  "web-console-next/src/app/login",
  "web-console-next/src/app/onboarding",
  "web-console-next/src/app/error.tsx",
  "web-console-next/src/app/global-error.tsx",
  "web-console-next/src/app/not-found.tsx",
  "web-console-next/src/app/page.tsx",
  "web-console-next/mobile/app.tsx",
  "web-console-next/mobile/router.tsx",
  "bot-studio/src",
  "notifications-worker/src/templates",
];

/** Strings in those places that are not the app's words, each with why. Add one only for a string nobody is shown as it is. */
const NOT_WORDS: readonly { file: RegExp; text: RegExp; why: string }[] = [
  { file: /\.tsx$/, text: /^Up$/, why: "the product's name" },
  { file: /lib\/up\/attachments\.ts$/, text: /^(📷|🎥|🎤) /u, why: "the label on the wire, one fixed text; attachmentText is what is shown" },
  { file: /lib\/up\/(media\/pending-uploads|media\/kept-media|message-backend)\.ts$/, text: /^IndexedDB /, why: "an internal failure, caught and worded where it is shown" },
  { file: /lib\/up\/device-(session|link)\.ts$/, text: /^(The crypto store|Invalid wrapped)/, why: "an internal failure" },
  { file: /lib\/up\/build-check\.ts$/, text: /^The published list/, why: "an internal failure" },
  { file: /lib\/up\/(flow\/search|mesh\/mesh-api)\.ts$/, text: /^(The search was replaced|The device list changed|Carried over the mesh)/, why: "tells the code why, never drawn" },
  { file: /lib\/up\/build-info\.ts$/, text: /^GNU Affero/, why: "a licence's name" },
  { file: /lib\/up\/device-name\.ts$/, text: /^Samsung Internet$/, why: "a browser's name" },
  { file: /attachments\.tsx$/, text: /^400px 0px$/, why: "a margin" },
  { file: /bot-conversation\.tsx$/, text: /^Reported from the messenger/, why: "a record for Up's team, in one language" },
  { file: /(settings|transfer-settings)\.tsx$/, text: /^(XXXX-XXXX|UPMOVE:…)$/, why: "the shape of a code" },
  { file: /media\/emoji-data\.ts$/, text: /./, why: "Unicode's own names, which the emoji search looks in" },
  { file: /not-found\.tsx$/, text: /^404 · not_found$/, why: "a code" },
];

/** Each catalogue, and the sources that take their words from it. */
const CATALOGUES = [
  { file: "web-console-next/src/lib/i18n/catalogues/en.json", sources: ["web-console-next/src", "web-console-next/mobile"] },
  { file: "bot-studio/src/catalogues/en.json", sources: ["bot-studio/src"] },
  { file: "notifications-worker/src/templates/catalogues/en.json", sources: ["notifications-worker/src/templates"] },
];

describe("no hard-coded words", () => {
  it("finds none where the words are in the catalogue", () => {
    const left = hardCodedUnder(APPS, CONVERTED).filter((s) => !NOT_WORDS.some((n) => n.file.test(s.file) && n.text.test(s.text)));
    expect(left.map((s) => `${s.file}:${s.line} ${s.text}`)).toEqual([]);
  });

  it("sees the words it is there to see, and not what only looks like them", () => {
    const seen = (source: string) => hardCodedIn("x.tsx", source).map((s) => s.text);
    expect(seen(`const a = <p>Hello there</p>;`)).toEqual(["Hello there"]);
    expect(seen(`const a = <p>{busy ? "Sending" : t("x")}</p>;`)).toEqual(["Sending"]);
    expect(seen(`const a = <button aria-label="Close" className="px-2 py-1" />;`)).toEqual(["Close"]);
    expect(seen("const a = <i title={`Remove ${name}`} />;")).toEqual(["Remove …"]);
    expect(seen(`throw new Error("That did not work.");`)).toEqual(["That did not work."]);
    expect(seen(`toast({ title: "Could not save" });`)).toEqual(["Could not save"]);
    expect(seen(`const kind = () => { return "your fingerprint"; };`)).toEqual(["your fingerprint"]);
    expect(seen(`const a = <p className={cn("flex", on && "font-medium")} data-testid="Some thing">{t("chat.title")}</p>;`)).toEqual([]);
    expect(seen(`if (event.key === "Enter") throw new WireError("bad body");`)).toEqual([]);
  });
});

describe.each(CATALOGUES)("the catalogue $file", ({ file, sources }) => {
  const catalogue = JSON.parse(readFileSync(path.join(APPS, file), "utf8")) as Record<string, string>;

  it("has only sentences that can be worded", () => {
    for (const sentence of Object.values(catalogue)) {
      expect(sentence.trim()).toBe(sentence);
      expect(sentence).not.toBe("");
      for (const piece of splitMarkup(sentence)) parseMessage(piece.text);
    }
  });

  it("is given exactly the values each sentence takes", () => {
    const wrong = sources
      .flatMap((place) => sourcesUnder(path.join(APPS, place)))
      .flatMap((source) => valuesGiven(readFileSync(source, "utf8")))
      .filter(({ key, names, more }) => {
        const wants = [...new Set(splitMarkup(catalogue[key] ?? "").flatMap((piece) => messageNames(piece.text)))].sort();
        if (names !== null && more) return names.some((name) => !wants.includes(name));
        return names !== null && JSON.stringify(names) !== JSON.stringify(wants);
      });
    expect(wrong).toEqual([]);
  });

  it("has no sentence that nothing shows", () => {
    const code = sources.flatMap((place) => sourcesUnder(path.join(APPS, place))).map((source) => readFileSync(source, "utf8")).join("\n");
    expect(Object.keys(catalogue).filter((key) => !code.includes(`"${key}"`))).toEqual([]);
  });
});

describe("wording a sentence", () => {
  it("puts values in, and writes numbers the language's way", () => {
    expect(formatMessage("en", "Remove {name}?", { name: "Asha" })).toBe("Remove Asha?");
    expect(formatMessage("en", "{n} files", { n: 12_345 })).toBe("12,345 files");
    expect(formatMessage("es", "{n} archivos", { n: 12_345 })).toBe("12.345 archivos");
    expect(formatMessage("en", "Don't, {name}", {})).toBe("Don't, {name}");
  });

  it("chooses by the language's plural rules, and by a word", () => {
    const members = "{count, plural, =0 {nobody} one {# member of {group}} other {# members of {group}}}";
    expect([0, 1, 2].map((count) => formatMessage("en", members, { count, group: "Harbour" }))).toEqual(["nobody", "1 member of Harbour", "2 members of Harbour"]);
    const arabic = "{n, plural, zero {z} one {o} two {t} few {f} many {m} other {x}}";
    expect([0, 1, 2, 5, 11, 100].map((n) => formatMessage("ar", arabic, { n })).join("")).toBe("zotfmx");
    expect(formatMessage("en", "the {device, select, camera {camera} other {microphone}}", { device: "camera" })).toBe("the camera");
    expect(messageNames(members)).toEqual(["count", "group"]);
  });

  it("says where a sentence is not well formed", () => {
    for (const bad of ["{name", "a } b", "{n, plural, one {x}}", "{n, date, short}"]) expect(() => parseMessage(bad)).toThrow();
  });

  it("reads markup from the sentence and never from a value", () => {
    expect(splitMarkup("Invited <b>{to}</b>. Done")).toEqual([
      { tag: null, text: "Invited " },
      { tag: "b", text: "{to}" },
      { tag: null, text: ". Done" },
    ]);
    expect(formatMessage("en", splitMarkup("<b>{to}</b>")[0]!.text, { to: "<i>x</i>" })).toBe("<i>x</i>");
  });
});

describe("notices and previews are worded when they are drawn", () => {
  const base: StoredMessage = { id: "m", conversationId: "c", sortAt: "2026-01-02T10:00:00Z", sentAt: "2026-01-02T10:00:00Z", kind: "text", senderUserId: "usr_asha", mine: false };
  const last = (message: StoredMessage): LastMessage => ({ id: message.id, kind: message.kind, preview: "as it was", mine: message.mine, senderUserId: message.senderUserId, at: message.sentAt, ...lastWords(message) });
  const nameOf = () => "Asha Rao";

  it("the disappearing timer: from what was set, with the name of now", () => {
    const on: StoredMessage = { ...base, kind: "disappearing_event", disappearingSeconds: 86_400 };
    expect(disappearingNotice(on, nameOf)).toBe("Asha Rao turned on disappearing messages (24 hours)");
    expect(disappearingNotice({ ...on, disappearingSeconds: 0, mine: true }, nameOf)).toBe("You turned off disappearing messages");
    expect(previewOf(wordedLast(last(on))!, nameOf)).toBe("Asha Rao turned on disappearing messages (24 hours)");
  });

  it("a notice stored before keeps its sentence, and a row stored before its preview", () => {
    expect(disappearingNotice({ ...base, body: "Ben turned off disappearing messages" }, nameOf)).toBe("Ben turned off disappearing messages");
    expect(wordedLast({ id: "m", kind: "group_event", preview: "Ben left the group", mine: false, at: base.sentAt })).toBeNull();
  });

  it("a group notice and an attachment in the chat list", () => {
    const left: StoredMessage = { ...base, kind: "group_event", groupEvent: { type: "member_left" } };
    expect(previewOf(wordedLast(last(left))!, nameOf)).toBe("Asha Rao left the group");
    const photo = { ...base, body: "📷 Photo", attachment: { kind: "image" } } as StoredMessage;
    expect(previewOf(wordedLast(last(photo))!, nameOf)).toBe("📷 Photo");
    expect(wordedLast(last({ ...base, body: "hello" }))).toBeNull();
  });

  it("an attachment's label on the wire is one fixed text, and what is shown is not it", () => {
    const voice = { kind: "voice", durationMs: 30_000 } as const;
    expect(attachmentLabel(voice)).toBe("🎤 Voice message (0:30)");
    expect(attachmentText(voice)).toBe("🎤 Voice message (0:30)");
    expect(quoteText("🎤 Voice message (0:30)")).toBe("🎤 Voice message (0:30)");
    expect(quoteText("📷 Photo of the quay")).toBe("📷 Photo of the quay");
  });
});

/** up-reach RC-2: the other languages say all that English says. */
const LANGUAGES_BESIDE_ENGLISH = ["ar", "es", "hi", "ml"];

describe.each(["web-console-next/src/lib/i18n/catalogues", "bot-studio/src/catalogues"])("the languages in %s", (folder) => {
  const read = (language: string) => JSON.parse(readFileSync(path.join(APPS, folder, `${language}.json`), "utf8")) as Record<string, string>;
  const en = read("en");
  const pieces = (sentence: string) => splitMarkup(sentence);
  const names = (sentence: string) => [...new Set(pieces(sentence).flatMap((piece) => messageNames(piece.text)))].sort();
  const tags = (sentence: string) => pieces(sentence).flatMap((piece) => piece.tag ?? []).sort();

  it.each(LANGUAGES_BESIDE_ENGLISH)("%s has every sentence and no other", (language) => {
    expect(Object.keys(read(language)).sort()).toEqual(Object.keys(en).sort());
  });

  it.each(LANGUAGES_BESIDE_ENGLISH)("%s takes the same values and marks as many words", (language) => {
    const wrong = Object.entries(read(language)).filter(
      ([key, sentence]) =>
        sentence.trim() !== sentence ||
        sentence === "" ||
        JSON.stringify([names(sentence), tags(sentence)]) !== JSON.stringify([names(en[key] ?? ""), tags(en[key] ?? "")]),
    );
    expect(wrong).toEqual([]);
  });

  it.each(LANGUAGES_BESIDE_ENGLISH)("%s words every number its grammar tells apart", (language) => {
    // Spanish has a form for whole millions, which nothing here counts to; `other` serves.
    const forms = new Intl.PluralRules(language).resolvedOptions().pluralCategories.filter((form) => !(language === "es" && form === "many"));
    type Parts = ReturnType<typeof parseMessage>;
    const lacking = (parts: Parts): string[] =>
      parts.flatMap((part) =>
        part.type === "branch"
          ? [...(part.by === "plural" ? forms.filter((form) => !part.options.has(form)) : []), ...[...part.options.values()].flatMap(lacking)]
          : [],
      );
    const short = Object.entries(read(language)).filter(([, sentence]) => pieces(sentence).some((piece) => lacking(parseMessage(piece.text)).length > 0));
    expect(short.map(([key]) => key)).toEqual([]);
  });
});

describe("the language and its direction (RC-2, RC-3)", () => {
  it("takes the first of the device's languages that Up has", () => {
    const have = ["en", "hi", "ml", "es", "ar"] as const;
    expect(pickLanguage(have, ["es-MX", "en"], "en")).toBe("es");
    expect(pickLanguage(have, ["fr-FR", "ar-EG", "en"], "en")).toBe("ar");
    expect(pickLanguage(have, ["fr"], "en")).toBe("en");
  });

  it("knows which way a language and a text run", () => {
    expect(["ar", "ar-EG", "en", "hi"].map(isRightToLeft)).toEqual([true, true, false, false]);
    expect(textDirection("12: مرحبا Asha")).toBe("rtl");
    expect(textDirection("Asha مرحبا")).toBe("ltr");
    expect(textDirection("👍 12")).toBeNull();
  });

  it("keeps a value in its own order inside a right-to-left sentence, and only there", () => {
    expect(formatMessage("ar", "حظر {name}؟", { name: "Asha (2)" })).toBe("حظر \u2068Asha (2)\u2069؟");
    expect(formatMessage("es", "¿Bloquear a {name}?", { name: "Asha (2)" })).toBe("¿Bloquear a Asha (2)?");
  });

  it("lays out by start and end, not left and right", () => {
    // What is centred, or is a place on a picture, has the same sides in every language.
    const physical = /(?<![\w-])(?:-?(?:ml|mr|pl|pr|left|right)-(?=[\d[]|auto\b|px\b|full\b)|(?:rounded-(?:l|r|tl|tr|bl|br)|border-[lr]|text-(?:left|right))(?=[-"'`\s]))/;
    const allowed = /translate-x-|left-1\/2|cursor-n|pl-safe|pr-safe|textDir === "rtl"/;
    const found = CONVERTED.filter((place) => place.startsWith("web-console-next/src") && !place.includes("/lib/"))
      .flatMap((place) => sourcesUnder(path.join(APPS, place)))
      .flatMap((file) =>
        readFileSync(file, "utf8")
          .split("\n")
          .flatMap((line, i) => {
            const classes = /(?:className|cn\(|["'`][^"'`]*\b(?:flex|absolute|rounded|px|py|w|h)-[^"'`]*["'`])/.test(line);
            return classes && physical.test(line) && !allowed.test(line) && !/^\s*(\/\/|\*|\{\/\*)/.test(line) ? [`${path.relative(APPS, file)}:${i + 1} ${line.trim()}`] : [];
          }),
      );
    expect(found).toEqual([]);
  });
});
