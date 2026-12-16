// UP-21: the chat list's line about how messages travel, and the grouped settings menu.
import { describeLink } from "@web-console-next/components/up/link-state";
import { SETTINGS_GROUP_TITLES, SETTINGS_GROUPS } from "@web-console-next/components/up/settings";
import { SETTINGS_SECTIONS } from "@web-console-next/lib/up/routes";

describe("describeLink", () => {
  it("is Online with a live connection, and mentions the mesh only when someone is nearby", () => {
    expect(describeLink("open", null)).toEqual({ tone: "online", label: "Online", detail: null });
    expect(describeLink("open", { state: "on", nearby: 0 }).detail).toBeNull();
    expect(describeLink("open", { state: "on", nearby: 1 }).detail).toBe("1 person nearby on the mesh too");
  });

  it("is Nearby mesh with no internet and people in reach", () => {
    const link = describeLink("offline", { state: "on", nearby: 3 });
    expect(link.tone).toBe("mesh");
    expect(link.label).toBe("Nearby mesh");
    expect(link.detail).toBe("No internet. Messages go through 3 people nearby.");
  });

  it("is Offline when nothing can carry a message, and says it will wait", () => {
    expect(describeLink("offline", null)).toEqual({ tone: "waiting", label: "Offline", detail: "Messages wait and send when you're back online." });
    expect(describeLink("offline", { state: "on", nearby: 0 }).detail).toMatch(/No one nearby yet/);
    expect(describeLink("revoked", null).tone).toBe("waiting");
  });

  it("is Connecting while the socket is starting", () => {
    expect(describeLink("connecting", null).tone).toBe("connecting");
    expect(describeLink("stopped", null).tone).toBe("connecting");
  });
});

describe("SETTINGS_GROUPS", () => {
  it("puts every settings section in exactly one group, in the menu's order", () => {
    expect(SETTINGS_GROUPS.flat()).toEqual(SETTINGS_SECTIONS.map((section) => section.id));
  });
});

describe("SETTINGS_GROUP_TITLES (UP-24)", () => {
  it("names every group once", () => {
    expect(SETTINGS_GROUP_TITLES).toHaveLength(SETTINGS_GROUPS.length);
    expect(new Set(SETTINGS_GROUP_TITLES).size).toBe(SETTINGS_GROUP_TITLES.length);
  });
});
