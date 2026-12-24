"use client";

import { rightToLeft } from "@/lib/i18n";
import * as React from "react";
import { LONG_PRESS_MS, PRESS_SLOP, dragAxis, dragOffset, releaseSwipe, sideOf, type SwipeSide } from "@/lib/up/flow/gestures";
import { tapFeedback } from "@/lib/up/native-shell";
import type { NavStyle } from "@/lib/up/platform";

export interface RowGestureOptions {
  style: NavStyle;
  /** How many buttons each side holds; 0 turns that side's swipe off. */
  buttons: { leading: number; trailing: number };
  /** A finger held still on the row. */
  onLongPress: () => void;
  /** Material's swipe, taken on release. */
  onCommit: (side: SwipeSide) => void;
}

export interface RowGestures {
  /** Where the row sits, in px from rest. */
  offset: number;
  /** A finger is dragging the row now (no transition while it does). */
  dragging: boolean;
  /** Apple's: the side whose buttons are open. */
  revealed: SwipeSide | null;
  close: () => void;
  handlers: {
    onPointerDown: (event: React.PointerEvent<HTMLElement>) => void;
    onPointerMove: (event: React.PointerEvent<HTMLElement>) => void;
    onPointerUp: (event: React.PointerEvent<HTMLElement>) => void;
    onPointerCancel: (event: React.PointerEvent<HTMLElement>) => void;
    onContextMenu: (event: React.MouseEvent<HTMLElement>) => void;
    onClickCapture: (event: React.MouseEvent<HTMLElement>) => void;
  };
  /** The last pointer that touched the row was a finger. */
  lastPointerWasTouch: () => boolean;
}

interface Press {
  id: number;
  x: number;
  y: number;
  start: number;
  width: number;
  axis: "horizontal" | "vertical" | null;
}

/**
 * A chat row's touch gestures (up-flow FL-1): a long-press, and a sideways
 * swipe drawn as the platform draws it. Only fingers and pens swipe and
 * long-press; a mouse keeps its hover button and right-click.
 */
export function useRowGestures(options: RowGestureOptions): RowGestures {
  const [offset, setOffset] = React.useState(0);
  const [dragging, setDragging] = React.useState(false);
  const press = React.useRef<Press | null>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The click that follows a long-press or a swipe is not a tap on the row. */
  const swallowClick = React.useRef(false);
  const touch = React.useRef(false);
  const offsetRef = React.useRef(0);
  const latest = React.useRef(options);
  latest.current = options;

  const move = React.useCallback((next: number) => {
    offsetRef.current = next;
    setOffset(next);
  }, []);
  const clearTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const close = React.useCallback(() => move(0), [move]);
  React.useEffect(() => clearTimer, []);

  const end = (commit: boolean) => {
    clearTimer();
    const current = press.current;
    press.current = null;
    setDragging(false);
    if (!current || current.axis !== "horizontal") return;
    const { style, buttons, onCommit } = latest.current;
    const release = commit ? releaseSwipe(style, offsetRef.current, current.width, buttons) : ({ type: "close" } as const);
    if (release.type === "reveal") move(release.offset);
    else {
      move(0);
      if (release.type === "commit") {
        tapFeedback();
        onCommit(release.side);
      }
    }
  };

  return {
    offset,
    dragging,
    revealed: dragging ? null : sideOf(offset),
    close,
    lastPointerWasTouch: () => touch.current,
    handlers: {
      onPointerDown: (event) => {
        touch.current = event.pointerType === "touch" || event.pointerType === "pen";
        swallowClick.current = false;
        if (!touch.current || press.current) return;
        press.current = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          start: offsetRef.current,
          width: event.currentTarget.getBoundingClientRect().width,
          axis: null,
        };
        clearTimer();
        // An open row's press closes it on release; only a row at rest long-presses.
        if (offsetRef.current === 0) {
          timer.current = setTimeout(() => {
            timer.current = null;
            if (!press.current || press.current.axis) return;
            swallowClick.current = true;
            press.current = null;
            tapFeedback();
            latest.current.onLongPress();
          }, LONG_PRESS_MS);
        }
      },
      onPointerMove: (event) => {
        const current = press.current;
        if (!current || event.pointerId !== current.id) return;
        // The arithmetic is in the direction of reading: a drag towards the end of the line is positive (RC-3).
        const dx = (event.clientX - current.x) * (rightToLeft() ? -1 : 1);
        const dy = event.clientY - current.y;
        if (!current.axis) {
          current.axis = dragAxis(dx, dy);
          if (!current.axis) return;
          clearTimer();
          if (current.axis === "vertical") {
            // The list is scrolling; an open row closes.
            press.current = null;
            if (offsetRef.current !== 0) move(0);
            return;
          }
          setDragging(true);
        }
        if (current.axis !== "horizontal") return;
        swallowClick.current = true;
        const { style, buttons } = latest.current;
        move(dragOffset(style, current.start, dx, current.width, buttons));
      },
      onPointerUp: (event) => {
        const current = press.current;
        if (!current || event.pointerId !== current.id) return;
        // A tap on an open row closes it and does not open the chat.
        if (!current.axis && current.start !== 0 && Math.abs(event.clientX - current.x) < PRESS_SLOP) {
          swallowClick.current = true;
          clearTimer();
          press.current = null;
          move(0);
          return;
        }
        end(true);
      },
      onPointerCancel: (event) => {
        if (press.current && event.pointerId === press.current.id) end(false);
      },
      onContextMenu: (event) => {
        // The browser's own menu for a link (Android's long-press, a right-click) gives way to the chat's actions.
        event.preventDefault();
        if (!touch.current) return;
        if (timer.current) {
          clearTimer();
          press.current = null;
          swallowClick.current = true;
          latest.current.onLongPress();
        }
      },
      onClickCapture: (event) => {
        if (!swallowClick.current) return;
        swallowClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      },
    },
  };
}
