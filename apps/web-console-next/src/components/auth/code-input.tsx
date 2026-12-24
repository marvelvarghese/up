"use client";

import { t } from "@/lib/i18n";
import * as React from "react";
import { cn } from "@/lib/cn";
import { CODE_LENGTH, backspaceAt, isComplete, pasteAt, typeAt, type CodeDigits } from "@/lib/auth/sign-in";

/**
 * Six boxes for the emailed code. Typing moves to the next box, Backspace on
 * an empty box goes back, a pasted or autofilled code fills every box, and
 * when the sixth digit lands `onComplete` runs once with the whole code.
 */
export function CodeInput({
  value,
  onChange,
  onComplete,
  disabled,
  invalid,
  labelledBy,
  describedBy,
}: {
  value: CodeDigits;
  onChange: (digits: string[]) => void;
  onComplete: (code: string) => void;
  disabled?: boolean;
  invalid?: boolean;
  labelledBy?: string;
  describedBy?: string;
}) {
  const refs = React.useRef<(HTMLInputElement | null)[]>([]);

  const focusBox = (index: number) => {
    const el = refs.current[index];
    if (el) {
      el.focus();
      el.select();
    }
  };

  const commit = (next: string[], focus: number) => {
    onChange(next);
    if (isComplete(next)) {
      refs.current[focus]?.blur();
      onComplete(next.join(""));
    } else {
      focusBox(focus);
    }
  };

  return (
    <div
      role="group"
      // Digits run left to right in every language.
      dir="ltr"
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      className="flex items-center justify-center gap-2"
      data-testid="code-input"
    >
      {Array.from({ length: CODE_LENGTH }, (_, i) => (
        <React.Fragment key={i}>
          {i === CODE_LENGTH / 2 && <span aria-hidden className="w-1.5" />}
          <input
            ref={(el) => {
              refs.current[i] = el;
            }}
            data-testid={`code-digit-${i + 1}`}
            aria-label={t("codeInput.digitOf", { number: i + 1, total: CODE_LENGTH })}
            aria-invalid={invalid || undefined}
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete={i === 0 ? "one-time-code" : "off"}
            // Room for a whole code: one-time-code autofill and some keyboards
            // put all six digits into the first box.
            maxLength={CODE_LENGTH}
            disabled={disabled}
            value={value[i] ?? ""}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              const edit = typeAt(value, i, e.currentTarget.value);
              commit(edit.digits, edit.focus);
            }}
            onPaste={(e) => {
              e.preventDefault();
              const edit = pasteAt(value, i, e.clipboardData.getData("text"));
              commit(edit.digits, edit.focus);
            }}
            onKeyDown={(e) => {
              if (e.key === "Backspace") {
                e.preventDefault();
                const edit = backspaceAt(value, i);
                onChange(edit.digits);
                focusBox(edit.focus);
              } else if (e.key === "ArrowLeft" && i > 0) {
                e.preventDefault();
                focusBox(i - 1);
              } else if (e.key === "ArrowRight" && i < CODE_LENGTH - 1) {
                e.preventDefault();
                focusBox(i + 1);
              }
            }}
            className={cn(
              "h-12 w-10 rounded-none border-0 border-b-2 bg-transparent text-center font-mono text-2xl tabular-nums text-foreground caret-up-accent transition-colors",
              "focus:border-up-accent focus:outline-none focus-visible:outline-none",
              "disabled:opacity-60",
              invalid ? "border-destructive" : value[i] ? "border-up-accent/70" : "border-muted-foreground/40",
            )}
          />
        </React.Fragment>
      ))}
    </div>
  );
}
