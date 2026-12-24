"use client";

import { t } from "@/lib/i18n";
import * as React from "react";
import { Check } from "lucide-react";
import { useTheme } from "next-themes";
import { cn } from "@/lib/cn";
import {
  CHAT_BACKGROUNDS,
  DEFAULT_APPEARANCE,
  TEXT_SIZES,
  applyAppearance,
  onAppearanceChange,
  readAppearance,
  saveAppearance,
  type Appearance,
} from "@/lib/up/appearance";

/**
 * Applies this device's appearance to the page (up-reach RC-5) and keeps it
 * applied when it changes here or in another tab. Draws nothing. It runs
 * before the first paint after the app starts; the server's HTML is at the
 * defaults, which is also what the choice is until someone makes one.
 */
export function AppearanceEffect() {
  React.useLayoutEffect(() => {
    applyAppearance(readAppearance(), document.documentElement);
    return onAppearanceChange((next) => applyAppearance(next, document.documentElement));
  }, []);
  return null;
}

/** This device's appearance, and how to change it. Null until the page has read it. */
export function useAppearance(): [Appearance | null, (next: Appearance) => void] {
  const [appearance, setAppearance] = React.useState<Appearance | null>(null);
  React.useEffect(() => {
    setAppearance(readAppearance());
    return onAppearanceChange(setAppearance);
  }, []);
  return [appearance, saveAppearance];
}

function Section({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) {
  return (
    <section className="mt-6" aria-label={title}>
      <h3 className="text-sm font-semibold">{title}</h3>
      <div className="mt-3">{children}</div>
      <p className="mt-3 text-xs text-muted-foreground">{hint}</p>
    </section>
  );
}

/** Text size and chat backgrounds, in Settings → Appearance. */
export function AppearanceChoices() {
  const [stored, save] = useAppearance();
  const { resolvedTheme } = useTheme();
  const appearance = stored ?? DEFAULT_APPEARANCE;
  const ready = stored !== null;
  return (
    <>
      <Section title={t("appearanceSettings.textSize")} hint={t("appearanceSettings.defaultFollowsThisDevicesOwnText")}>
        <div className="grid grid-cols-2 gap-2 wide:grid-cols-4" role="radiogroup" aria-label={t("appearanceSettings.textSize")}>
          {TEXT_SIZES.map((size) => {
            const selected = ready && appearance.textSize === size.id;
            return (
              <button
                key={size.id}
                type="button"
                role="radio"
                aria-checked={selected}
                data-testid={`text-size-${size.id}`}
                onClick={() => save({ ...appearance, textSize: size.id })}
                className={cn(
                  "flex min-h-11 flex-col items-center justify-center gap-1 rounded-lg border px-3 py-3 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                  selected ? "border-up-accent bg-up-accent-soft text-up-accent" : "hover:bg-up-row",
                )}
              >
                {/* Each choice is written at its own size: the sample is in em, so it shows the difference whatever is chosen now. */}
                <span aria-hidden className="font-semibold leading-none" style={{ fontSize: `${size.percent / 100}em` }}>
                  {t("appearanceSettings.aa")}
                </span>
                <span className="text-sm">{size.label}</span>
              </button>
            );
          })}
        </div>
      </Section>
      {(["light", "dark"] as const).map((theme) => (
        <Section
          key={theme}
          title={theme === "light" ? t("appearanceSettings.chatBackgroundInTheLightTheme") : t("appearanceSettings.chatBackgroundInTheDarkTheme")}
          hint={
            ready && resolvedTheme && resolvedTheme !== theme
              ? t("appearanceSettings.youWillSeeThisOneWhen", { theme })
              : t("appearanceSettings.whatIsBehindTheMessagesIn")
          }
        >
          <div className="grid grid-cols-3 gap-2 wide:grid-cols-6" role="radiogroup" aria-label={t("appearanceSettings.chatBackgroundTheme", { theme })}>
            {CHAT_BACKGROUNDS[theme].map((option) => {
              const selected = ready && appearance.background[theme] === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-testid={`chat-bg-${theme}-${option.id}`}
                  onClick={() => save({ ...appearance, background: { ...appearance.background, [theme]: option.id } })}
                  className={cn(
                    "flex min-h-11 flex-col items-center gap-1.5 rounded-lg border p-2 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                    selected ? "border-up-accent bg-up-accent-soft text-up-accent" : "hover:bg-up-row",
                  )}
                >
                  <span
                    aria-hidden
                    className="grid h-10 w-full place-items-center rounded-md border"
                    style={{ backgroundColor: `hsl(${option.hsl})`, color: theme === "light" ? "hsl(240 10% 4%)" : "hsl(0 0% 98%)" }}
                  >
                    {selected && <Check className="h-4 w-4" />}
                  </span>
                  {option.label}
                </button>
              );
            })}
          </div>
        </Section>
      ))}
    </>
  );
}
