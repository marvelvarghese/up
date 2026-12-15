import {
  countries,
  dialOf,
  flagOf,
  groupDigits,
  guessCountry,
  parsePhone,
  phoneErrorMessage,
  searchCountries,
} from "../../../apps/web-console-next/src/lib/auth/phone";

describe("phone sign-in rules (up-phone PH-3)", () => {
  it("knows the calling codes, and every country once", () => {
    expect(dialOf("GB")).toBe("44");
    expect(dialOf("in")).toBe("91");
    expect(dialOf("US")).toBe("1");
    expect(dialOf("ZZ")).toBeNull();
    const list = countries("en");
    expect(list.length).toBeGreaterThan(200);
    expect(new Set(list.map((c) => c.iso)).size).toBe(list.length);
    expect(list.find((c) => c.iso === "DE")).toMatchObject({ name: "Germany", dial: "49", flag: "🇩🇪" });
  });

  it("makes flags from ISO codes", () => {
    expect(flagOf("gb")).toBe("🇬🇧");
  });

  it("guesses the country from the browser's languages", () => {
    expect(guessCountry(["en-GB", "en"])).toBe("GB");
    expect(guessCountry(["hi-IN"])).toBe("IN");
    expect(guessCountry(["fr"])).toBe("US");
    expect(guessCountry(undefined)).toBe("US");
  });

  it("searches by name, ISO code and calling code", () => {
    const list = countries("en");
    expect(searchCountries(list, "germ").map((c) => c.iso)).toEqual(["DE"]);
    expect(searchCountries(list, "+49").map((c) => c.iso)).toContain("DE");
    expect(searchCountries(list, "gb").map((c) => c.iso)).toContain("GB");
    expect(searchCountries(list, "")).toHaveLength(list.length);
  });

  it("turns what was typed into E.164", () => {
    expect(parsePhone("GB", "07700 900123")).toEqual({ e164: "+447700900123", display: "+44 7700 900123" });
    expect(parsePhone("US", "(202) 555-0142")).toEqual({ e164: "+12025550142", display: "+1 2025 550142" });
    expect(parsePhone("IN", "98765 43210")).toMatchObject({ e164: "+919876543210" });
    // Italy keeps its leading 0.
    expect(parsePhone("IT", "06 1234 5678")).toMatchObject({ e164: "+390612345678" });
    // A number with its own country code wins over the picker.
    expect(parsePhone("US", "+44 7700 900123")).toMatchObject({ e164: "+447700900123" });
    expect(parsePhone("US", "0044 7700 900123")).toMatchObject({ e164: "+447700900123" });
  });

  it("says what's wrong with what was typed", () => {
    expect(parsePhone("GB", "")).toEqual({ problem: "Enter your mobile number." });
    expect(parsePhone("GB", "12")).toHaveProperty("problem");
    expect(parsePhone("GB", "+0123")).toHaveProperty("problem");
    expect(parsePhone("ZZ", "7700900123")).toEqual({ problem: "Choose your country." });
  });

  it("groups digits for reading back", () => {
    expect(groupDigits("7700900123")).toBe("7700 900123");
    expect(groupDigits("12345")).toBe("12345");
  });

  it("explains each phone error", () => {
    expect(phoneErrorMessage("rate_limited", 25)).toBe("Too many codes asked for. Try again in 25 seconds.");
    expect(phoneErrorMessage("rate_limited", 3600)).toBe("Too many codes asked for this number. Try again later.");
    expect(phoneErrorMessage("sms_failed")).toContain("couldn't text");
    expect(phoneErrorMessage("something_new")).toBe("Something went wrong. Try again.");
  });
});
