/**
 * The arithmetic of a chat row's touch gestures (up-flow FL-1), apart from
 * the DOM so it can be tested: when a press is a long-press, when a drag is a
 * swipe and not a scroll, and what letting go does on each platform.
 *
 * Apple's lists reveal buttons that stay until tapped or closed (swipe left:
 * Archive; swipe right: Pin and Mute). Material's rows act on release once
 * dragged far enough (left: archive; right: pin) and spring back otherwise.
 */
import type { NavStyle } from "../platform";

/** A finger held this long without moving opens the chat's actions. */
export const LONG_PRESS_MS = 500;
/** Moving further than this (px) is not a press any more. */
export const PRESS_SLOP = 10;
/** The width of one revealed button on Apple's style (px). */
export const REVEAL_BUTTON_WIDTH = 76;
/** Material: a drag at least this far (px), or this share of the row, acts on release. */
export const COMMIT_MIN_PX = 96;
export const COMMIT_SHARE = 0.35;

export type SwipeSide = "leading" | "trailing";

/** Which way a drag is going once it has gone far enough to tell; null before that. */
export function dragAxis(dx: number, dy: number): "horizontal" | "vertical" | null {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax < PRESS_SLOP && ay < PRESS_SLOP) return null;
  return ax > ay * 1.5 ? "horizontal" : "vertical";
}

/** The side a horizontal offset uncovers: dragging right shows what is on the leading edge. */
export function sideOf(offset: number): SwipeSide | null {
  return offset > 0 ? "leading" : offset < 0 ? "trailing" : null;
}

/** How wide the buttons on a side are, Apple's style. */
export function revealWidth(buttons: number): number {
  return buttons * REVEAL_BUTTON_WIDTH;
}

/**
 * Where the row sits for a drag of `dx` from `start` (its offset when the
 * drag began). Apple's stops a little past its buttons; Material's follows
 * the finger across the row.
 */
export function dragOffset(
  style: NavStyle,
  start: number,
  dx: number,
  width: number,
  buttons: { leading: number; trailing: number },
): number {
  const raw = start + dx;
  if (style === "ios") {
    const max = buttons.leading > 0 ? revealWidth(buttons.leading) + 24 : 0;
    const min = buttons.trailing > 0 ? -(revealWidth(buttons.trailing) + 24) : 0;
    return Math.max(min, Math.min(max, raw));
  }
  const max = buttons.leading > 0 ? width : 0;
  const min = buttons.trailing > 0 ? -width : 0;
  return Math.max(min, Math.min(max, raw));
}

export type SwipeRelease =
  /** Back to rest. */
  | { type: "close" }
  /** Apple's: the buttons of a side stay open at `offset`. */
  | { type: "reveal"; side: SwipeSide; offset: number }
  /** Material's: the side's action is taken, and the row returns. */
  | { type: "commit"; side: SwipeSide };

/** What letting go at `offset` does. */
export function releaseSwipe(
  style: NavStyle,
  offset: number,
  width: number,
  buttons: { leading: number; trailing: number },
): SwipeRelease {
  const side = sideOf(offset);
  if (!side || buttons[side] === 0) return { type: "close" };
  const distance = Math.abs(offset);
  if (style === "ios") {
    const full = revealWidth(buttons[side]);
    if (distance < full / 2) return { type: "close" };
    return { type: "reveal", side, offset: side === "leading" ? full : -full };
  }
  return distance >= Math.max(COMMIT_MIN_PX, width * COMMIT_SHARE) ? { type: "commit", side } : { type: "close" };
}
