/**
 * Catalogues of sentences, and how one is worded (up-reach RC-1). Shared by
 * the console, Bot Studio and the emails; each keeps its own catalogue, a
 * flat JSON object of whole sentences, and nothing is fetched at run time.
 *
 * A sentence is written in a small part of ICU MessageFormat:
 *   `Remove {name}?`                                        a value
 *   `{count, plural, one {# member} other {# members}}`     by the language's own plural rules
 *   `{who, select, admin {…} other {…}}`                    by a word
 * `#` is the plural's number, written the language's way; so is any value
 * that is a number. An apostrophe is an apostrophe: nothing is quoted.
 */

export type MessageValue = string | number;
export type MessageValues = Record<string, MessageValue>;

type Part =
  | { type: "text"; text: string }
  | { type: "value"; name: string }
  | { type: "number" }
  | { type: "branch"; by: "plural" | "select"; name: string; options: Map<string, Part[]> };

const parsed = new Map<string, Part[]>();

/** The parts of a sentence. Throws on one that is not well formed; a test reads every catalogue through this. */
export function parseMessage(message: string): Part[] {
  const known = parsed.get(message);
  if (known) return known;
  let at = 0;
  const fail = (why: string): never => {
    throw new Error(`${why} at ${at} in: ${message}`);
  };
  const word = (): string => {
    const match = /^\s*([^\s,{}]+)\s*/.exec(message.slice(at));
    if (!match) return fail("a word was expected");
    at += match[0].length;
    return match[1]!;
  };
  const sequence = (inPlural: boolean, nested: boolean): Part[] => {
    const parts: Part[] = [];
    let text = "";
    const flush = () => {
      if (text) parts.push({ type: "text", text });
      text = "";
    };
    while (at < message.length) {
      const char = message[at]!;
      if (char === "}") {
        if (!nested) fail("an unmatched }");
        break;
      }
      at += 1;
      if (char === "#" && inPlural) {
        flush();
        parts.push({ type: "number" });
      } else if (char === "{") {
        flush();
        parts.push(argument(inPlural));
      } else {
        text += char;
      }
    }
    flush();
    return parts;
  };
  const argument = (inPlural: boolean): Part => {
    const name = word();
    if (message[at] === "}") {
      at += 1;
      return { type: "value", name };
    }
    if (message[at] !== ",") fail("a , or } was expected");
    at += 1;
    const by = word();
    if (by !== "plural" && by !== "select") return fail("plural or select was expected");
    if (message[at] !== ",") fail("a , was expected");
    at += 1;
    const options = new Map<string, Part[]>();
    for (;;) {
      while (/\s/.test(message[at] ?? "")) at += 1;
      if (at >= message.length) fail("an unclosed {");
      if (message[at] === "}") break;
      const option = word();
      if (message[at] !== "{") fail("a { was expected");
      at += 1;
      options.set(option, sequence(by === "plural" || inPlural, true));
      if (message[at] !== "}") fail("an unclosed {");
      at += 1;
    }
    at += 1;
    if (!options.has("other")) fail("no other option");
    return { type: "branch", by, name, options };
  };
  const parts = sequence(false, false);
  parsed.set(message, parts);
  return parts;
}

/** The names a sentence takes, sorted: what a translation has to take too. */
export function messageNames(message: string): string[] {
  const names = new Set<string>();
  const visit = (parts: Part[]): void => {
    for (const part of parts) {
      if (part.type === "value") names.add(part.name);
      if (part.type === "branch") {
        names.add(part.name);
        for (const option of part.options.values()) visit(option);
      }
    }
  };
  visit(parseMessage(message));
  return [...names].sort();
}

const pluralRules = new Map<string, Intl.PluralRules>();
const numberFormats = new Map<string, Intl.NumberFormat>();

function pluralOf(locale: string, value: number): string {
  let rules = pluralRules.get(locale);
  if (!rules) pluralRules.set(locale, (rules = new Intl.PluralRules(locale)));
  return rules.select(value);
}

export function formatNumber(locale: string, value: number): string {
  let format = numberFormats.get(locale);
  if (!format) numberFormats.set(locale, (format = new Intl.NumberFormat(locale)));
  return format.format(value);
}

/** Whether a language is written from right to left. */
export function isRightToLeft(language: string): boolean {
  return /^(ar|dv|fa|he|ku|ps|sd|ug|ur|yi)(-|$)/.test(language);
}

/** The first of the reader's languages that there is a catalogue for: `es-MX` takes `es`. */
export function pickLanguage<L extends string>(supported: readonly L[], preferred: readonly string[], otherwise: L): L {
  for (const tag of preferred) {
    const base = tag.toLowerCase().split("-")[0];
    const match = supported.find((language) => language === base);
    if (match) return match;
  }
  return otherwise;
}

/**
 * A value inside a right-to-left sentence, kept apart from it: "Asha (2)" or
 * a number with a plus keeps its own order and does not pull the words around
 * it out of theirs. The two marks (FSI and PDI) are not drawn.
 */
function isolate(locale: string, value: string): string {
  return isRightToLeft(locale) ? `\u2068${value}\u2069` : value;
}

/** Word a sentence. A value that was not given shows as its name in braces, so a mistake is seen and not silent. */
export function formatMessage(locale: string, message: string, values: MessageValues = {}): string {
  const render = (parts: Part[], count: number | null): string =>
    parts
      .map((part) => {
        if (part.type === "text") return part.text;
        if (part.type === "number") return count === null ? "#" : formatNumber(locale, count);
        const value = values[part.name];
        if (part.type === "value") {
          if (value === undefined) return `{${part.name}}`;
          return typeof value === "number" ? formatNumber(locale, value) : isolate(locale, value);
        }
        if (part.by === "select") return render(part.options.get(String(value)) ?? part.options.get("other")!, count);
        const n = Number(value);
        const option = part.options.get(`=${n}`) ?? part.options.get(pluralOf(locale, n)) ?? part.options.get("other")!;
        return render(option, n);
      })
      .join("");
  return render(parseMessage(message), null);
}

/**
 * A sentence cut at its marked-up words, `<b>…</b>`, each piece still to be
 * worded. Read from the catalogue's sentence, before any value is in it: a
 * person named "<b>" is written as they are.
 */
export function splitMarkup(message: string): { tag: string | null; text: string }[] {
  const out: { tag: string | null; text: string }[] = [];
  let at = 0;
  for (const match of message.matchAll(/<(\w+)>(.*?)<\/\1>/g)) {
    if (match.index > at) out.push({ tag: null, text: message.slice(at, match.index) });
    out.push({ tag: match[1]!, text: match[2]! });
    at = match.index + match[0].length;
  }
  if (at < message.length) out.push({ tag: null, text: message.slice(at) });
  return out;
}
