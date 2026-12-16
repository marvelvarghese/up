import { backButtonAction, statusBarStyle, startNativeShell, tapFeedback } from "@/lib/up/native-shell";

describe("native shell (UP-25)", () => {
  it("gives a dark page light status-bar icons and a light page dark ones", () => {
    expect(statusBarStyle(true)).toBe("Dark");
    expect(statusBarStyle(false)).toBe("Light");
  });

  it("goes back a screen, and on the first one leaves the app in the background", () => {
    expect(backButtonAction(true)).toBe("back");
    expect(backButtonAction(false)).toBe("minimize");
  });

  it("does nothing on the web", async () => {
    const stop = await startNativeShell();
    expect(() => stop()).not.toThrow();
    expect(() => tapFeedback()).not.toThrow();
  });
});
