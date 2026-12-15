/**
 * up-mesh MS-2: the messenger as a single-page bundle for the native app.
 * The in-page router must answer what Next's router answers for the same
 * address, or the shell would draw the wrong panes.
 */
import { layoutSegments, matchRoute, normalisePath, routeParams } from "../../../../apps/web-console-next/mobile/router";
import { mobileCsp } from "../../../../apps/web-console-next/mobile/csp";
import { chatPanelPath, chatPath, settingsPath, shellView, statusPath, workspacePath } from "@/lib/up/routes";

describe("mobile router", () => {
  test("normalises trailing slashes", () => {
    expect(normalisePath("/w/acme/")).toBe("/w/acme");
    expect(normalisePath("/")).toBe("/");
    expect(normalisePath("")).toBe("/");
  });

  test("static routes", () => {
    for (const [path, route] of [
      ["/", "home"],
      ["/login", "login"],
      ["/login/", "login"],
      ["/onboarding", "onboarding"],
      ["/join", "join"],
      ["/auth/callback", "auth-callback"],
    ] as const) {
      expect(matchRoute(path).route).toBe(route);
    }
  });

  test("every messenger address is the workspace route, with the slug decoded", () => {
    const slug = "acme team";
    for (const path of [
      workspacePath(slug),
      chatPath(slug, "cnv_1"),
      chatPanelPath(slug, "cnv_1", "safety"),
      statusPath(slug),
      settingsPath(slug),
      settingsPath(slug, "devices"),
    ]) {
      expect(matchRoute(path)).toEqual({ route: "workspace", params: { orgSlug: slug } });
    }
  });

  test("the console's admin pages are not in the app", () => {
    expect(matchRoute("/orgs/acme/billing").route).toBe("not-found");
    expect(matchRoute("/w").route).toBe("not-found");
  });

  test("layout segments drive the same shell view Next's router would", () => {
    const slug = "acme";
    expect(layoutSegments(chatPanelPath(slug, "usr_2", "info"))).toEqual(["c", "usr_2", "info"]);
    expect(layoutSegments(workspacePath(slug))).toEqual([]);
    const view = shellView(slug, layoutSegments(chatPath(slug, "usr_2")));
    expect(view.detail).toEqual({ kind: "chat", chatId: "usr_2" });
    expect(shellView(slug, layoutSegments(settingsPath(slug, "about"))).detail).toEqual({ kind: "settings", section: "about" });
  });

  test("params stay encoded, as Next gives them", () => {
    expect(routeParams(chatPath("a b", "c/d"))).toEqual({ orgSlug: "a%20b", chatId: "c%2Fd" });
    expect(routeParams(settingsPath("x", "profile"))).toEqual({ orgSlug: "x", section: "profile" });
    expect(routeParams("/login")).toEqual({});
  });
});

describe("mobile CSP", () => {
  const policy = mobileCsp({ apiOrigins: ["https://up-api-edge-prod.example.workers.dev", "http://evil"], styleNonce: "AAAAAAAAAAAAAAAAAAAAAA==" });
  const directive = (name: string) => policy.split("; ").find((d) => d.startsWith(`${name} `)) ?? "";

  test("scripts come only from the app's own files", () => {
    expect(directive("script-src")).toBe("script-src 'self' 'wasm-unsafe-eval'");
    expect(policy).not.toContain(" 'unsafe-eval'");
    expect(policy).not.toMatch(/script-src[^;]*nonce/);
  });

  test("only the HTTPS API edge and its socket may be reached", () => {
    expect(directive("connect-src")).toBe(
      "connect-src 'self' https://up-api-edge-prod.example.workers.dev wss://up-api-edge-prod.example.workers.dev",
    );
  });

  test("the only inline styles are attributes and nonce-carrying elements", () => {
    expect(directive("style-src")).toBe("style-src 'self' 'nonce-AAAAAAAAAAAAAAAAAAAAAA=='");
    expect(directive("object-src")).toBe("object-src 'none'");
    expect(directive("base-uri")).toBe("base-uri 'none'");
  });
});
