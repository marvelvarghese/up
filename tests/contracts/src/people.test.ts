import {
  buildJoinLink,
  parseJoinFragment,
  directoryDisplayName,
  highestOrganizationRole,
  DIRECTORY_PAGE_MAX,
  INTERNAL_USERS_BATCH_PATH,
  ORGANIZATION_ROLES,
} from "@saas/contracts";

describe("contracts: people", () => {
  it("builds a join link whose workspace and token ride in the fragment", () => {
    const token = "ab".repeat(32);
    const link = buildJoinLink("https://app.up.test/", "org_123", token);
    expect(link).toBe(`https://app.up.test/join#org=org_123&token=${token}`);
    const hash = link.slice(link.indexOf("#"));
    // Everything before the # is what a server sees: no id, no token.
    expect(link.slice(0, link.indexOf("#"))).toBe("https://app.up.test/join");
    expect(parseJoinFragment(hash)).toEqual({ orgId: "org_123", token });
    expect(parseJoinFragment(hash.slice(1))).toEqual({ orgId: "org_123", token });
  });

  it("round-trips values that need encoding and refuses an incomplete fragment", () => {
    const link = buildJoinLink("https://app.up.test", "org a&b", "t=k/en#");
    expect(parseJoinFragment(link.slice(link.indexOf("#")))).toEqual({ orgId: "org a&b", token: "t=k/en#" });
    for (const bad of ["", "#", "#org=org_1", "#token=abc", "#org=&token=", "#org=%E0%A4%A&token=x"]) {
      expect([bad, parseJoinFragment(bad)]).toEqual([bad, null]);
    }
  });

  it("names a person by their display name, else by the local part of their email", () => {
    expect(directoryDisplayName("Asha Rao", "asha@up.test")).toBe("Asha Rao");
    expect(directoryDisplayName("  Asha  ", "asha@up.test")).toBe("Asha");
    expect(directoryDisplayName(null, "asha.rao@up.test")).toBe("asha.rao");
    expect(directoryDisplayName("   ", "asha@up.test")).toBe("asha");
    expect(directoryDisplayName(undefined, "odd")).toBe("odd");
  });

  it("shows the highest of several roles, and knows every organization role", () => {
    expect(highestOrganizationRole(["viewer", "admin"])).toBe("admin");
    expect(highestOrganizationRole(["builder", "owner", "viewer"])).toBe("owner");
    expect(highestOrganizationRole(["viewer"])).toBe("viewer");
    expect(highestOrganizationRole([])).toBeNull();
    for (const role of ORGANIZATION_ROLES) expect(highestOrganizationRole([role])).toBe(role);
  });

  it("keeps the batch lookup under /v1/internal/, which the edge does not route", () => {
    expect(INTERNAL_USERS_BATCH_PATH.startsWith("/v1/internal/")).toBe(true);
    expect(DIRECTORY_PAGE_MAX).toBe(100);
  });
});
