"use client";

import { rightToLeft, t } from "@/lib/i18n";
import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Loader2, Search, X } from "lucide-react";
import { cn } from "@/lib/cn";
import {
  CATEGORY_LABELS,
  SKIN_TONES,
  SKIN_TONE_LABELS,
  applyTone,
  findEmoji,
  parseEmojiGroups,
  readRecentEmoji,
  readSkinTone,
  rememberEmoji,
  searchEmoji,
  writeSkinTone,
  type Emoji,
  type EmojiCategory,
  type SkinTone,
} from "@/lib/up/media/emoji";

let loaded: Promise<EmojiCategory[]> | null = null;

/** The whole set, fetched (as one of the app's own chunks) the first time a picker opens. */
function loadEmoji(): Promise<EmojiCategory[]> {
  loaded ??= import("@/lib/up/media/emoji-data").then((data) => parseEmojiGroups(data.EMOJI_GROUPS));
  loaded.catch(() => (loaded = null));
  return loaded;
}

const COLUMNS = 8;
/** Three rows of recents, so the category under them is in view. */
const RECENT_SHOWN = 3 * COLUMNS;
const TONE_SWATCH = ["#fcd34d", "#f7d7c4", "#e0bb95", "#bf8f68", "#9b643d", "#594539"];

/**
 * Every emoji (up-media MD-8): search by name, categories, the ones used
 * lately first, and a skin tone that is remembered. A grid of buttons whose
 * text is the emoji itself, so a screen reader says each one's own name; the
 * arrow keys move through the grid.
 */
export const EmojiPicker = React.forwardRef<HTMLDivElement, { onPick: (emoji: string) => void; onClose?: () => void; className?: string; label?: string }>(
  function EmojiPicker({ onPick, onClose, className, label = "Emoji" }, ref) {
    const [categories, setCategories] = React.useState<EmojiCategory[] | null>(null);
    const [failed, setFailed] = React.useState(false);
    const [query, setQuery] = React.useState("");
    const [category, setCategory] = React.useState("smileys");
    const [tone, setTone] = React.useState<SkinTone>(() => readSkinTone());
    const [recent, setRecent] = React.useState<string[]>(() => readRecentEmoji());
    const grid = React.useRef<HTMLDivElement>(null);
    const search = React.useRef<HTMLInputElement>(null);

    React.useEffect(() => {
      let live = true;
      loadEmoji().then(
        (all) => live && setCategories(all),
        () => live && setFailed(true),
      );
      return () => {
        live = false;
      };
    }, []);

    const results = React.useMemo(() => (categories && query.trim() ? searchEmoji(categories, query) : null), [categories, query]);
    const current = categories?.find((candidate) => candidate.id === category);

    const pick = (char: string) => {
      rememberEmoji(char);
      setRecent(readRecentEmoji());
      onPick(char);
    };

    const onKeys = (event: React.KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose?.();
        return;
      }
      const step = { ArrowRight: rightToLeft() ? -1 : 1, ArrowLeft: rightToLeft() ? 1 : -1, ArrowDown: COLUMNS, ArrowUp: -COLUMNS }[event.key];
      const target = event.target as HTMLElement;
      if (!step || !target.matches("[data-emoji]")) return;
      const buttons = Array.from(grid.current?.querySelectorAll<HTMLElement>("[data-emoji]") ?? []);
      const next = buttons[buttons.indexOf(target) + step];
      if (!next) return;
      event.preventDefault();
      next.focus();
    };

    const cell = (emoji: Emoji | undefined, char: string, key: string) => (
      <button
        key={key}
        type="button"
        data-emoji=""
        data-testid="emoji-option"
        title={emoji?.name}
        onClick={() => pick(char)}
        className="grid aspect-square w-full place-items-center rounded-md text-[22px] leading-none outline-none hover:bg-up-row focus-visible:ring-2 focus-visible:ring-ring"
      >
        {char}
      </button>
    );
    const section = (title: string, testid: string, children: React.ReactNode) => (
      <section aria-label={title} data-testid={testid}>
        <h3 className="sticky top-0 z-10 bg-popover px-1 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
        <div className="grid grid-cols-8 gap-0.5">{children}</div>
      </section>
    );

    return (
      <div
        ref={ref}
        role="dialog"
        aria-label={label}
        data-testid="emoji-picker"
        data-ready={categories ? "true" : "false"}
        onKeyDown={onKeys}
        className={cn("flex h-[23rem] w-[min(21rem,calc(100vw-1rem))] flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-xl", className)}
      >
        <div className="flex shrink-0 items-center gap-2 border-b px-2 py-1.5">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <input
            ref={search}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("emojiPicker.searchEmoji")}
            aria-label={t("emojiPicker.searchEmoji")}
            data-testid="emoji-search"
            className="h-9 min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-muted-foreground wide:text-sm"
          />
          {query && (
            <button type="button" aria-label={t("emojiPicker.clearSearch")} onClick={() => setQuery("")} className="grid h-8 w-8 place-items-center rounded-full text-muted-foreground outline-none hover:bg-up-row focus-visible:ring-2 focus-visible:ring-ring">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {!results && (
          <div role="tablist" aria-label={t("emojiPicker.emojiCategories")} className="flex shrink-0 border-b px-1">
            {(categories ?? []).map((candidate) => (
              <button
                key={candidate.id}
                type="button"
                role="tab"
                aria-selected={candidate.id === category}
                aria-label={CATEGORY_LABELS[candidate.id]?.label ?? candidate.id}
                title={CATEGORY_LABELS[candidate.id]?.label}
                data-testid={`emoji-category-${candidate.id}`}
                onClick={() => {
                  setCategory(candidate.id);
                  grid.current?.scrollTo({ top: 0 });
                }}
                className={cn(
                  "grid h-9 min-w-0 flex-1 place-items-center border-b-2 text-lg leading-none outline-none focus-visible:bg-up-row",
                  candidate.id === category ? "border-up-accent" : "border-transparent opacity-60 hover:opacity-100",
                )}
              >
                <span aria-hidden>{CATEGORY_LABELS[candidate.id]?.icon}</span>
              </button>
            ))}
          </div>
        )}

        <div ref={grid} className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-1.5 pb-1.5" data-testid="emoji-grid">
          {failed ? (
            <p className="p-6 text-center text-sm text-muted-foreground" role="alert">
              {t("emojiPicker.theEmojiCouldNotBeLoaded")}
            </p>
          ) : results ? (
            results.length === 0 ? (
              <p className="p-6 text-center text-sm text-muted-foreground" data-testid="emoji-no-results">
                {t("emojiPicker.noEmojiByThatName")}
              </p>
            ) : (
              section("Results", "emoji-results", results.map((emoji) => cell(emoji, applyTone(emoji, tone), emoji.char)))
            )
          ) : (
            <>
              {section(
                "Recent",
                "emoji-recent",
                recent.slice(0, RECENT_SHOWN).map((char) => {
                  const known = categories ? findEmoji(categories, char) : undefined;
                  // One that was never picked in a tone (the starting set) follows the chosen tone.
                  return cell(known, known && known.char === char ? applyTone(known, tone) : char, `recent-${char}`);
                }),
              )}
              {current ? (
                section(CATEGORY_LABELS[current.id]?.label ?? current.id, "emoji-category", current.emoji.map((emoji) => cell(emoji, applyTone(emoji, tone), emoji.char)))
              ) : (
                <p className="grid place-items-center p-4 text-muted-foreground" role="status">
                  <Loader2 className="h-5 w-5 animate-spin" aria-label={t("emojiPicker.loadingEmoji")} />
                </p>
              )}
            </>
          )}
        </div>

        <div role="radiogroup" aria-label={t("emojiPicker.skinTone")} className="flex shrink-0 items-center justify-end gap-1 border-t px-2 py-1.5" data-testid="emoji-tones">
          <span className="me-auto text-[11px] text-muted-foreground" aria-hidden>
            {t("emojiPicker.skinTone")}
          </span>
          {SKIN_TONES.map((value) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={tone === value}
              aria-label={SKIN_TONE_LABELS[value]}
              title={SKIN_TONE_LABELS[value]}
              data-testid={`emoji-tone-${value}`}
              onClick={() => {
                setTone(value);
                writeSkinTone(value);
              }}
              className={cn(
                "grid h-7 w-7 place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring",
                tone === value && "ring-2 ring-up-accent ring-offset-1 ring-offset-popover",
              )}
            >
              <span className="h-4 w-4 rounded-full border border-black/20" style={{ backgroundColor: TONE_SWATCH[value] }} aria-hidden />
            </button>
          ))}
        </div>
      </div>
    );
  },
);

/** The picker in a dialog, for choosing a reaction beyond the quick six. */
export function EmojiDialog({ open, onOpenChange, onPick, title }: { open: boolean; onOpenChange: (open: boolean) => void; onPick: (emoji: string) => void; title: string }) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <DialogPrimitive.Content aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 outline-none" data-testid="reaction-emoji-dialog">
          <DialogPrimitive.Title className="sr-only">{title}</DialogPrimitive.Title>
          <EmojiPicker
            label={title}
            onClose={() => onOpenChange(false)}
            onPick={(emoji) => {
              onOpenChange(false);
              onPick(emoji);
            }}
          />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
