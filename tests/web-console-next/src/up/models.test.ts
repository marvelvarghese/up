/** The messenger's small pure models: people, device names, build info, base64, the API layer. */
import {
  acceptMyInvitation,
  declineMyInvitation,
  fetchDirectory,
  fetchMyInvitations,
  isNotFound,
  leaveWorkspace,
} from "@web-console-next/lib/up/api";
import { fromBase64, toBase64, toHex } from "@web-console-next/lib/up/base64";
import { buildInfo, integrityToHex, normalizeCommit } from "@web-console-next/lib/up/build-info";
import { deviceNameFromUserAgent } from "@web-console-next/lib/up/device-name";
import { deviceNumberOf } from "@web-console-next/lib/up/device-record";
import {
  canAdminister,
  hueFor,
  peopleFromMembers,
  personInitials,
  personIsNamed,
  personName,
  roleLabel,
  visiblePeople,
  type Person,
} from "@web-console-next/lib/up/people";
import { appTitle, brandName, DEFAULT_APP_CONFIG } from "@web-console-next/lib/app-config";

const person = (userId: string, displayName: string | null, email: string | null, role = "viewer"): Person => ({
  userId,
  displayName,
  email,
  role,
  joinedAt: "2026-11-02T09:00:00.000Z",
});

describe("device names", () => {
  const cases: [string, string][] = [
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", "Chrome on macOS"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0", "Edge on Windows"],
    ["Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0", "Firefox on Linux"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", "Safari on macOS"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1", "Safari on iPhone"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Mobile/15E148 Safari/604.1", "Chrome on iPhone"],
    ["Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36", "Chrome on Android"],
    ["Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36", "Samsung Internet on Android"],
    ["Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", "Chrome on ChromeOS"],
    ["Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36", "Chrome on Linux"],
  ];
  it.each(cases)("%s", (userAgent, expected) => {
    expect(deviceNameFromUserAgent(userAgent)).toBe(expected);
  });

  it("falls back without a user agent, and never exceeds the server's limit", () => {
    expect(deviceNameFromUserAgent("")).toBe("Web browser");
    expect(deviceNameFromUserAgent(null)).toBe("Web browser");
    expect(deviceNameFromUserAgent("curl/8.0")).toBe("Web browser");
    expect(deviceNameFromUserAgent("x".repeat(500)).length).toBeLessThanOrEqual(64);
  });
});

describe("device numbers", () => {
  it("is the server's when it sends one in 1..127, else 1", () => {
    expect(deviceNumberOf({})).toBe(1);
    expect(deviceNumberOf({ deviceNumber: 9 })).toBe(9);
    expect(deviceNumberOf({ deviceNumber: 127 })).toBe(127);
    for (const bad of [0, 128, -1, 1.5, "2", null]) expect(deviceNumberOf({ deviceNumber: bad })).toBe(1);
  });
});

describe("base64", () => {
  it("round-trips a Kyber-sized key in the server's canonical, padded form", () => {
    const key = Uint8Array.from({ length: 1569 }, (_, i) => (i * 7) % 256);
    const text = toBase64(key);
    expect(text).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    expect(text.length % 4).toBe(0);
    expect(fromBase64(text)).toEqual(key);
    expect(toBase64(new Uint8Array(33)).length).toBe(44);
    expect(toHex(new Uint8Array([0, 15, 255]))).toBe("000fff");
  });
});

describe("people", () => {
  const ben = person("usr_000000000000000000000000000000b1", "Ben Okafor", "ben@example.com");
  const elif = person("usr_000000000000000000000000000000e4", null, "elif.kaya@example.com");
  const unnamed = person("usr_0123456789abcdef0123456789abcdef", null, null);
  const self = person("usr_000000000000000000000000000000aa", "Asha Rao", "asha@example.com", "owner");

  it("names a person by name, then email, then a short id label", () => {
    expect(personName(ben)).toBe("Ben Okafor");
    expect(personName(elif)).toBe("elif.kaya");
    expect(personName(unnamed)).toBe("Member ABCDEF");
    expect(personIsNamed(elif)).toBe(true);
    expect(personIsNamed(unnamed)).toBe(false);
  });

  it("makes initials and a stable colour", () => {
    expect(personInitials(ben)).toBe("BO");
    expect(personInitials(elif)).toBe("EK");
    expect(personInitials(unnamed)).toBe("EF");
    expect(hueFor(ben.userId)).toBe(hueFor(ben.userId));
    expect(hueFor(ben.userId)).toBeGreaterThanOrEqual(0);
    expect(hueFor(ben.userId)).toBeLessThan(360);
    // Ids one character apart do not all land on one colour.
    const hues = ["b1", "c2", "d3", "e4", "f5", "a6"].map((tail) => hueFor(`usr_0000000000000000000000000000${tail}`));
    expect(Math.max(...hues) - Math.min(...hues)).toBeGreaterThan(90);
  });

  it("shows an invited person's role as Member", () => {
    expect(roleLabel("viewer")).toBe("Member");
    expect(roleLabel("builder")).toBe("Member");
    expect(roleLabel("owner")).toBe("Owner");
    expect(roleLabel("admin")).toBe("Admin");
    expect(canAdminister("owner")).toBe(true);
    expect(canAdminister("admin")).toBe(true);
    expect(canAdminister("viewer")).toBe(false);
    expect(canAdminister(undefined)).toBe(false);
  });

  it("lists everyone but the member, by name, narrowed by the search", () => {
    const all = [self, elif, ben, unnamed];
    expect(visiblePeople(all, { selfId: self.userId, query: "", filter: "all" }).map(personName)).toEqual([
      "Ben Okafor",
      "elif.kaya",
      "Member ABCDEF",
    ]);
    expect(visiblePeople(all, { selfId: self.userId, query: "  BEN ", filter: "all" }).map(personName)).toEqual(["Ben Okafor"]);
    expect(visiblePeople(all, { selfId: self.userId, query: "kaya@example", filter: "all" })).toHaveLength(1);
  });

  it("Unread and Groups are empty until conversations exist: nothing is invented", () => {
    expect(visiblePeople([self, ben], { selfId: self.userId, query: "", filter: "unread" })).toEqual([]);
    expect(visiblePeople([self, ben], { selfId: self.userId, query: "", filter: "groups" })).toEqual([]);
  });

  it("falls back to baseline member rows: people only, names unknown", () => {
    const people = peopleFromMembers([
      { subjectType: "user", subjectId: ben.userId, status: "active", joinedAt: "x", roles: [{ role: "admin", scopeKind: "organization" }] },
      { subjectType: "service_principal", subjectId: "sp_1", status: "active", joinedAt: "x", roles: [] },
      { subjectType: "user", subjectId: "usr_gone", status: "removed", joinedAt: "x", roles: [] },
    ]);
    expect(people).toEqual([{ userId: ben.userId, displayName: null, email: null, role: "admin", joinedAt: "x", about: "", photo: null }]);
  });
});

describe("build info", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";

  it("links to the source at the running commit", () => {
    expect(buildInfo(sha)).toEqual({
      commit: sha,
      shortCommit: "0123456789ab",
      sourceUrl: `https://github.com/marvelvarghese/up/tree/${sha}`,
      licenceUrl: `https://github.com/marvelvarghese/up/blob/${sha}/LICENSE`,
    });
  });

  it("falls back to the repository when the commit is unknown, and never invents one", () => {
    for (const unknown of ["", undefined, null, "dev", "main", "0123abc", `${sha}x`]) {
      const info = buildInfo(unknown);
      expect(info.commit).toBeNull();
      expect(info.shortCommit).toBeNull();
      expect(info.sourceUrl).toBe("https://github.com/marvelvarghese/up");
    }
    expect(normalizeCommit(` ${sha.toUpperCase()} `)).toBe(sha);
  });

  it("shows the module's integrity value as the digest tools print", () => {
    expect(integrityToHex("sha256-b0sDc2TBZ5Hm+eRgOSRMHjLk5H2cGD12jkhebaeuOkc=")).toBe(
      "6f4b037364c16791e6f9e46039244c1e32e4e47d9c183d768e485e6da7ae3a47",
    );
    expect(integrityToHex("sha256-AAAA")).toBeNull();
    expect(integrityToHex("md5-abc")).toBeNull();
    expect(integrityToHex(undefined)).toBeNull();
  });
});

describe("the brand", () => {
  it("is Up: the tab title the deploy smoke looks for", () => {
    expect(brandName(DEFAULT_APP_CONFIG)).toBe("Up");
    expect(appTitle(DEFAULT_APP_CONFIG)).toBe("Up");
    expect(brandName({ ...DEFAULT_APP_CONFIG, productName: "acme chat" })).toBe("Acme chat");
  });
});

describe("the messenger's own API calls", () => {
  function transport(answer: unknown) {
    const calls: { method: string; path: string }[] = [];
    return {
      calls,
      request: async <T,>(input: { method: string; path: string }): Promise<T> => {
        calls.push({ method: input.method, path: input.path });
        if (answer instanceof Error) throw answer;
        return answer as T;
      },
    };
  }

  it("reads the directory, dropping rows without a user id", async () => {
    const t = transport({
      members: [
        { userId: "usr_1", displayName: "Ben", email: "ben@example.com", role: "viewer", joinedAt: "2026-11-02" },
        { userId: "usr_2", displayName: "", email: null },
        { displayName: "nobody" },
      ],
    });
    expect(await fetchDirectory(t, "org_1")).toEqual([
      { userId: "usr_1", displayName: "Ben", email: "ben@example.com", role: "viewer", joinedAt: "2026-11-02", about: "", photo: null },
      { userId: "usr_2", displayName: null, email: null, role: "viewer", joinedAt: "", about: "", photo: null },
    ]);
    expect(t.calls).toEqual([{ method: "GET", path: "/v1/organizations/org_1/directory" }]);
  });

  it("reads pending invitations whether the server sends a list or wraps it", async () => {
    const row = { id: "inv_1", organization: { id: "org_1", name: "Harbour Street" }, role: "viewer", invitedBy: { displayName: "Asha" }, expiresAt: "2026-12-17" };
    expect(await fetchMyInvitations(transport([row]))).toEqual([row]);
    expect(await fetchMyInvitations(transport({ invitations: [row, { id: "broken" }] }))).toEqual([row]);
    expect(await fetchMyInvitations(transport(null))).toEqual([]);
  });

  it("accepts, declines and leaves at the agreed addresses", async () => {
    const t = transport({});
    await acceptMyInvitation(t, "inv_1");
    await declineMyInvitation(t, "inv_2");
    await leaveWorkspace(t, "org_1");
    expect(t.calls).toEqual([
      { method: "POST", path: "/v1/invitations/inv_1/accept" },
      { method: "POST", path: "/v1/invitations/inv_2/decline" },
      { method: "DELETE", path: "/v1/organizations/org_1/members/me" },
    ]);
  });

  it("knows a missing route from another failure", () => {
    expect(isNotFound({ status: 404, code: "not_found" })).toBe(true);
    expect(isNotFound({ status: 0, code: "not_found" })).toBe(true);
    expect(isNotFound({ status: 403, code: "forbidden" })).toBe(false);
    expect(isNotFound(new Error("offline"))).toBe(false);
  });
});
