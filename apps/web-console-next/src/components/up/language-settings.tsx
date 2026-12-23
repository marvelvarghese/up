"use client";

import * as React from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/cn";
import { LANGUAGES, chooseLanguage, deviceLanguage, languageChoice, t, type Language } from "@/lib/i18n";
import { useLanguage } from "@/lib/i18n/react";

/**
 * Settings → Language (up-reach RC-2): the device's, or one of the five. Each
 * is named in itself, so a person finds their own whatever the app is in now.
 * The change is at once and kept on this device.
 */
export function LanguageSettings() {
  useLanguage();
  // Drawn from what is stored; a choice that leaves the language as it was (the device's own) still moves the mark.
  const [choice, setChoice] = React.useState<Language | null>(languageChoice);
  const device = LANGUAGES.find(({ id }) => id === deviceLanguage())!;
  const options: { id: Language | null; name: string; detail?: string }[] = [
    { id: null, name: t("language.device"), detail: device.name },
    ...LANGUAGES,
  ];
  return (
    <section className="rounded-xl border bg-card p-4" data-testid="language-panel">
      <div role="radiogroup" aria-label={t("routes.language")} className="-mx-2 flex flex-col">
        {options.map((option) => {
          const selected = choice === option.id;
          return (
            <button
              key={option.id ?? "device"}
              type="button"
              role="radio"
              aria-checked={selected}
              data-testid={`language-${option.id ?? "device"}`}
              onClick={() => {
                setChoice(option.id);
                chooseLanguage(option.id);
              }}
              className={cn(
                "flex min-h-11 items-center gap-3 rounded-lg px-2 py-2 text-start text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                selected ? "font-medium text-up-accent" : "hover:bg-up-row",
              )}
            >
              <span className="min-w-0 flex-1">
                <span lang={option.id ?? undefined} dir="auto" className="up-line block">
                  {option.name}
                </span>
                {option.detail && (
                  <span dir="auto" className="up-line block text-xs font-normal text-muted-foreground">
                    {option.detail}
                  </span>
                )}
              </span>
              {selected && <Check className="h-4 w-4 shrink-0" aria-hidden />}
            </button>
          );
        })}
      </div>
      <p className="mt-3 text-xs text-muted-foreground">{t("language.keptHere")}</p>
    </section>
  );
}
