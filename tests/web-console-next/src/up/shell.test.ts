/**
 * The shell's layout rules and routing (design §3.1): what each URL shows,
 * which pane a phone gets, where "home" is, and that the baseline console's
 * navigation is no longer mounted.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildCreateOrgPath } from "./shell-fixtures";
import { defaultOrgDestination } from "@web-console-next/lib/last-org";
import { orgHomePath } from "@web-console-next/lib/solo-mode";
import {
  PHONE_MAX_WIDTH,
  SETTINGS_SECTIONS,
  chatPath,
  isSettingsSection,
  joinLink,
  paneVisibility,
  parseJoinFragment,
  settingsPath,
  shellView,
  workspacePath,
} from "@web-console-next/lib/up/routes";

const appSrc = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../apps/web-console-next");
const read = (file: string) => readFileSync(path.join(appSrc, file), "utf8");

describe("where a signed-in member lands", () => {
  it("a workspace's home is the messenger, not the console's projects page", () => {
    expect(orgHomePath("acme", false)).toBe("/w/acme");
    expect(defaultOrgDestination("acme", false)).toBe("/w/acme");
    expect(buildCreateOrgPath("acme")).toBe("/w/acme");
  });

  it("an account with no workspace goes to onboarding", () => {
    expect(defaultOrgDestination(null, false)).toBe("/onboarding");
  });

  it("builds the messenger's addresses", () => {
    expect(workspacePath("harbour-street")).toBe("/w/harbour-street");
    expect(chatPath("harbour-street", "usr_00aa")).toBe("/w/harbour-street/c/usr_00aa");
    expect(settingsPath("harbour-street")).toBe("/w/harbour-street/settings");
    expect(settingsPath("harbour-street", "about")).toBe("/w/harbour-street/settings/about");
  });
});

describe("shellView", () => {
  it("the workspace root: the chat list, and the empty state beside it on a wide screen", () => {
    expect(shellView("acme", [])).toEqual({
      list: "chats",
      detail: { kind: "empty" },
      phonePane: "list",
      backHref: "/w/acme",
    });
  });

  it("a chat: the detail takes a phone's screen, and its back arrow returns to the list", () => {
    expect(shellView("acme", ["c", "usr_00aa"])).toEqual({
      list: "chats",
      detail: { kind: "chat", chatId: "usr_00aa" },
      phonePane: "detail",
      backHref: "/w/acme",
    });
  });

  it("settings: the menu is a phone's screen; a wide screen fills the right pane with Profile", () => {
    expect(shellView("acme", ["settings"])).toEqual({
      list: "settings",
      detail: { kind: "settings", section: "profile" },
      phonePane: "list",
      backHref: "/w/acme",
    });
  });

  it("a settings section: the detail on a phone, back to the menu", () => {
    for (const { id } of SETTINGS_SECTIONS) {
      expect(shellView("acme", ["settings", id])).toEqual({
        list: "settings",
        detail: { kind: "settings", section: id },
        phonePane: "detail",
        backHref: "/w/acme/settings",
      });
    }
  });

  it("an unknown section or a half address falls back to something real", () => {
    expect(shellView("acme", ["settings", "billing"]).phonePane).toBe("list");
    expect(shellView("acme", ["c"]).detail).toEqual({ kind: "empty" });
    expect(isSettingsSection("devices")).toBe(true);
    expect(isSettingsSection("webhooks")).toBe(false);
  });

  it("settings has the sections the design asks for, About last", () => {
    expect(SETTINGS_SECTIONS.map((section) => section.id)).toEqual([
      "profile",
      "devices",
      "notifications",
      "privacy",
      "starred",
      "backup",
      "storage",
      "workspace",
      "mesh",
      "appearance",
      "language",
      "shortcuts",
      "about",
    ]);
  });
});

describe("responsive panes", () => {
  it("a phone is up to 640 px; the second pane appears at 641", () => {
    expect(PHONE_MAX_WIDTH).toBe(640);
    const tailwind = read("tailwind.config.mjs");
    expect(tailwind).toMatch(/wide:\s*"641px"/);
  });

  it("the phone's pane is always laid out; the other only from the wide breakpoint", () => {
    expect(paneVisibility("list", "list")).toBe("flex");
    expect(paneVisibility("detail", "list")).toBe("hidden wide:flex");
    expect(paneVisibility("detail", "detail")).toBe("flex");
    expect(paneVisibility("list", "detail")).toBe("hidden wide:flex");
  });

  it("the round new-chat button and the back arrow exist only below the wide breakpoint", () => {
    const list = read("src/components/up/chat-list.tsx");
    expect(list).toMatch(/data-testid="new-chat-fab"[\s\S]{0,400}wide:hidden/);
    const conversation = read("src/components/up/conversation.tsx");
    expect(conversation).toMatch(/data-testid="back"[\s\S]{0,400}wide:hidden/);
  });
});

describe("the baseline console's navigation is gone", () => {
  it("the console frame mounts no sidebar, top bar or bottom tabs", () => {
    const layout = read("src/app/(app)/layout.tsx");
    for (const gone of ["components/shell/sidebar", "components/shell/topbar", "components/shell/bottom-tabs", "<Sidebar", "<Topbar", "<BottomTabs"]) {
      expect(layout.replace(/\/\*[\s\S]*?\*\//g, "")).not.toContain(gone);
    }
    expect(layout).toContain('href="/"');
  });

  it("the command palette that navigated to projects and API keys is not mounted", () => {
    const providers = read("src/app/providers.tsx");
    expect(providers).not.toContain("<CommandPaletteProvider");
    expect(providers).not.toMatch(/^import .*command-palette/m);
  });

  it("no messenger component links to a console page", () => {
    for (const file of ["chat-list", "conversation", "settings", "shell", "device-gate", "invite-dialog", "workspaces-dialog", "new-chat-dialog", "invitations"]) {
      const source = read(`src/components/up/${file}.tsx`);
      expect(source).not.toMatch(/["'`]\/orgs/);
      expect(source).not.toMatch(/["'`]\/account/);
    }
  });

  it("the messenger shows no presence and none of the tabs it has nothing behind (Status has something since UP7)", () => {
    for (const file of ["chat-list", "conversation", "settings", "shell"]) {
      const source = read(`src/components/up/${file}.tsx`).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      for (const absent of ["last seen", "Last seen", "online", "Online", "Communities", "Calls"]) {
        expect(source).not.toContain(absent);
      }
    }
  });
});

describe("invitation links", () => {
  const target = { orgId: "org_0000000000000000000000000000a001", token: "ab".repeat(32) };

  it("carries the workspace and token in the fragment, which no server is sent", () => {
    const link = joinLink("https://up.example.com/", target);
    expect(link).toBe(`https://up.example.com/join#org=${target.orgId}&token=${target.token}`);
    expect(new URL(link).search).toBe("");
    expect(parseJoinFragment(new URL(link).hash)).toEqual(target);
  });

  it("refuses a fragment that is not a workspace id and a 64-hex token", () => {
    expect(parseJoinFragment("")).toBeNull();
    expect(parseJoinFragment("#org=org_1&token=abc")).toBeNull();
    expect(parseJoinFragment(`#org=${target.orgId}`)).toBeNull();
    expect(parseJoinFragment(`#org=${target.orgId}&token=${"zz".repeat(32)}`)).toBeNull();
  });
});
