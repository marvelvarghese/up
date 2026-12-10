/**
 * UP-8: the sign-in screen. The code boxes' rules (typing, paste, autofill,
 * backspace, completion), the resend countdown, the email and name checks,
 * when the test environment's code is shown, and that the developer's
 * "Bearer token" tab is gone from the page.
 */
import * as React from "react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import {
  CODE_LENGTH,
  RESEND_AFTER_SECONDS,
  backspaceAt,
  codeOf,
  emailProblem,
  emptyCode,
  formatCountdown,
  isComplete,
  nameProblem,
  pasteAt,
  secondsLeft,
  typeAt,
  visibleDebugCode,
} from "@web-console-next/lib/auth/sign-in";
import { CodeStep, DebugCodeNote, OAuthButtons } from "@web-console-next/components/auth/steps";
import { invitationLine } from "@web-console-next/components/auth/invitation-card";

const appSrc = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../apps/web-console-next/src");
const read = (file: string) => readFileSync(path.join(appSrc, file), "utf8");

/** Type `keys` one at a time the way the boxes see them: each into the focused box. */
function typeKeys(keys: string, start = emptyCode(), at = 0) {
  let digits = start;
  let focus = at;
  for (const key of keys) {
    const edit = typeAt(digits, focus, (digits[focus] ?? "") === "" ? key : `${digits[focus]}${key}`);
    digits = edit.digits;
    focus = edit.focus;
  }
  return { digits, focus };
}

describe("the code boxes", () => {
  it("are six, empty to start", () => {
    expect(CODE_LENGTH).toBe(6);
    expect(emptyCode()).toEqual(["", "", "", "", "", ""]);
    expect(isComplete(emptyCode())).toBe(false);
  });

  it("advance one box per digit typed, and stay on the last", () => {
    let state = typeKeys("1");
    expect(state).toEqual({ digits: ["1", "", "", "", "", ""], focus: 1 });
    state = typeKeys("23", state.digits, state.focus);
    expect(state).toEqual({ digits: ["1", "2", "3", "", "", ""], focus: 3 });
    state = typeKeys("456", state.digits, state.focus);
    expect(state.digits).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(state.focus).toBe(5);
    expect(isComplete(state.digits)).toBe(true);
    expect(codeOf(state.digits)).toBe("123456");
  });

  it("ignore anything that is not a digit", () => {
    const edit = typeAt(emptyCode(), 0, "a");
    expect(edit).toEqual({ digits: emptyCode(), focus: 0 });
    expect(typeAt(emptyCode(), 2, " 7").digits[2]).toBe("7");
  });

  it("replace a digit typed over, whichever side the browser put the new one", () => {
    const filled = ["1", "2", "3", "", "", ""];
    expect(typeAt(filled, 1, "29").digits).toEqual(["1", "9", "3", "", "", ""]);
    expect(typeAt(filled, 1, "92").digits).toEqual(["1", "9", "3", "", "", ""]);
    expect(typeAt(filled, 1, "29").focus).toBe(2);
  });

  it("take a pasted code whole, from the first box, wherever it was pasted", () => {
    const edit = pasteAt(emptyCode(), 3, "482 913");
    expect(edit.digits).toEqual(["4", "8", "2", "9", "1", "3"]);
    expect(edit.focus).toBe(5);
    expect(isComplete(edit.digits)).toBe(true);
  });

  it("take a code the browser autofills into the first box", () => {
    expect(typeAt(emptyCode(), 0, "905177").digits).toEqual(["9", "0", "5", "1", "7", "7"]);
  });

  it("cut a pasted string that is too long, and fill a short paste from the box it landed in", () => {
    expect(pasteAt(emptyCode(), 0, "Your code: 12345678").digits).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(pasteAt(emptyCode(), 2, "12")).toEqual({ digits: ["", "", "1", "2", "", ""], focus: 4 });
    expect(pasteAt(emptyCode(), 4, "123").digits).toEqual(["", "", "", "", "1", "2"]);
    expect(pasteAt(emptyCode(), 0, "no digits")).toEqual({ digits: emptyCode(), focus: 0 });
  });

  it("backspace clears the box, then steps back and clears the one before", () => {
    const full = ["1", "2", "3", "4", "5", "6"];
    let edit = backspaceAt(full, 5);
    expect(edit).toEqual({ digits: ["1", "2", "3", "4", "5", ""], focus: 5 });
    edit = backspaceAt(edit.digits, 5);
    expect(edit).toEqual({ digits: ["1", "2", "3", "4", "", ""], focus: 4 });
    edit = backspaceAt(edit.digits, 4);
    expect(edit).toEqual({ digits: ["1", "2", "3", "", "", ""], focus: 3 });
    // The first box goes nowhere.
    expect(backspaceAt(emptyCode(), 0)).toEqual({ digits: emptyCode(), focus: 0 });
  });
});

describe("the resend countdown", () => {
  const sent = 1_000_000;
  it("starts at 30 seconds and counts down to zero, never below", () => {
    expect(RESEND_AFTER_SECONDS).toBe(30);
    expect(secondsLeft(sent, sent)).toBe(30);
    expect(secondsLeft(sent, sent + 999)).toBe(30);
    expect(secondsLeft(sent, sent + 1_000)).toBe(29);
    expect(secondsLeft(sent, sent + 29_999)).toBe(1);
    expect(secondsLeft(sent, sent + 30_000)).toBe(0);
    expect(secondsLeft(sent, sent + 90_000)).toBe(0);
    // A clock that went backwards does not add time.
    expect(secondsLeft(sent, sent - 5_000)).toBe(30);
  });

  it("reads as a clock", () => {
    expect(formatCountdown(30)).toBe("0:30");
    expect(formatCountdown(7)).toBe("0:07");
    expect(formatCountdown(61)).toBe("1:01");
    expect(formatCountdown(-3)).toBe("0:00");
  });

  const codeStep = (resendIn: number) =>
    renderToStaticMarkup(
      React.createElement(CodeStep, {
        email: "asha@example.com",
        digits: emptyCode(),
        onDigits: () => {},
        onComplete: () => {},
        onWrongEmail: () => {},
        onResend: () => {},
        resendIn,
        resending: false,
        verifying: false,
        error: null,
        notice: null,
        debugCode: null,
        onDismissDebug: () => {},
      }),
    );

  it("shows the time left while waiting, and the resend button only after", () => {
    const waiting = codeStep(27);
    expect(waiting).toContain("Resend code in");
    expect(waiting).toContain("0:27");
    expect(waiting).not.toContain('data-testid="resend-code"');
    const ready = codeStep(0);
    expect(ready).toContain('data-testid="resend-code"');
    expect(ready).not.toContain("Resend code in");
  });

  it("the code step shows the address, a way back, six labelled boxes and no test code by default", () => {
    const html = codeStep(30);
    expect(html).toContain("Verify your email");
    expect(html).toContain("asha@example.com");
    expect(html).toContain("Wrong email?");
    expect(html.match(/data-testid="code-digit-\d"/g)).toHaveLength(6);
    expect(html).toContain('aria-label="Digit 1 of 6"');
    expect(html).toMatch(/autocomplete="one-time-code"/i);
    expect(html).not.toContain("Test environment");
  });
});

describe("the test environment's code", () => {
  it("is shown only when the API returned one", () => {
    expect(visibleDebugCode(undefined, "stage")).toBeNull();
    expect(visibleDebugCode(null, "stage")).toBeNull();
    expect(visibleDebugCode("", "stage")).toBeNull();
    expect(visibleDebugCode("123456", "stage")).toBe("123456");
    expect(visibleDebugCode("123456", undefined)).toBe("123456");
  });

  it("is never shown on prod, even if a server sent one", () => {
    expect(visibleDebugCode("123456", "prod")).toBeNull();
    expect(visibleDebugCode("123456", "production")).toBeNull();
  });

  it("renders as a small note with the code, and renders nothing without one", () => {
    const html = renderToStaticMarkup(React.createElement(DebugCodeNote, { code: "123456", onDismiss: () => {} }));
    expect(html).toContain("Test environment — code:");
    expect(html).toContain("123456");
    expect(html).toContain('aria-label="Dismiss test code"');
    expect(renderToStaticMarkup(React.createElement(DebugCodeNote, { code: null, onDismiss: () => {} }))).toBe("");
  });
});

describe("the email and name checks", () => {
  it("ask for an email, and catch one that can't be", () => {
    expect(emailProblem("")).toBe("Enter your email address.");
    expect(emailProblem("   ")).toBe("Enter your email address.");
    expect(emailProblem("asha")).toMatch(/doesn't look like an email/);
    expect(emailProblem("asha@example")).toMatch(/doesn't look like an email/);
    expect(emailProblem(" asha@example.com ")).toBeNull();
  });

  it("ask for a name of at most 64 characters", () => {
    expect(nameProblem(" ")).toBe("Enter your name.");
    expect(nameProblem("x".repeat(65))).toMatch(/64/);
    expect(nameProblem("Asha Rao")).toBeNull();
  });
});

describe("the sign-in page", () => {
  const page = read("app/login/page.tsx");

  it("has no Bearer token tab, and no way to paste a token", () => {
    expect(page).not.toMatch(/Bearer token/i);
    expect(page).not.toMatch(/TabsTrigger|from "@\/components\/ui\/tabs"/);
    expect(page).not.toMatch(/type="password"/);
    expect(page).not.toMatch(/tokenInput/);
  });

  it("renders OAuth buttons only for providers the server returned", () => {
    expect(renderToStaticMarkup(React.createElement(OAuthButtons, { providers: [], onPick: () => {} }))).toBe("");
    const html = renderToStaticMarkup(
      React.createElement(OAuthButtons, { providers: [{ id: "google", displayName: "Google" }], onPick: () => {} }),
    );
    expect(html).toContain("Continue with Google");
  });

  it("names the inviter and the workspace when both are known", () => {
    expect(invitationLine("Asha Rao", "Harbour Street")).toBe("Asha Rao invited you to Harbour Street");
    expect(invitationLine(null, "Harbour Street")).toBe("You're invited to Harbour Street");
    expect(invitationLine("Asha Rao", null)).toBe("Asha Rao invited you to a workspace on Up");
    expect(invitationLine(" ", "")).toBe("You're invited to a workspace on Up");
  });
});
