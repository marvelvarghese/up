"use client";

import * as React from "react";
import { DirectionProvider } from "@radix-ui/react-direction";
import { language, rightToLeft, startLanguage, subscribeToLanguage, type Language } from "./index";

/** The app's language. A component that calls it is drawn again when the language changes. */
export function useLanguage(): Language {
  return React.useSyncExternalStore(subscribeToLanguage, language, () => "en");
}

/** At the root: puts the app in its language as soon as it runs, and menus and tabs in its direction. */
export function LanguageProvider({ children }: { children: React.ReactNode }) {
  useLanguage();
  // Before the first paint that follows, so a page the server sent in English is not seen to change after it settles.
  React.useLayoutEffect(() => startLanguage(), []);
  return <DirectionProvider dir={rightToLeft() ? "rtl" : "ltr"}>{children}</DirectionProvider>;
}

/**
 * Draws what is inside afresh when the language changes, so that every word
 * in it changes without a reload, remembered ones included. Put it inside
 * what must live on (the messenger, a call), around what is only drawn.
 */
export function Localized({ children }: { children: React.ReactNode }) {
  return <React.Fragment key={useLanguage()}>{children}</React.Fragment>;
}

